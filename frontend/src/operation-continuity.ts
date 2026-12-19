import type { BrokerJob } from './control-api';

const STORAGE_KEY = 'helix.operations.v1';
const MAX_RECORDS = 24;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;
const NOTICE_MS = 8_000;
const FAILURE_NOTICE_MS = 12_000;
const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export const OPERATION_CONTINUITY_EVENT = 'helix:operation-continuity';
let inFlightMutationCount = 0;
let refreshGuardInstalled = false;
let activeJournal: StorageLike | null = null;
// A successful read can return an unchanged job. Track contact per tab without
// writing the journal, replaying a notice or claiming progress on every poll.
const lastResponses = new Map<string, number>();

export function lastOperationResponse(id: string): number | null {
  return lastResponses.get(id) ?? null;
}

function refreshGuard(event: BeforeUnloadEvent): void {
  if (inFlightMutationCount === 0) return;
  event.preventDefault();
  event.returnValue = '';
}

export function beginMutationRequest(): StorageLike | null {
  inFlightMutationCount += 1;
  if (!refreshGuardInstalled && typeof window !== 'undefined') {
    window.addEventListener('beforeunload', refreshGuard);
    refreshGuardInstalled = true;
  }
  return activeJournal;
}

export function endMutationRequest(): void {
  inFlightMutationCount = Math.max(0, inFlightMutationCount - 1);
}

export function mutationRefreshIsUnsafe(): boolean {
  return inFlightMutationCount > 0;
}

export interface ResumableOperation {
  id: string;
  label: string;
  status: BrokerJob['status'] | 'unavailable';
  stage: string;
  progressPercent: number;
  createdAtUnixMs: number;
  updatedAtUnixMs: number;
  noticeUntilUnixMs: number;
  error: string | null;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function browserStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

// Never adopt an unscoped journal. Its server activity may belong to a different account.
export function bindOperationJournal(userId: string, storage = browserStorage()): () => void {
  const key = operationStorageKey(userId);
  // Continue tracking in this tab if storage is disabled or fills up.
  let durable = storage;
  let fallback: string | null = null;
  const journal: StorageLike = {
    getItem: () => {
      if (durable !== null) {
        try { return durable.getItem(key); } catch { durable = null; }
      }
      return fallback;
    },
    setItem: (_, value) => {
      try { durable?.setItem(key, value); } catch { durable = null; }
      if (durable === null) fallback = value;
    },
    removeItem: () => {
      try { durable?.removeItem(key); } catch { durable = null; }
      fallback = null;
    },
  };
  lastResponses.clear();
  activeJournal = journal;
  return () => {
    if (activeJournal === journal) {
      activeJournal = null;
      lastResponses.clear();
    }
  };
}

export function operationStorageKey(userId: string): string {
  return `${STORAGE_KEY}:${userId}`;
}

export function visibleOperationNotices(records: readonly ResumableOperation[], now = Date.now()): ResumableOperation[] {
  return records.filter(item => item.noticeUntilUnixMs > now && item.noticeUntilUnixMs <= now + FAILURE_NOTICE_MS);
}

function validRecord(value: unknown, now: number): value is ResumableOperation {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === 'string' && JOB_ID.test(record.id)
    && typeof record.label === 'string' && record.label.length > 0 && record.label.length <= 80
    && ['queued', 'running', 'complete', 'failed', 'unavailable'].includes(String(record.status))
    && typeof record.stage === 'string' && record.stage.length <= 256
    && typeof record.progressPercent === 'number' && Number.isInteger(record.progressPercent)
    && record.progressPercent >= 0 && record.progressPercent <= 100
    && typeof record.createdAtUnixMs === 'number' && Number.isSafeInteger(record.createdAtUnixMs)
    && typeof record.updatedAtUnixMs === 'number' && Number.isSafeInteger(record.updatedAtUnixMs)
    && typeof record.noticeUntilUnixMs === 'number' && Number.isSafeInteger(record.noticeUntilUnixMs)
    && record.createdAtUnixMs > 0 && record.updatedAtUnixMs >= record.createdAtUnixMs
    && now - record.updatedAtUnixMs <= RETENTION_MS
    && (record.error === null || (typeof record.error === 'string' && record.error.length <= 2_048));
}

export function readResumableOperations(
  storage: StorageLike | null = activeJournal,
  now = Date.now(),
): ResumableOperation[] {
  if (storage === null) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(STORAGE_KEY) ?? '[]');
    if (!Array.isArray(parsed)) throw new Error('invalid operation journal');
    const records = parsed.filter((item) => validRecord(item, now)).slice(0, MAX_RECORDS);
    if (records.length !== parsed.length) writeRecords(records, storage);
    return records;
  } catch {
    try { storage.removeItem(STORAGE_KEY); } catch { /* Storage is unavailable. */ }
    return [];
  }
}

function writeRecords(records: ResumableOperation[], storage: StorageLike | null): void {
  if (storage === null) return;
  try {
    if (records.length === 0) storage.removeItem(STORAGE_KEY);
    else storage.setItem(STORAGE_KEY, JSON.stringify(records.slice(0, MAX_RECORDS)));
  } catch {
    // Background work continues server-side even when browser storage is blocked.
  }
}

function notify(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(OPERATION_CONTINUITY_EVENT));
}

function operationLabel(path: string): string {
  if (path.includes('/servers/') && path.endsWith('/player-load')) return 'Minecraft player load';
  if (path.includes('/servers/') && path.endsWith('/runtime')) return 'Server runtime change';
  if (path.includes('/marketplace/')) return 'Marketplace install';
  if (path.endsWith('/clone-trial')) return 'Temporary clone test';
  if (path.endsWith('/modpack-preview')) return 'Modpack update test';
  if (path.endsWith('/modpacks/review')) return 'Minecraft file review';
  if (path.endsWith('/modpacks/apply')) return 'Minecraft file import';
  if (path.includes('/modpack') && path.includes('/update')) return 'Modpack update';
  if (path.includes('/modpack')) return 'Minecraft modpack creation';
  if (path.includes('/migrate')) return 'Server copy';
  if (path.includes('/backups/') && path.endsWith('/verify')) return 'Backup check';
  if (path.includes('/backups') && path.includes('/restore')) return 'Backup restore';
  if (path.includes('/backups')) return 'Server backup';
  if (path.includes('/hooks/')) return 'Hook install';
  if (path.includes('/system/packages')) return 'System update';
  if (path.includes('/system/helix')) return 'Helix update';
  if (path.includes('/servers')) return 'Server operation';
  return 'Background operation';
}

export function rememberOperationDispatch(
  path: string,
  value: unknown,
  storage: StorageLike | null = activeJournal,
  now = Date.now(),
): boolean {
  if (path.includes('/storage/analysis/')) return false;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const result = value as Record<string, unknown>;
  const candidate = typeof result.jobId === 'string' ? result.jobId : result.job_id;
  if (typeof candidate !== 'string' || !JOB_ID.test(candidate)) return false;
  const id = candidate.toLowerCase();
  const previous = readResumableOperations(storage, now);
  if (previous.some((item) => item.id === id)) return true;
  if (previous.length === MAX_RECORDS) {
    const oldestResult = previous.findLastIndex(item => item.status !== 'queued' && item.status !== 'running');
    if (oldestResult !== -1) previous.splice(oldestResult, 1);
  }
  writeRecords([{
    id,
    label: operationLabel(path),
    status: 'queued',
    stage: 'Queued safely on the server',
    progressPercent: 0,
    createdAtUnixMs: now,
    updatedAtUnixMs: now,
    noticeUntilUnixMs: now + NOTICE_MS,
    error: null,
  }, ...previous], storage);
  notify();
  return true;
}

export function updateResumableOperation(
  job: BrokerJob,
  storage: StorageLike | null = activeJournal,
  now = Date.now(),
): void {
  const records = readResumableOperations(storage, now);
  const existing = records.find((item) => item.id === job.id);
  if (!existing || (existing.status !== 'queued' && existing.status !== 'running')) return;
  if (storage === activeJournal) {
    if (job.status === 'running' || job.status === 'queued') {
      lastResponses.set(job.id, now);
    } else lastResponses.delete(job.id);
  }
  const stage = job.stage.slice(0, 256);
  const error = job.error?.slice(0, 2_048) ?? null;
  if (existing.status === job.status && existing.stage === stage &&
      existing.progressPercent === job.progressPercent && existing.error === error) return;
  writeRecords(records.map((item) => item.id === job.id ? {
    ...item,
    label: job.kind === 'server_update' ? 'Server update' : job.kind === 'server_backup' ? 'Server backup' : item.label,
    status: job.status,
    stage,
    progressPercent: job.progressPercent,
    updatedAtUnixMs: Math.max(item.createdAtUnixMs, now),
    // Polling and reloads never extend an active toast. Only a terminal transition starts a new one.
    noticeUntilUnixMs: job.status === 'failed' ? now + FAILURE_NOTICE_MS
      : job.status === 'complete' ? now + NOTICE_MS : item.noticeUntilUnixMs,
    error,
  } : item), storage);
  notify();
}

export function markOperationUnavailable(id: string, storage = activeJournal, now = Date.now()): void {
  const records = readResumableOperations(storage, now);
  if (storage === activeJournal) lastResponses.delete(id);
  const current = records.find(item => item.id === id);
  if (!current || (current.status !== 'queued' && current.status !== 'running')) return;
  writeRecords(records.map(item => item.id === id ? {
    ...item,
    status: 'unavailable',
    stage: 'Status no longer available. Check the result before retrying.',
    updatedAtUnixMs: Math.max(item.createdAtUnixMs, now),
    noticeUntilUnixMs: now + FAILURE_NOTICE_MS,
  } : item), storage);
  notify();
}

export function dismissOperationNotice(id: string, storage = activeJournal, now = Date.now()): void {
  const records = readResumableOperations(storage, now);
  writeRecords(records.map(item => item.id === id ? { ...item, noticeUntilUnixMs: 0 } : item), storage);
  notify();
}

export function forgetResumableOperation(
  id: string,
  storage: StorageLike | null = activeJournal,
): void {
  if (storage === activeJournal) lastResponses.delete(id);
  writeRecords(readResumableOperations(storage).filter((item) => item.id !== id), storage);
  notify();
}

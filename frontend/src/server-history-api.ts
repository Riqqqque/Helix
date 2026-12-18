import { ApiError, expectArray, expectNumber, expectRecord, expectString, requestJson } from './api';

export type ConsoleHistoryKind = 'boot' | 'command' | 'command_response' | 'output';

export interface ConsoleHistoryEntry {
  kind: ConsoleHistoryKind;
  text: string;
  timestamp: string | null;
  timestampUnixMs: number | null;
  bootStartedAt: string | null;
}

export interface ConsoleHistoryPage {
  instanceId: string;
  entries: ConsoleHistoryEntry[];
  nextCursor: string | null;
  hasMore: boolean;
  order: 'chronological_within_page';
  paginationDirection: 'newest_to_older';
  pageTextByteLimit: number;
  retention: { maximumBytes: number; files: number; scope: 'per_server' };
  collectedAtUnixMs: number;
}

function exact<T extends string>(value: unknown, options: readonly T[], context: string): T {
  if (typeof value !== 'string' || !options.includes(value as T)) throw new ApiError(`${context} returned an invalid value.`);
  return value as T;
}

const encoder = new TextEncoder();

function optionalText(value: unknown, context: string, maximumBytes: number): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > maximumBytes || encoder.encode(value).length > maximumBytes) {
    throw new ApiError(`${context} returned an invalid value.`);
  }
  return value;
}

function optionalCount(value: unknown, context: string): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new ApiError(`${context} returned an invalid value.`);
  }
  return value;
}

export function parseConsoleHistoryPage(value: unknown): ConsoleHistoryPage {
  const root = expectRecord(value, 'console history');
  if (expectNumber(root, 'schema_version', 'console history', { integer: true }) !== 1) {
    throw new ApiError('Console history returned an unsupported schema.');
  }
  const pageTextByteLimit = expectNumber(root, 'page_text_byte_limit', 'console history', { integer: true, minimum: 1, maximum: 4 * 1024 * 1024 });
  let textBytes = 0;
  const entries = expectArray(root, 'entries', 'console history', 500).map((value) => {
    const item = expectRecord(value, 'console history entry');
    const text = item.text;
    if (text === null) throw new ApiError('Console history text cannot be null.');
    if (typeof text !== 'string') throw new ApiError('Console history text returned an invalid value.');
    if (text.length > pageTextByteLimit - textBytes) throw new ApiError('Console history exceeded its declared page limit.');
    textBytes += encoder.encode(text).length;
    if (textBytes > pageTextByteLimit) throw new ApiError('Console history exceeded its declared page limit.');
    return {
      kind: exact(item.kind, ['boot', 'command', 'command_response', 'output'] as const, 'Console history kind'),
      text,
      timestamp: optionalText(item.timestamp, 'Console history timestamp', 128),
      timestampUnixMs: optionalCount(item.timestamp_unix_ms, 'Console history timestamp'),
      bootStartedAt: optionalText(item.boot_started_at, 'Console history boot timestamp', 64),
    };
  });
  const nextCursorValue = root.next_cursor;
  const nextCursor = nextCursorValue === null ? null : optionalText(nextCursorValue, 'Console history cursor', 64);
  if (nextCursor !== null && !/^h1\.[0-9a-f]{16}\.[0-9a-f]{16}$/u.test(nextCursor)) {
    throw new ApiError('Console history returned an invalid cursor.');
  }
  if (typeof root.has_more !== 'boolean' || root.has_more !== (nextCursor !== null)) {
    throw new ApiError('Console history returned inconsistent pagination state.');
  }
  const retention = expectRecord(root.retention, 'console history retention');
  return {
    instanceId: expectString(root, 'instance_id', 'console history'),
    entries,
    nextCursor,
    hasMore: root.has_more,
    order: exact(root.order, ['chronological_within_page'] as const, 'Console history order'),
    paginationDirection: exact(root.pagination_direction, ['newest_to_older'] as const, 'Console history pagination direction'),
    pageTextByteLimit,
    retention: {
      maximumBytes: expectNumber(retention, 'maximum_bytes', 'console history retention', { integer: true, minimum: 1 }),
      files: expectNumber(retention, 'files', 'console history retention', { integer: true, minimum: 1 }),
      scope: exact(retention.scope, ['per_server'] as const, 'Console history retention scope'),
    },
    collectedAtUnixMs: expectNumber(root, 'collected_at_unix_ms', 'console history', { integer: true, minimum: 0 }),
  };
}

export function getServerLogHistory(
  instanceId: string,
  csrfToken: string,
  cursor: string | null = null,
  lines = 200,
  signal?: AbortSignal,
): Promise<ConsoleHistoryPage> {
  const query = new URLSearchParams({ lines: String(lines) });
  if (cursor !== null) query.set('cursor', cursor);
  return requestJson(
    `/api/v1/servers/${encodeURIComponent(instanceId)}/logs/history?${query.toString()}`,
    value => {
      const page = parseConsoleHistoryPage(value);
      if (page.instanceId !== instanceId) throw new ApiError('Received console history for a different server.');
      return page;
    },
    { csrfToken, signal, timeoutMs: 25_000 },
  );
}

function sameEntry(a: ConsoleHistoryEntry, b: ConsoleHistoryEntry): boolean {
  return a.kind === b.kind && a.timestamp === b.timestamp && a.timestampUnixMs === b.timestampUnixMs
    && a.bootStartedAt === b.bootStartedAt && a.text === b.text;
}

function overlapLength(left: readonly ConsoleHistoryEntry[], right: readonly ConsoleHistoryEntry[]): number {
  const maximum = Math.min(left.length, right.length);
  const start = left.length - maximum;
  let matched = 0;
  while (matched < maximum && sameEntry(left[start + matched]!, right[matched]!)) matched++;
  if (matched === maximum) return maximum;

  // KMP prefix lengths avoid rescanning repeated log lines at a page boundary.
  const prefix = new Uint32Array(maximum);
  const advance = (entry: ConsoleHistoryEntry, length: number): number => {
    while (!sameEntry(entry, right[length]!)) {
      if (length === 0) return 0;
      length = prefix[length - 1]!;
    }
    return length + 1;
  };
  for (let i = 1; i < maximum; i++) prefix[i] = advance(right[i]!, prefix[i - 1]!);
  for (let i = start + matched; i < left.length; i++) matched = advance(left[i]!, matched);
  return matched;
}

export function mergeLatestConsoleHistory(
  current: ConsoleHistoryEntry[],
  latest: readonly ConsoleHistoryEntry[],
): ConsoleHistoryEntry[] {
  const overlap = overlapLength(current, latest);
  return overlap === latest.length ? current : [...current, ...latest.slice(overlap)];
}

export type HistoryWindow = Pick<ConsoleHistoryPage, 'entries' | 'nextCursor'>;

// After a busy burst or a hidden tab, the latest page may no longer touch
// the displayed tail. Keep its cursor so Load older can still fill that gap.
export function followConsoleTail(current: HistoryWindow, latest: HistoryWindow): HistoryWindow {
  if (!current.entries.length || !latest.entries.length) return latest;
  const entries = mergeLatestConsoleHistory(current.entries, latest.entries);
  if (entries === current.entries) return current;
  if (entries.length === current.entries.length + latest.entries.length ||
      entries.length > 2000 || entries.reduce((sum, entry) => sum + entry.text.length, 0) > 4 * 1024 * 1024) {
    return latest;
  }
  return { entries, nextCursor: current.nextCursor };
}

export function prependOlderConsoleHistory(
  current: readonly ConsoleHistoryEntry[],
  older: readonly ConsoleHistoryEntry[],
): ConsoleHistoryEntry[] {
  if (older.length === 0) return [...current];
  if (current.length === 0) return [...older];
  const overlap = overlapLength(older, current);
  return [...older.slice(0, older.length - overlap), ...current];
}

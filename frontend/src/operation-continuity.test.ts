import { describe, expect, it } from 'vitest';
import {
  bindOperationJournal,
  lastOperationResponse,
  dismissOperationNotice,
  forgetResumableOperation,
  markOperationUnavailable,
  beginMutationRequest,
  endMutationRequest,
  mutationRefreshIsUnsafe,
  readResumableOperations,
  visibleOperationNotices,
  rememberOperationDispatch,
  updateResumableOperation,
} from './operation-continuity';

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

const id = '12345678-1234-4234-8234-123456789abc';
const now = 1_000_000;
const job = {
  id, kind: 'server', stage: 'Starting', progressPercent: 35,
  createdAtUnixMs: now, updatedAtUnixMs: now, result: null, error: null,
};

describe('operation continuity journal', () => {
  it('expires the initial notice even while progress keeps changing, then shows the result once', () => {
    const memory = storage();
    rememberOperationDispatch('/api/v1/servers', { jobId: id }, memory, now);
    const notices = (elapsed: number) => visibleOperationNotices(readResumableOperations(memory, now + elapsed), now + elapsed);
    updateResumableOperation({ ...job, status: 'running' }, memory, now + 7_000);
    rememberOperationDispatch('/api/v1/servers', { jobId: id }, memory, now + 7_500);
    expect(notices(7_999)).toHaveLength(1);
    expect(notices(8_000)).toHaveLength(0);
    expect(readResumableOperations(memory, now + 8_000)[0]?.status).toBe('running');
    updateResumableOperation({ ...job, status: 'complete' }, memory, now + 10_000);
    updateResumableOperation({ ...job, status: 'running' }, memory, now + 11_000);
    updateResumableOperation({ ...job, status: 'complete' }, memory, now + 13_000);
    expect(notices(17_999)[0]?.status).toBe('complete');
    expect(notices(18_000)).toHaveLength(0);
    expect(readResumableOperations(memory, now + 18_000)[0]?.status).toBe('complete');
  });

  it('lets a running notice close without losing a subsequent failure or extending other notices', () => {
    const memory = storage();
    rememberOperationDispatch('/api/v1/servers', { jobId: id }, memory, now);
    dismissOperationNotice(id, memory, now + 500);
    updateResumableOperation({ ...job, status: 'running' }, memory, now + 1_000);
    expect(visibleOperationNotices(readResumableOperations(memory, now + 1_000), now + 1_000)).toEqual([]);
    updateResumableOperation({ ...job, status: 'failed', error: 'Failed' }, memory, now + 2_000);
    updateResumableOperation({ ...job, status: 'failed', error: 'Failed' }, memory, now + 2_500);
    rememberOperationDispatch('/api/v1/hooks/install', { jobId: 'aaa45678-1234-4234-8234-123456789abc' }, memory, now + 3_000);
    const records = readResumableOperations(memory, now + 3_000);
    expect(visibleOperationNotices(records, now + 10_000)).toHaveLength(2);
    expect(visibleOperationNotices(records, now + 11_000).map(item => item.id)).toEqual([id]);
    expect(visibleOperationNotices(records, now + 14_000)).toEqual([]);
    expect(records.find(item => item.id === id)?.error).toBe('Failed');
  });

  it('distinguishes confirmed contact from progress without extending notices or persisting checks', () => {
    const memory = storage();
    const unbind = bindOperationJournal('owner', memory);
    try {
      rememberOperationDispatch('/api/v1/servers/id/actions', { jobId: id }, undefined, now);
      const running = { ...job, kind: 'server_update', status: 'running' as const };
      updateResumableOperation(running, undefined, now + 1_000);
      const [first] = readResumableOperations(undefined, now + 1_000);
      expect(first?.label).toBe('Server update');
      updateResumableOperation(running, undefined, now + 61_000);
      const current = readResumableOperations(undefined, now + 61_000);
      expect(current[0]).toEqual(first);
      expect(lastOperationResponse(id)).toBe(now + 61_000);
      expect(visibleOperationNotices(current, now + 61_000)).toEqual([]);
    } finally {
      unbind();
    }
    expect(lastOperationResponse(id)).toBeNull();
  });

  it('stops tracking missing jobs without asserting failure or resurrecting an expired notice', () => {
    const memory = storage();
    rememberOperationDispatch('/api/v1/servers', { jobId: id }, memory, now);
    markOperationUnavailable(id, memory, now + 1_000);
    markOperationUnavailable(id, memory, now + 2_000);
    const records = readResumableOperations(memory, now + 13_000);
    expect(records[0]).toMatchObject({ status: 'unavailable', error: null });
    expect(visibleOperationNotices(records, now + 13_000)).toEqual([]);
  });

  it('keeps older active work when recent completed jobs fill the journal', () => {
    const memory = storage();
    rememberOperationDispatch('/api/v1/servers', { jobId: id }, memory, now);
    for (let index = 0; index < 25; index += 1) {
      const jobId = index.toString().padStart(8, '0') + '-1234-4234-8234-123456789abc';
      rememberOperationDispatch('/api/v1/servers', { jobId }, memory, now + index);
      updateResumableOperation({ ...job, id: jobId, status: 'complete' }, memory, now + index);
    }
    const records = readResumableOperations(memory, now + 30);
    expect(records).toHaveLength(24);
    expect(records.some(record => record.id === id)).toBe(true);
  });

  it('still tracks and expires notices in this tab when browser storage is blocked', () => {
    const unbind = bindOperationJournal('alpha', null);
    try {
      rememberOperationDispatch('/api/v1/servers', { jobId: id }, undefined, now);
      const records = readResumableOperations(undefined, now + 9_000);
      expect(records[0]?.id).toBe(id);
      expect(visibleOperationNotices(records, now + 9_000)).toEqual([]);
    } finally {
      unbind();
    }
  });

  it('keeps delayed responses tied to the account that started them across logout and reload', () => {
    const memory = storage();
    const unbind = bindOperationJournal('alpha', memory);
    const pending = beginMutationRequest();
    unbind();
    const loggedIn = bindOperationJournal('beta', memory);
    try {
      rememberOperationDispatch('/api/v1/servers', { jobId: id }, pending, now);
      expect(readResumableOperations()).toHaveLength(0);
    } finally {
      endMutationRequest();
      loggedIn();
    }
    const reloaded = bindOperationJournal('alpha', memory);
    try {
      const records = readResumableOperations(undefined, now + 9_000);
      expect(records[0]?.id).toBe(id);
      expect(visibleOperationNotices(records, now + 9_000)).toEqual([]);
    } finally {
      reloaded();
    }
  });

  it('keeps runtime changes discoverable after a refresh', () => {
    const memory = storage();
    rememberOperationDispatch('/api/v1/servers/helix%3Atest/runtime', { job_id: id }, memory, 1_000);
    expect(readResumableOperations(memory, 1_001)[0]).toMatchObject({ id, label: 'Server runtime change', status: 'queued' });
  });
  it('captures only an opaque accepted job receipt', () => {
    const memory = storage();
    rememberOperationDispatch('/api/v1/servers/minecraft/modpacks', { jobId: id, secret: 'not stored' }, memory, 1_000);
    expect(readResumableOperations(memory, 1_000)).toEqual([expect.objectContaining({
      id,
      label: 'Minecraft modpack creation',
      status: 'queued',
    })]);
    expect(memory.getItem('helix.operations.v1')).not.toContain('secret');
  });

  it('updates status without resubmitting the original action', () => {
    const memory = storage();
    const now = Date.now();
    rememberOperationDispatch('/api/v1/servers/minecraft', { job_id: id }, memory, now);
    updateResumableOperation({
      id,
      kind: 'minecraft_create',
      status: 'running',
      stage: 'Starting Minecraft',
      progressPercent: 82,
      createdAtUnixMs: now,
      updatedAtUnixMs: now + 1_000,
      result: null,
      error: null,
    }, memory);
    expect(readResumableOperations(memory, now + 1_000)[0]).toMatchObject({
      status: 'running',
      stage: 'Starting Minecraft',
      progressPercent: 82,
    });
    forgetResumableOperation(id, memory);
    expect(readResumableOperations(memory, now + 1_000)).toEqual([]);
  });

  it('ignores malformed, stale, and separately resumable storage analysis jobs', () => {
    const memory = storage();
    rememberOperationDispatch('/api/v1/storage/analysis/start', { jobId: id }, memory, 1_000);
    rememberOperationDispatch('/api/v1/servers/minecraft', { jobId: 'bad' }, memory, 1_000);
    expect(readResumableOperations(memory, 1_000)).toEqual([]);
  });

  it('tracks overlapping mutation requests until every response is settled', () => {
    expect(mutationRefreshIsUnsafe()).toBe(false);
    beginMutationRequest();
    beginMutationRequest();
    expect(mutationRefreshIsUnsafe()).toBe(true);
    endMutationRequest();
    expect(mutationRefreshIsUnsafe()).toBe(true);
    endMutationRequest();
    expect(mutationRefreshIsUnsafe()).toBe(false);
  });
});

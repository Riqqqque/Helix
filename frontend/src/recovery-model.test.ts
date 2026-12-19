import { describe, expect, it, vi } from 'vitest';
import { parseBackupCatalog } from './control-api';
import { buildTimeline, loadCatalogs } from './recovery-model';
import { serverBackupsHash, serverIdFromHash, serverToolFromHash } from './server-hash';
import { dashboardSectionForHash } from './navigation';
import { ApiError } from './api';

function catalog(id: string, date: number, present = true) {
  return parseBackupCatalog({
    instance_id: id, policy: null, trash: [], trash_policy: { note: 'Manual retention' },
    backups: [{id: String(date), created_at_unix_ms: date, size_bytes: 12, definition_present: present}],
  });
}
describe('Recovery center', () => {
  it('distinguishes missing definitions and unreadable catalogs from usable backups', () => {
    const entries = new Map([['a', catalog('a', 1700000000001)], ['b', catalog('b', 1700000000002, false)], ['c', null]]);
    const all = buildTimeline(entries, '');
    expect(all).toMatchObject({ covered: 1, unavailable: 1, bytes: 24 });
    expect(all.points.map(p => p.serverId)).toEqual(['b', 'a']);
    expect(buildTimeline(entries, 'a').bytes).toBe(12);
  });
  it('keeps encoded server identities distinct', () => {
    const id = 'helix:foo/?tab=backups';
    expect(serverIdFromHash(serverBackupsHash(id))).toBe(id);
    expect(serverToolFromHash(serverBackupsHash(id), id)).toBe('backups');
    expect(serverToolFromHash(serverBackupsHash(id), 'other')).toBeUndefined();
    expect(serverToolFromHash('#servers/test?tab=delete', 'test')).toBeUndefined();
    expect(dashboardSectionForHash(serverBackupsHash(id))).toBe('servers');
    expect(dashboardSectionForHash('#recovery')).toBe('recovery');
  });
  it('bounds concurrency, isolates errors and rejects cross-server responses', async () => {
    let active = 0;
    let peak = 0;
    const accept = vi.fn();
    await loadCatalogs(['a','b','c','d'], 'token', new AbortController().signal, accept, vi.fn(), async id => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      if (id === 'b') throw new Error();
      return catalog(id === 'd' ? 'c' : id, 1700000000001);
    });
    expect(peak).toBe(2);
    expect(accept).toHaveBeenCalledWith('d', null);
    expect(accept).toHaveBeenCalledWith('b', null);
    expect(accept).toHaveBeenCalledWith('a', expect.objectContaining({ instanceId: 'a' }));
    expect(accept).toHaveBeenCalledTimes(4);
  });
  it('stops loading after session expiry or cancellation', async () => {
    const accept = vi.fn();
    const expired = vi.fn();
    const controller = new AbortController();
    const read = vi.fn(async () => { throw new ApiError('expired', 401); });
    await loadCatalogs(['a','b','c'], 'token', controller.signal, accept, expired, read);
    expect(expired).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
    controller.abort();
    await loadCatalogs(['c'], 'token', controller.signal, accept, expired, read);
    expect(read).toHaveBeenCalledTimes(2);
    expect(accept).not.toHaveBeenCalled();
  });
});

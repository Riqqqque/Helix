import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPoll, pollWhenVisible } from './polling';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function pending() {
  let resolve!: (value: string) => void;
  let reject!: (error: Error) => void;
  const value = new Promise<string>((res, rej) => { resolve = res; reject = rej; });
  return { resolve, reject, value };
}

describe('dashboard polling', () => {
  it('drops ticks for a slow resource while independent reads finish', async () => {
    const slow = pending();
    const read = vi.fn(() => slow.value);
    const accept = vi.fn();
    const inventory = createPoll(read, accept, vi.fn());
    const servers = createPoll(async () => 'servers', accept, vi.fn());
    const first = inventory.tick();
    for (let i = 0; i < 10; i++) {
      void inventory.tick();
      await servers.tick();
    }
    expect(accept).toHaveBeenCalledTimes(10);
    expect(accept).toHaveBeenLastCalledWith('servers');
    slow.resolve('inventory');
    await first;
    expect(accept).toHaveBeenLastCalledWith('inventory');
    expect(read).toHaveBeenCalledOnce();
  });

  it('replaces pre-write requests and rejects late results without unlocking a newer poll', async () => {
    const old = pending();
    const next = pending();
    const read = vi.fn<(signal: AbortSignal) => Promise<string>>().mockReturnValue(next.value).mockReturnValueOnce(old.value);
    const accept = vi.fn();
    const fail = vi.fn();
    const poll = createPoll(read, accept, fail);
    const first = poll.tick();
    const replacement = poll.refresh();
    expect(read.mock.calls[0]![0].aborted).toBe(true);
    old.resolve('obsolete');
    await first;
    void poll.tick();
    expect(read).toHaveBeenCalledTimes(2);
    next.resolve('fresh');
    await replacement;
    expect(accept).toHaveBeenCalledExactlyOnceWith('fresh');
    expect(fail).not.toHaveBeenCalled();
  });

  it('retries failures but ignores late errors and refreshes after unmount', async () => {
    const retry = pending();
    const read = vi.fn(() => retry.value).mockRejectedValueOnce(new Error('offline'));
    const fail = vi.fn();
    const poll = createPoll(read, vi.fn(), fail);
    await poll.tick();
    const current = poll.tick();
    poll.stop();
    retry.reject(new Error('late failure'));
    await current;
    await poll.refresh();
    expect(fail).toHaveBeenCalledExactlyOnceWith(new Error('offline'));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('skips hidden ticks, refreshes when visible and releases timers and listeners', () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
    vi.stubGlobal('document', page);
    const tick = vi.fn();
    const stop = pollWhenVisible(tick, 2_000);
    vi.advanceTimersByTime(10_000);
    expect(tick).not.toHaveBeenCalled();
    page.visibilityState = 'visible';
    page.dispatchEvent(new Event('visibilitychange'));
    expect(tick).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(2_000);
    expect(tick).toHaveBeenCalledTimes(2);
    stop();
    page.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(4_000);
    expect(tick).toHaveBeenCalledTimes(2);
  });
});

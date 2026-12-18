// A slow read drops timer ticks. Explicit refreshes after writes must read fresh data.
export function createPoll<T>(
  read: (signal: AbortSignal) => Promise<T>,
  accept: (value: T) => void,
  fail: (error: unknown) => void,
  start?: () => void,
) {
  let active: AbortController | null = null;
  let stopped = false;
  const run = async (replace = false): Promise<void> => {
    if (stopped || (active !== null && !replace)) return;
    active?.abort();
    const controller = new AbortController();
    active = controller;
    start?.();
    try {
      const result = await read(controller.signal);
      if (!controller.signal.aborted) accept(result);
    } catch (error) {
      if (!controller.signal.aborted) fail(error);
    } finally {
      if (active === controller) active = null;
    }
  };
  return {
    tick: () => run(),
    refresh: () => run(true),
    stop: () => {
      stopped = true;
      active?.abort();
    },
  };
}

export function pollWhenVisible(tick: () => void, intervalMs: number): () => void {
  const update = (): void => {
    if (document.visibilityState !== 'hidden') tick();
  };
  const timer = window.setInterval(update, intervalMs);
  document.addEventListener('visibilitychange', update);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', update);
  };
}

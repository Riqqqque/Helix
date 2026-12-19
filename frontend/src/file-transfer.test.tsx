import { render } from 'preact-render-to-string';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFileTransfer } from './file-transfer';
import { bindTransferSession, currentTransfer } from './file-transfer-status';

const file = new File(['abcdef'], 'report.txt');
const expired = vi.fn();
let unbind: () => void;
const paths: string[] = [];
const chunks: string[] = [];
function mockUpload(lose: number, loseFinish = false) {
  vi.stubGlobal('fetch', async (path: string, { body }: RequestInit) => {
    const step = path.split('/').at(-1)!;
    paths.push(step);
    const data = JSON.parse(String(body)) as { offset: number; target: {parent: string} };
    const common = { upload_id: 'fixture', expected_size: 6 };
    if (step === 'begin') {
      expect(data.target.parent).toBe('/first');
      return Response.json({ ...common, purpose: 'storage', max_chunk_bytes: 3 });
    }
    if (step === 'chunk') {
      chunks.push(String(body));
      if (lose-- > 0) throw new TypeError('connection lost');
      return Response.json({ ...common, bytes_written: data.offset + 3 });
    }
    if (step === 'finish' && loseFinish) throw new TypeError('lost response');
    return Response.json({ path: '/first/report.txt' });
  });
}
function markup() {
  return render(<>{currentTransfer('session')?.view()}</>);
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', new EventTarget());
  unbind = bindTransferSession({ csrfToken: 'session', onSessionExpired: expired });
  paths.length = chunks.length = 0;
});
afterEach(() => {
  unbind();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('background storage transfers', () => {
  it('resumes only the original file and folder, and dismisses a completed batch', async () => {
    mockUpload(1);
    const result = startFileTransfer('/first', [file], 'session');
    await vi.advanceTimersByTimeAsync(0);
    expect(markup()).toContain('Reconnecting');
    await expect(startFileTransfer('/second', [file], 'session')).rejects.toThrow(/current upload/u);
    await vi.advanceTimersByTimeAsync(1001);
    await result;
    expect(chunks).toHaveLength(3);
    expect(chunks[1]).toBe(chunks[0]);
    expect(chunks[2]).not.toBe(chunks[1]);
    expect(paths).toEqual(['begin', 'chunk', 'chunk', 'chunk', 'finish']);
    expect(markup()).toContain('Upload complete');
    await vi.advanceTimersByTimeAsync(8000);
    expect(currentTransfer('session')).toBeNull();
  });

  it('pauses after two automatic retries, waits, and resumes from the retained offset', async () => {
    mockUpload(3);
    const result = startFileTransfer('/first', [file], 'session');
    await vi.advanceTimersByTimeAsync(15000);
    expect(chunks).toHaveLength(3);
    expect(markup()).toContain('Paused');
    currentTransfer('session')!.toggle();
    await result;
    expect(chunks[3]).toBe(chunks[0]);
    expect(markup()).toContain('All files were saved');
  });

  it('keeps a deliberate pause before the first write and expires it safely', async () => {
    mockUpload(0);
    const result = startFileTransfer('/first', [file], 'session');
    currentTransfer('session')!.toggle();
    await vi.advanceTimersByTimeAsync(8 * 60_000 + 20);
    await result;
    expect(paths).toEqual(['begin', 'abort']);
    expect(markup()).toContain('pause expired');
  });

  it('cancels on account change without sharing progress or continuing the batch', async () => {
    mockUpload(2);
    const result = startFileTransfer('/first', [file, new File(['z'], 'other.txt')], 'session');
    await vi.advanceTimersByTimeAsync(1);
    expect(currentTransfer('other')).toBeNull();
    unbind();
    unbind = bindTransferSession({ csrfToken: 'other', onSessionExpired: expired });
    await result;
    expect(paths).toEqual(['begin', 'chunk', 'abort']);
    expect(currentTransfer('other')).toBeNull();
    await expect(startFileTransfer('/first', [file], 'session')).rejects.toThrow(/Sign in/u);
    expect(expired).not.toHaveBeenCalled();
  });

  it('does not retry an uncertain final save or begin the next item', async () => {
    mockUpload(0, true);
    await startFileTransfer('/first', [file, new File(['z'], 'other.txt')], 'session');
    expect(paths).toEqual(['begin', 'chunk', 'chunk', 'finish', 'abort']);
    expect(markup()).toContain('Check the destination');
  });
  it('validates the entire batch before sending a single request', async () => {
    mockUpload(0);
    await expect(startFileTransfer('/first', [file, file], 'session')).rejects.toThrow(/same name/u);
    await expect(startFileTransfer('/first', [file, new File([], 'empty')], 'session')).rejects.toThrow(/regular files/u);
    expect(paths).toEqual([]);
  });
});

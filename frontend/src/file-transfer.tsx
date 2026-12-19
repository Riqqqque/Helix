import { ApiError } from './api';
import { ProgressBar } from './dashboard-ui';
import { beginTransfer, type Transfer } from './file-transfer-status';
import { isSafeUploadName, MAX_STORAGE_UPLOAD_BYTES, temporaryUploadFailure, uploadHostFile } from './file-upload';
import { formatBytes } from './format';
import './file-transfer.css';

function protectTab(event: BeforeUnloadEvent): void {
  event.preventDefault();
  event.returnValue = true;
}

export async function startFileTransfer(parent: string, files: readonly File[], csrfToken: string): Promise<void> {
  const count = files.length;
  if (!count) return;
  const queue = [...files];
  const names = new Set<string>();
  let total = 0;
  for (const file of queue) {
    if (!isSafeUploadName(file.name) || file.size === 0 || file.size > MAX_STORAGE_UPLOAD_BYTES) {
      throw new Error('Choose regular files between 1 byte and 256 MiB with valid names.');
    }
    if (names.has(file.name)) throw new Error('Two files have the same name. Rename one and try again.');
    names.add(file.name);
    total += file.size;
  }
  const controller = new AbortController();
  const { signal } = controller;
  let saved = 0;
  let confirmed = 0;
  let completed = 0;
  let name = queue[0]!.name;
  let phase = 'Starting';
  let message = 'You can browse Helix. Keep this tab open.';
  let paused = false;
  let finishing = false;
  let wake: (() => void) | null = null;
  let dismissal: ReturnType<typeof setTimeout> | undefined;
  function cancel() {
    clearTimeout(dismissal);
    if (transfer.running) phase = 'Cancelling';
    controller.abort();
    wake?.();
    if (transfer.running) notify();
  }
  function toggle() {
    paused = !paused;
    phase = paused ? 'Pausing' : 'Resuming';
    wake?.();
    notify();
  }
  const transfer: Transfer = {
    parent,
    running: true,
    cancel,
    toggle,
    view() {
      const percent = Math.min(transfer.running ? 99 : 100, Math.floor(confirmed * 100 / total));
      return (
        <section class="file-upload-progress file-transfer" aria-label="File transfer">
          <div class="file-transfer__row">
            <div class="file-transfer__detail">
              <strong role="status">{phase} · {name}</strong>
              <span>{parent} · {completed} of {count} saved · {formatBytes(confirmed)} of {formatBytes(total)}</span>
            </div>
            {transfer.running ? <>
              <button type="button" class="button" disabled={finishing || signal.aborted} onClick={toggle}>{paused ? 'Resume' : 'Pause'}</button>
              <button type="button" class="button button--quiet" disabled={finishing || signal.aborted} onClick={cancel}>Cancel</button>
            </> : <button type="button" class="button button--quiet" onClick={() => { clearTimeout(dismissal); notify(true); }}>Dismiss</button>}
          </div>
          {transfer.running && <ProgressBar value={percent} />}
          <span>{message}</span>
        </section>
      );
    },
  };
  const { notify, expired } = beginTransfer(csrfToken, transfer);
  const wait = (ms: number, expire = false) => new Promise<void>(resolve => {
    const timer = setTimeout(() => {
      if (expire) controller.abort(new Error('The pause expired. Select the remaining files again.'));
      wake?.();
    }, ms);
    wake = () => {
      clearTimeout(timer);
      wake = null;
      resolve();
    };
  });
  async function checkpoint(offset: number, failed: number) {
    signal.throwIfAborted();
    confirmed = saved + offset;
    if (failed && !paused && failed <= 2) {
      phase = 'Reconnecting';
      message = `Retry ${failed} of 2. Only the unconfirmed chunk will be sent again.`;
      notify();
      await wait(failed * 1000);
    }
    signal.throwIfAborted();
    if (failed > 2) paused = true;
    if (paused) {
      phase = 'Paused';
      message = `${failed ? 'Connection interrupted. ' : ''}Resume within 8 minutes. Keep this tab open.`;
      notify();
      await wait(8 * 60_000, true);
    }
    signal.throwIfAborted();
    message = 'You can browse Helix. Keep this tab open.';
    phase = 'Uploading';
    notify();
  }
  window.addEventListener('beforeunload', protectTab);
  try {
    for (const file of queue) {
      signal.throwIfAborted();
      name = file.name;
      finishing = false;
      phase = 'Starting';
      notify();
      const result = await uploadHostFile({
        file, purpose: 'storage', parent, csrfToken, signal, checkpoint,
        onFinish: () => { finishing = true; phase = 'Saving'; notify(); },
      });
      if (result.path !== `${parent.replace(/\/$/u, '')}/${name}`) {
        throw new Error('The host returned a different destination. Check the folder before retrying.');
      }
      saved += file.size;
      completed++;
    }
    phase = 'Upload complete';
    message = 'All files were saved.';
  } catch (error) {
    const cancelled = signal.aborted && signal.reason instanceof DOMException;
    phase = cancelled ? 'Upload cancelled' : 'Upload stopped';
    if (error instanceof ApiError && (error.status === 401 || error.code === 'csrf_rejected')) expired();
    message = finishing && (temporaryUploadFailure(error) || (error instanceof ApiError && error.status === null))
      ? 'The final save could not be confirmed. Check the destination before retrying.'
      : cancelled ? 'Already saved files remain in the folder.'
      : error instanceof Error ? error.message : 'The host could not complete the upload.';
  } finally {
    window.removeEventListener('beforeunload', protectTab);
    transfer.running = false;
    confirmed = saved;
    if (notify()) dismissal = setTimeout(() => notify(true), completed === count ? 8000 : 12_000);
  }
}

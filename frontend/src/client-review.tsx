import { useEffect, useRef, useState } from 'preact/hooks';
import { ApiError, expectArray, expectBoolean, expectRecord, expectString, requestJson } from './api';
import { clientArchive, hasClientPins, localImportAllowed, type ClientPack } from './client-pack';
import type { BrokerJob } from './control-api';
import { InlineError, ProgressBar } from './dashboard-ui';
import { formatJobStage } from './format';
import { matchingRelease, type ModpackSelection } from './modpack-api';
import { uploadHostFile } from './file-upload';
import { useJobPolling, type JobPollingController } from './job-polling';
import './client-review.css';

export function parseReview(value: unknown) {
  const context = 'Import review';
  const raw = expectRecord(value, context);
  function paths(key: string) {
    const items = expectArray(raw, key, context, 16384);
    if (!items.every((item): item is string => typeof item === 'string' && item.length > 0)) {
      throw new Error('Incomplete import review. Check the files again.');
    }
    return items;
  }
  let release: ClientPack['release'];
  if (raw.release != null) {
    const hint = expectRecord(raw.release, context);
    const project = expectString(hint, 'project', context);
    const file = expectString(hint, 'file', context);
    if (![project, file].every(id => /^[1-9][0-9]{0,19}$/u.test(id))) throw new Error('Invalid CurseForge release in the review.');
    release = { project, file };
  }
  return {
    release,
    id: expectString(raw, 'review_id', context),
    install: paths('install'), replace: paths('replace'), ignored: paths('ignored'),
    disabled: paths('disabled'), quarantined: paths('quarantined'), warnings: paths('warnings'),
    allowed: expectBoolean(raw, 'can_apply', context),
  };
}
type Review = ReturnType<typeof parseReview>;
type Selection = { report: Review; pack: ClientPack; instanceId?: string; source: string };

export function importJob(action: 'review' | 'apply', body: Record<string, string>, csrfToken: string, signal?: AbortSignal) {
  return requestJson('/api/v1/servers/minecraft/modpacks/' + action, value => {
    const id = expectString(expectRecord(value, 'Import job'), 'job_id', 'Import job');
    const now = Date.now();
    const job: BrokerJob = {
      id, kind: 'minecraft_import_' + action, status: 'queued', stage: 'Queued', progressPercent: 0,
      createdAtUnixMs: now, updatedAtUnixMs: now, result: null, error: null,
    };
    return job;
  }, { method: 'POST', body, csrfToken, signal, timeoutMs: 20_000 });
}

export async function uploadForReview(pack: ClientPack, instanceId: string | undefined, csrfToken: string,
  signal: AbortSignal, progress: (label: string, percent: number) => void) {
  if (!localImportAllowed(pack) || (!instanceId && !hasClientPins(pack))) throw new Error('Check the release and loader versions.');
  signal.throwIfAborted();
  const file = await clientArchive(pack, percent => progress('Preparing files', percent), signal);
  signal.throwIfAborted();
  progress('Uploading', 0);
  const { path } = await uploadHostFile({
    file, purpose: 'client_pack', csrfToken, signal, onProgress: percent => progress('Uploading', percent),
  });
  signal.throwIfAborted();
  const job = await importJob('review', {
    source_path: path,
    ...(instanceId ? { instance_id: instanceId }
      : { minecraft_version: pack.minecraft, loader: pack.loader, loader_version: pack.version }),
  }, csrfToken, signal);
  return { job, path };
}

export function useClientReview(pack: ClientPack | null, csrfToken: string, onSessionExpired: () => void, instanceId?: string) {
  const [progress, setProgress] = useState<{ label: string; percent: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState<{ job: BrokerJob; path: string } | null>(null);
  const [result, setResult] = useState<Selection | null>(null);
  const [override, setOverride] = useState<Selection | null>(null);
  const upload = useRef<AbortController | null>(null);
  const job = current?.job ?? null;
  const selection = result?.pack === pack && result.instanceId === instanceId ? result : null;
  const approved = selection?.report.allowed && (!selection.report.release || override === selection);
  useEffect(() => {
    setProgress(null);
    setCurrent(null);
    setResult(null);
    setOverride(null);
    setError(null);
    return () => { upload.current?.abort(); upload.current = null; };
  }, [pack, instanceId, csrfToken]);

  const polling = useJobPolling({
    csrfToken, job, onSessionExpired,
    onJob(next) {
      if (!current || !pack || next.id !== current.job.id) return;
      setCurrent({ ...current, job: next });
      if (next.status === 'complete') {
        try {
          setResult({ pack, source: current.path, report: parseReview(next.result), ...(instanceId ? { instanceId } : {}) });
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : 'Could not read the import report.');
        }
      }
    },
    onComplete: () => undefined,
  });

  async function start() {
    if (!pack || upload.current || job?.status === 'running' || job?.status === 'queued') return;
    const controller = new AbortController();
    upload.current = controller;
    const signal = controller.signal;
    setError(null);
    setCurrent(null);
    setResult(null);
    const update = (label: string, percent: number) => { if (!signal.aborted) setProgress({ label, percent }); };
    update('Preparing files', 0);
    try {
      const pending = await uploadForReview(pack, instanceId, csrfToken, signal, update);
      if (!signal.aborted) setCurrent(pending);
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof ApiError && (cause.status === 401 || cause.code === 'csrf_rejected')) onSessionExpired();
      else setError(cause instanceof Error ? cause.message : 'Could not inspect these files.');
    } finally {
      if (upload.current === controller) {
        upload.current = null;
        setProgress(null);
      }
    }
  }
  function cancel() {
    upload.current?.abort();
    upload.current = null;
    setProgress(null);
  }
  return { selection, approved, progress, error, job, polling, start, cancel,
    override: override === selection, confirm: (checked: boolean) => setOverride(checked ? selection : null),
  };
}

export function ImportProgress({ job, polling }: { job: BrokerJob; polling: JobPollingController }) {
  return <>
    {(job.status === 'queued' || job.status === 'running') && <div role="status">
      {formatJobStage(job.stage)} · {job.progressPercent}%
      <ProgressBar value={job.progressPercent} />
    </div>}
    {job.status === 'failed' && <span role="alert">{job.error || 'The import job failed. Check Activity for details.'}</span>}
    <InlineError message={polling.error} />
    {polling.paused && <button type="button" class="button" onClick={polling.resume}>Resume status check</button>}
  </>;
}

export function ReviewList({ title, files, open = false }: { title: string; files: string[]; open?: boolean }) {
  if (!files.length) return null;
  return <details open={open}>
    <summary>{title} ({files.length})</summary>
    <pre>{files.join('\n')}</pre>
  </details>;
}

export function ReviewReport({ report }: { report: Review }) {
  return <>
    <strong>{report.allowed ? 'Ready for review' : 'Import blocked'} · {report.install.length} to install · {report.replace.length} to replace</strong>
    <ReviewList title="Warnings" files={report.warnings} open />
    <ReviewList title="Quarantined" files={report.quarantined} open />
    <ReviewList title="Disabled" files={report.disabled} />
    <ReviewList title="Replace existing files" files={report.replace} open />
    <ReviewList title="Install" files={report.install} />
    <ReviewList title="Ignored or unchanged" files={report.ignored} />
    {!report.allowed && <span role="alert">Nothing was installed. Resolve the issues above and select the files again.</span>}
  </>;
}

export function ClientReview({ pack, review, locked = false }: {
  pack: ClientPack; review: ReturnType<typeof useClientReview>; locked?: boolean;
}) {
  const { selection, progress, job, error, polling, start, cancel } = review;
  return <section class="import-review" aria-label="Smart import review">
    <ReviewList title="Skipped on this device" files={pack.ignored} />
    {progress && <>
      <span role="status">{progress.label} · {progress.percent}%</span>
      <ProgressBar value={progress.percent} />
      <button type="button" class="button button--quiet" onClick={cancel}>Cancel upload</button>
    </>}
    {job && <ImportProgress job={job} polling={polling} />}
    <InlineError message={error} />
    {selection && <ReviewReport report={selection.report} />}
    {!progress && (!job || job.status === 'failed' || job.status === 'complete') && !locked && <>
      {!selection && <small>Review checks the upload without starting a game or changing server files.</small>}
      <button type="button" class={'button ' + (selection ? 'button--quiet' : 'button--primary')} onClick={() => void start()}>
        {selection ? 'Upload and check again' : 'Upload and review files'}
      </button>
    </>}
  </section>;
}

export function ZipRelease({ review, csrfToken, onSessionExpired, onSelect, onUpdate, locked }: {
  review: ReturnType<typeof useClientReview>; csrfToken: string; onSessionExpired: () => void;
  onSelect?: (release: ModpackSelection) => void; onUpdate?: (() => void) | undefined; locked: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), [review.selection]);
  const release = review.selection?.report.release;
  if (!release) return null;
  async function choose() {
    if (!release || !onSelect || busy) return;
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError(null);
    review.confirm(false);
    try {
      const matched = await matchingRelease(release, csrfToken, request.signal);
      if (!request.signal.aborted) onSelect(matched);
    } catch (cause) {
      if (request.signal.aborted) return;
      if (cause instanceof ApiError && (cause.status === 401 || cause.code === 'csrf_rejected')) onSessionExpired();
      else setError(cause instanceof Error ? cause.message : 'Could not find the exact release.');
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }
  return <div class="import-review">
    <strong>CurseForge release detected · {release.project} / {release.file}</strong>
    <small>{onSelect ? 'Use the matching publisher release for server files and tracked updates.'
      : onUpdate ? 'For the publisher’s server files, review the latest compatible update to your installed pack.'
      : 'To track updates for this pack, create a separate server from the catalog.'}</small>
    {onSelect && <button class="button button--primary" type="button" disabled={locked || busy} onClick={() => void choose()}>
      {busy ? 'Checking release…' : 'Use matching release'}
    </button>}
    {onUpdate && <button class="button button--primary" type="button" disabled={locked} onClick={onUpdate}>Review tracked update</button>}
    <InlineError message={error} />
    {review.selection?.report.allowed && <label class="check-row">
      <input type="checkbox" class="toggle-input" checked={review.override} disabled={locked || busy}
        onChange={event => review.confirm(event.currentTarget.checked)} />
      <span>Use the reviewed local files instead</span>
    </label>}
  </div>;
}

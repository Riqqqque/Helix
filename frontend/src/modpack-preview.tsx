import { useState } from 'preact/hooks';
import { ApiError, expectNumber, expectRecord, expectString, requestJson } from './api';
import type { BrokerJob, NativeServerDetail } from './control-api';
import { InlineError } from './dashboard-ui';
import { JobMeter } from './job-meter';
import { useJobPolling } from './job-polling';
import { Dialog } from './modal';
import type { ModpackVersion } from './modpack-api';

type Target = Pick<NativeServerDetail, 'id' | 'name' | 'software' | 'status' | 'busyWith' | 'modpack' | 'pendingChanges'>;
type Release = Pick<ModpackVersion, 'id' | 'versionNumber'>;

export function previewBlock(detail: Target, candidate: Release | null) {
  if (candidate && (!detail.modpack || detail.modpack.versionId === candidate.id)) return 'Check for an available update first.';
  if (detail.status !== 'stopped') return 'Stop this server before testing. This test never stops a running game.';
  if (detail.pendingChanges > 0) return 'Deploy or discard pending file changes first.';
  if (detail.busyWith) return 'Wait for the current server operation to finish.';
  return null;
}

export async function startPreview(detail: Target, candidate: Release | null, csrfToken: string, includeWorld = false): Promise<BrokerJob> {
  const blocked = previewBlock(detail, candidate);
  if (blocked) throw new Error(blocked);
  if (includeWorld && (candidate || !canCopyWorld(detail))) throw new Error('This test requires a fresh world.');
  const action = candidate ? '/modpack-preview' : '/clone-trial';
  const id = await requestJson('/api/v1/servers/' + encodeURIComponent(detail.id) + action,
    value => expectString(expectRecord(value, 'Trial job'), 'job_id', 'Trial job'), {
      method: 'POST', csrfToken, timeoutMs: 20_000,
      body: candidate ? { installed_version_id: detail.modpack?.versionId, version_id: candidate.id } : { include_world: includeWorld },
    });
  const now = Date.now();
  return { id, kind: candidate ? 'server_modpack_preview' : 'server_clone_trial', status: 'queued', stage: 'Queued', progressPercent: 0,
    createdAtUnixMs: now, updatedAtUnixMs: now, result: null, error: null };
}

function canCopyWorld(detail: Target) {
  return /^(vanilla|fabric|quilt|forge|neoforge)$/iu.test(detail.software);
}

export function previewSummary(value: unknown, detail: Target, candidate: Release | null, includeWorld = false) {
  try {
    const result = expectRecord(value, 'Trial');
    if (result.instance_id !== detail.id) return null;
    const count = (key: string) => {
      const n = expectNumber(result, key, 'Trial');
      if (!Number.isSafeInteger(n) || n < 0) throw new Error('Invalid count');
      return n;
    };
    if (!candidate) {
      if (result.removed !== true || result.included_world !== includeWorld) return null;
      return count('copied_files') + ' files copied. The temporary clone was removed.';
    }
    if (result.fresh_world !== true || result.updated !== false ||
        result.installed_version_id !== detail.modpack?.versionId || result.version_id !== candidate.id) return null;
    return count('managed_files') + ' managed files · ' + count('local_files') + ' local files · ' +
      count('excluded_files') + ' exclusions · ' + count('warnings') + ' warnings';
  } catch {
    return null;
  }
}

export function ModpackPreview({ detail, candidate, csrfToken, onClose, onSessionExpired }: {
  detail: Target; candidate: Release | null; csrfToken: string; onClose: () => void; onSessionExpired: () => void;
}) {
  const [includeWorld, setIncludeWorld] = useState(false);
  const [job, setJob] = useState<BrokerJob | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const polling = useJobPolling({
    job, csrfToken, onSessionExpired, onComplete: () => {},
    onJob(next) { setJob(next); setCheckedAt(Date.now()); },
  });
  const blocked = previewBlock(detail, candidate);
  const summary = job?.status === 'complete' ? previewSummary(job.result, detail, candidate, includeWorld) : null;

  async function start() {
    if (busy || job || blocked) return;
    setBusy(true);
    setError(null);
    try {
      setJob(await startPreview(detail, candidate, csrfToken, includeWorld));
      setCheckedAt(Date.now());
    } catch (cause) {
      if (cause instanceof ApiError && (cause.status === 401 || cause.code === 'csrf_rejected')) onSessionExpired();
      else setError(cause instanceof Error ? cause.message : 'Check Activity before retrying the trial.');
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title={candidate ? 'Test modpack update' : 'Test a temporary clone'} onClose={onClose}>
    <strong>{detail.name}{candidate && <> · {detail.modpack?.versionNumber} → {candidate.versionNumber}</>}</strong>
    {job === null ? <>
      {candidate ? <>
        <p>Helix downloads the release, checks for conflicts and tests a private copy of the mods and configuration in a fresh offline world.</p>
        <p>This cannot check migration of an existing world. Your server stays unchanged.</p>
      </> : <>
        <p>Helix copies installed runtime files and add-ons into an offline test container. It checks startup twice, then removes the temporary clone.</p>
        {canCopyWorld(detail) ? <label>
          <input type="checkbox" checked={includeWorld} disabled={busy} onChange={event => setIncludeWorld(event.currentTarget.checked)} />
          Include a private copy of the default world and its player saves
        </label> : <p>Plugin servers use a fresh world because their dimensions can be split across folders.</p>}
        <p>Runtime files and any copied world must fit within 1 GiB. Mods have a separate 12 GiB limit. The original files stay in place.</p>
      </>}
      <p>Uses temporary disk, memory and the existing EULA file. Custom JVM flags and original connection settings are excluded. Add-ons that require internet access may fail.</p>
      <InlineError message={error} />
      {blocked && <p role="status">{blocked}</p>}
      <button type="button" class="button button--primary" disabled={busy || !!blocked} onClick={() => void start()}>
        {busy ? 'Starting test…' : 'Start isolated test'}
      </button>
    </> : job.status === 'complete' ? <>
      {summary ? <><p role="status">Both startup checks passed on {includeWorld ? 'a private copy of the world' : 'a fresh world'}.{candidate && ' The update is still uninstalled.'}</p><p>{summary}</p></>
        : <p role="alert">The trial result could not be verified for this server. Refresh and check Activity.</p>}
      {candidate && <p>If you proceed, Back up and update checks the latest release again.</p>}
    </> : job.status === 'failed' ? <p role="alert">{job.error || 'Test failed. Check Activity for details.'}</p> : <>
      <JobMeter job={job} label={includeWorld ? 'Testing a private world copy' : 'Testing a fresh world'} checkedAt={checkedAt} paused={polling.paused} retrying={!!polling.error} />
      <InlineError message={polling.error} />
      {polling.paused && <button type="button" class="button" onClick={polling.resume}>Resume checks</button>}
      <p>You can close this dialog. Follow the test in Activity.</p>
    </>}
  </Dialog>;
}

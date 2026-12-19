import { useEffect, useState } from 'preact/hooks';
import { ApiError, expectNumber, expectRecord, expectString } from './api';
import { droppedClientPack, localImportAllowed, selectedClientFiles, smartDropCandidate, type ClientPack } from './client-pack';
import { ClientReview, ZipRelease, ImportProgress, ReviewList, importJob, useClientReview } from './client-review';
import type { BrokerJob, NativeServerDetail } from './control-api';
import { InlineError } from './dashboard-ui';
import { FileManager, type FileManagerProps } from './file-manager';
import { formatBytes } from './format';
import { useJobPolling } from './job-polling';
import { Dialog } from './modal';
import { serverTool } from './server-tool-route';

const WorldExplorer = serverTool('world explorer', () => import('./world-explorer').then(module => module.WorldExplorer));

interface ServerFilesProps {
  detail: NativeServerDetail;
  canManage: boolean;
  csrfToken: string;
  onSessionExpired: () => void;
  onRefresh: () => Promise<void>;
  onUpdate: () => void;
}
interface Drop {
  controller: AbortController;
  result: Promise<ClientPack>;
  refresh: () => void;
  ordinary: (() => void) | null;
  relative: string;
}

export function ServerFiles(props: ServerFilesProps) {
  const { detail, csrfToken, onSessionExpired } = props;
  const [explore, setExplore] = useState(false);
  const [drop, setDrop] = useState<Drop | null>(null);
  useEffect(() => () => drop?.controller.abort(), [drop]);
  const interceptUpload: NonNullable<FileManagerProps['interceptUpload']> = (path, files, upload, refresh, data) => {
    if (drop) return true;
    const relative = path.slice(detail.dataPath.length).replace(/^\/+/u, '');
    if (!smartDropCandidate(files, relative, data)) return false;
    const controller = new AbortController();
    // Directory handles must be read before returning from the browser drop event.
    const result = data ? droppedClientPack(data, controller.signal, relative) : selectedClientFiles(files, relative);
    void result.catch(() => undefined); // The dialog subscribes on mount, after the first microtask.
    const folder = data && Array.from(data.items).some(item => item.webkitGetAsEntry?.()?.isDirectory);
    const ordinary = !folder && !/^(mods|config|defaultconfigs)(\/|$)/iu.test(relative)
      && (relative !== '' || files.every(file => !/\.jar$/iu.test(file.name))) ? upload : null;
    setDrop({ controller, result, ordinary, relative, refresh });
    return true;
  };
  return <>
    {detail.kind === 'minecraft' && props.canManage && <div class="surface world-browser">
      <button type="button" class="button button--quiet" aria-expanded={explore}
        onClick={() => setExplore(value => !value)}>{explore ? 'Close world explorer' : 'Explore world files'}</button>
      {explore && <WorldExplorer key={detail.id} id={detail.id} csrfToken={csrfToken} onSessionExpired={onSessionExpired} />}
    </div>}
    <FileManager csrfToken={csrfToken} onSessionExpired={onSessionExpired}
      initialPath={detail.dataPath} root={{ path: detail.dataPath, label: detail.name }}
      {...(detail.kind === 'minecraft' ? { interceptUpload } : {})} />
    {drop && <ImportDialog {...props} drop={drop} close={() => setDrop(null)} />}
  </>;
}

export function importBlock(detail: Pick<NativeServerDetail, 'software' | 'status' | 'busyWith' | 'pendingChanges'>, canManage: boolean) {
  if (!/^(neoforge|fabric|quilt|forge)$/iu.test(detail.software)) {
    return 'Smart import requires Fabric, Quilt, Forge or NeoForge. Create a modded Minecraft server to use this pack.';
  }
  if (!canManage) return 'Managing servers is required to install mods.';
  if (detail.status !== 'stopped') return 'Stop this server before reviewing or applying a drop.';
  if (detail.busyWith) return 'Wait for the current operation to finish before importing.';
  if (detail.pendingChanges) return 'Resolve pending file changes before importing.';
  return null;
}

function Applied({ value }: { value: unknown }) {
  try {
    const result = expectRecord(value, 'Import result');
    const installed = expectNumber(result, 'installed', 'Import result');
    const disabled = expectNumber(result, 'disabled', 'Import result');
    const backup = expectString(result, 'backup_id', 'Import result');
    return <div role="status">
      <strong>Import complete · {installed} installed · {disabled} disabled</strong>
      <p>Recovery backup · {backup}</p>
    </div>;
  } catch {
    return <span role="status">Import complete. Check Activity and Backups for details.</span>;
  }
}

function ImportDialog({ detail, csrfToken, canManage, onRefresh, onUpdate, onSessionExpired, drop, close }:
  ServerFilesProps & { drop: Drop; close: () => void }) {
  const [pack, setPack] = useState<ClientPack | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [job, setJob] = useState<BrokerJob | null>(null);
  const review = useClientReview(pack, csrfToken, onSessionExpired, detail.id);
  const polling = useJobPolling({
    job, csrfToken, onSessionExpired, onJob: setJob,
    onComplete: () => { drop.refresh(); return onRefresh(); },
  });
  useEffect(() => {
    const { signal } = drop.controller;
    void drop.result.then(value => {
      if (!signal.aborted) setPack(value);
    }).catch((cause: unknown) => {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not read the selection.');
    });
  }, [drop]);

  const inspecting = review.job?.status === 'queued' || review.job?.status === 'running';
  const blocked = importBlock(inspecting ? { ...detail, busyWith: null } : detail, canManage);
  const tracked = detail.modpack;
  const matching = tracked?.provider === 'curseforge'
    && tracked.projectId === (pack?.release ?? review.selection?.report.release)?.project;
  function update() { close(); onUpdate(); }
  const local = pack && localImportAllowed(pack);
  const approved = local && review.approved && !blocked;

  async function apply() {
    const selection = review.selection;
    if (applying || job || !approved || !selection || selection.instanceId !== detail.id) return;
    setApplying(true);
    setError(null);
    try {
      setJob(await importJob('apply', {
        instance_id: detail.id, source_path: selection.source, review_id: selection.report.id,
      }, csrfToken));
    } catch (cause) {
      if (cause instanceof ApiError && (cause.status === 401 || cause.code === 'csrf_rejected')) onSessionExpired();
      else setError(cause instanceof Error ? cause.message : 'Check Activity before retrying the import.');
    } finally {
      setApplying(false);
    }
  }
  const active = job?.status === 'queued' || job?.status === 'running';
  const locked = applying || review.progress !== null || inspecting;
  return <Dialog title={'Smart import · ' + detail.name} onClose={() => { if (!applying) close(); }}>
    <div class="import-review">
      {job ? <>
        <ImportProgress job={job} polling={polling} />
        {active && <small>You can close this dialog and follow progress in Activity.</small>}
        {job.status === 'complete' && <Applied value={job.result} />}
      </> : <>
        {!pack && !error && <span role="status">Reading selected files…</span>}
        {pack && <>
          <strong>{pack.name} · {formatBytes(pack.bytes)}</strong>
          <small>Destination · {detail.software} · Minecraft {detail.minecraftVersion}</small>
          {blocked && <span role="alert">{blocked}</span>}
          {pack.release && <div>
            <strong>CurseForge pack detected</strong>
            <p>{matching
              ? 'Use the tracked update to get the latest compatible publisher release and its server files.'
              : 'For the publisher’s server files and tracked updates, create a separate server from this release in the catalog.'}</p>
            {matching && canManage && <button type="button" class="button button--primary" onClick={update}>Review tracked update</button>}
            {!blocked && <label class="check-row">
              <input type="checkbox" class="toggle-input" checked={local === true} disabled={locked}
                onChange={event => setPack({ ...pack, localOverride: event.currentTarget.checked })} />
              <span>Review local files instead</span>
            </label>}
          </div>}
          {local && !blocked && <>
            <small>{pack.zip ? 'The entire ZIP uploads to this host.' : 'Only selected mods and configuration files upload.'} Check for private settings first. Mods run code. Only import trusted files.</small>
            {!pack.zip && !review.selection && <ReviewList title="Selected files" files={pack.files.map(item => item.path)} />}
            {review.selection?.report.release && <ZipRelease review={review} csrfToken={csrfToken} locked={applying}
              onSessionExpired={onSessionExpired} onUpdate={matching ? update : undefined} />}
            <ClientReview pack={pack} review={review} locked={applying} />
            {approved && <small>Helix will test in isolation and verify a recovery backup before applying this change. The server stays stopped.</small>}
          </>}
        </>}
        <InlineError message={error} />
      </>}
    </div>
    <div class="dialog-actions">
      <button class="button button--quiet" type="button" disabled={applying} onClick={close}>{job ? 'Close' : 'Cancel'}</button>
      {!job && drop.ordinary && !review.selection && !locked && <button type="button" class="button button--quiet"
        onClick={() => { close(); drop.ordinary?.(); }}>Upload unchanged to {drop.relative || 'server root'}</button>}
      {!job && approved && <button type="button" class="button button--primary" disabled={locked} onClick={() => void apply()}>
        {applying ? 'Starting…' : 'Test, back up and apply'}
      </button>}
    </div>
  </Dialog>;
}

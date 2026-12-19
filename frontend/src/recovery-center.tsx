import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ApiError } from './api';
import { getJob, verifyServerBackup, type ManagedServer } from './control-api';
import type { DashboardData } from './dashboard-model';
import { PageHead } from './dashboard-ui';
import { formatBytes, formatTimestamp } from './format';
import { HomeHistory } from './home-history';
import { buildTimeline, loadCatalogs, type Catalogs } from './recovery-model';
import { serverBackupsHash } from './server-hash';
import { Icon } from './icons';
import './recovery.css';

type Props = Parameters<typeof HomeHistory>[0] & { servers: DashboardData['servers']; capabilities: string[]; serversEnabled: boolean };
type Check = { serverId: string; created: number; jobId?: string; state: 'waiting' | 'success' | 'error'; text: string };

export function RecoveryCenter({ servers, capabilities, serversEnabled, ...history }: Props) {
  const games = serversEnabled && capabilities.includes('games.view');
  const home = capabilities.includes('dashboard.customize');
  return <div class="page recovery">
    <PageHead title="Recovery" detail="Review saved versions and check server files before restoring." />
    {home && <HomeHistory {...history} />}
    {games && (servers.data === null
      ? <p role="status">{servers.error ? 'Server inventory unavailable.' : 'Loading server inventory…'}</p>
      : <ArchiveTimeline servers={servers.data} stale={servers.phase === 'stale'} csrfToken={history.csrfToken}
          onSessionExpired={history.onSessionExpired} verify={capabilities.includes('games.backups.manage')} />)}
    {!games && !home && <p role="status">This account has no available recovery tools.</p>}
    <details class="recovery-help"><summary>What does a backup protect?</summary>
      <p>Home history lives in the dashboard database. Keep a separate copy of that database on another drive. Unsynced edits may exist only in the browser where you made them.</p>
      <p>Each server backup needs its matching definition. An archive check reads the files without starting the game. Test a separate restore before relying on a backup for disaster recovery.</p>
      <a href="https://github.com/Riqqqque/Helix/wiki/Recovery" target="_blank" rel="noreferrer">Read the recovery guide</a>
    </details>
  </div>;
}

function ArchiveTimeline({ servers, stale, csrfToken, onSessionExpired, verify }: {
  servers: ManagedServer[]; stale: boolean; csrfToken: string; onSessionExpired: () => void; verify: boolean;
}) {
  const names = new Map(servers.filter(s => s.manager === 'helix').map(s => [s.id, s.name]));
  const key = JSON.stringify([...names.keys()].sort());
  const [catalogs, setCatalogs] = useState<Catalogs>(new Map());
  const [revision, setRevision] = useState(0);
  const [filter, setFilter] = useState('');
  const [limit, setLimit] = useState(20);
  const [check, setCheck] = useState<Check | null>(null);
  const locked = useRef(false);
  const selected = names.has(filter) ? filter : '';
  useEffect(() => {
    const controller = new AbortController();
    setCatalogs(new Map());
    void loadCatalogs(JSON.parse(key) as string[], csrfToken, controller.signal,
      (id, catalog) => setCatalogs(prev => new Map(prev).set(id, catalog)), onSessionExpired);
    return () => controller.abort();
  }, [key, revision, csrfToken, onSessionExpired]);
  const { points, covered, unavailable, trash, bytes, incomplete } = useMemo(
    () => buildTimeline(catalogs, selected), [catalogs, selected]);
  const loading = catalogs.size !== names.size;

  const start = async (serverId: string, backupId: string, created: number) => {
    if (locked.current || !verify) return;
    locked.current = true;
    setCheck({ serverId, created, state: 'waiting', text: 'Requesting archive check…' });
    try {
      const { jobId } = await verifyServerBackup(serverId, backupId, csrfToken);
      if (!jobId) throw new Error();
      setCheck({ serverId, created, jobId, state: 'waiting', text: 'Queued for verification' });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onSessionExpired();
      locked.current = false;
      setCheck({ serverId, created, state: 'error', text: 'Could not confirm dispatch. Check Notifications before retrying.' });
    }
  };
  const tracked = check?.state === 'waiting' ? check.jobId : undefined;
  useEffect(() => {
    if (!tracked) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const update = (state: Check['state'], text: string) => {
      if (controller.signal.aborted) return;
      if (state !== 'waiting') locked.current = false;
      setCheck(prev => prev?.jobId === tracked ? { ...prev, state, text } : prev);
    };
    const poll = async () => {
      try {
        const job = await getJob(tracked, csrfToken, controller.signal);
        if (controller.signal.aborted) return;
        if (job.id !== tracked || job.kind !== 'backup_verify') throw new Error();
        if (job.status === 'failed') return update('error', job.error || 'Check failed.');
        if (job.status === 'complete') {
          update('success', 'Archive and definition checked · ' + formatTimestamp(job.updatedAtUnixMs));
          setRevision(old => old + 1);
          return;
        }
        update('waiting', job.stage);
        timer = setTimeout(() => void poll(), 2500);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) onSessionExpired();
        update('error', 'Status unavailable. Check Notifications before retrying.');
      }
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [csrfToken, onSessionExpired, tracked]);

  return <section class="recovery-catalog" aria-label="Server backup timeline">
    <header><div><h2>Server backups</h2><p>Local archives on this host. Off-drive copies are tracked separately.</p></div>
      <button class="button button--quiet" type="button" disabled={loading} onClick={() => setRevision(r => r + 1)}>
        <Icon name="refresh" size={15} />Refresh backups</button>
    </header>
    {stale && <p role="alert">Inventory is stale. Some servers may be missing.</p>}
    {!names.size ? <p>No Helix-managed servers.</p> : <>
      <div class="recovery-stats" role="status">
        <div><strong>{loading ? '…' : covered + ' / ' + names.size}</strong>Servers with a backup and definition</div>
        <div><strong>{points.length}</strong>Listed archives · {formatBytes(bytes)}</div>
        <div><strong>{trash}</strong>Recoverable from trash</div>
      </div>
      {unavailable > 0 && <p role="alert">{unavailable} backup catalogs unavailable. Counts exclude them.</p>}
      <div class="recovery-filters" aria-label="Filter by server">
        <button type="button" aria-pressed={!selected} onClick={() => { setFilter(''); setLimit(20); }}>All servers</button>
        {[...names].map(([id, name]) => {
          const cat = catalogs.get(id);
          const label = cat === undefined ? 'Loading' : !cat ? 'Unavailable' : cat.backups.some(b => b.definitionPresent)
            ? String(cat.backups.length) : cat.backups.length ? 'Archive only' : 'No backups';
          return <button type="button" key={id} aria-pressed={selected === id}
            onClick={() => { setFilter(id); setLimit(20); }}>{name} <small>{label}</small></button>;
        })}
      </div>
      {selected && <a href={serverBackupsHash(selected)}>Manage backups and trash for {names.get(selected)}</a>}
      {incomplete && <p role="status">Catalog limit reached. Only part of the archive history is shown.</p>}
      {loading && <p role="status">Read {catalogs.size} of {names.size} catalogs…</p>}
      {check && <p class={'recovery-check is-' + check.state} role="status">{names.get(check.serverId)} · {formatTimestamp(check.created)} · {check.text}</p>}
      {!loading && !points.length && <p>{selected && catalogs.get(selected) === null ? 'Backup information unavailable.' : 'No active archives in this view.'}</p>}
      {points.slice(0, limit).map(({serverId, backup}) =>
        <article key={serverId + '/' + backup.id}>
          <div><strong>{names.get(serverId)}</strong><p>{formatTimestamp(backup.createdAtUnixMs)}</p></div>
          <div>{formatBytes(backup.sizeBytes)} · {backup.compression === 'zstd' ? 'Zstandard' : 'gzip'}
            <p>{backup.checkedAtUnixMs ? 'Checked ' + formatTimestamp(backup.checkedAtUnixMs) : backup.definitionPresent ? 'No recorded check' : 'Archive only · missing definition'}</p></div>
          <div class="recovery-actions">
            {verify && backup.definitionPresent && <button class="button button--quiet" type="button" disabled={check?.state === 'waiting'}
              onClick={() => void start(serverId, backup.id, backup.createdAtUnixMs)}>Check archive</button>}
            <a href={serverBackupsHash(serverId)}>Open backups</a>
          </div>
        </article>)}
      {limit < points.length && <button type="button" class="button" onClick={() => setLimit(n => n + 20)}>Show older backups</button>}
    </>}
  </section>;
}

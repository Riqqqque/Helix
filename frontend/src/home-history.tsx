import { useEffect, useState } from 'preact/hooks';
import { ApiError } from './api';
import { formatTimestamp } from './format';
import { parseNoteWidgetConfiguration, type HomeTemplate, type HomeWidget } from './home-layout';
import { Icon } from './icons';
import { Dialog } from './modal';
import { HomeTransfer } from './home-history-transfer';
import type { useDashboardPreferences } from './use-dashboard-preferences';
import {
  listHomeVersions, planHomeRestore, readHomeVersion, sameHomeValue, type HomeVersion,
} from './home-history-model';
import './home-history.css';

interface HistoryProps {
  csrfToken: string;
  onSessionExpired: () => void;
  preferences: Pick<ReturnType<typeof useDashboardPreferences>, 'homeTemplates' | 'revision' | 'syncStatus' | 'restoreHomes'>;
}

function WidgetPreview({ widget }: { widget: HomeWidget }) {
  if (widget.kind === 'note') {
    const { pages } = parseNoteWidgetConfiguration(widget.content);
    return <div class="home-history__preview">
      {pages.map((page) => <div key={page.id}><strong>{page.title}</strong><p>{page.content || 'Empty page'}</p></div>)}
    </div>;
  }
  if (widget.kind === 'shortcut') {
    // Never contact a saved shortcut or its icon just to preview a version.
    return <div class="home-history__preview"><p>{widget.url}</p>{widget.content && <p>{widget.content}</p>}</div>;
  }
  return <div class="home-history__preview">{widget.kind} · {widget.size} · {widget.height}</div>;
}

function HomePreview({ saved, current, disabled, review }: {
  saved: HomeTemplate;
  current: HomeTemplate | undefined;
  disabled: boolean;
  review: (widget?: HomeWidget) => void;
}) {
  const unchanged = sameHomeValue(saved, current);
  return <>
    <div class="home-history__row">
      <div>
        <strong>{saved.name}</strong>
        <p>{saved.widgets.length} widgets · {unchanged ? 'Already current' : current ? 'Changed since this save' : 'Deleted Home'}</p>
      </div>
      {!unchanged && <button type="button" class="button button--primary" disabled={disabled} onClick={() => review()}>Restore Home</button>}
    </div>
    {saved.widgets.map((widget) => {
      const live = current?.widgets.find((item) => item.id === widget.id);
      const same = sameHomeValue(widget, live);
      return <div key={widget.id} class="home-history__row">
        <details>
          <summary>{widget.title} <span>{widget.kind} · {same ? 'Unchanged' : live ? 'Changed' : 'Removed'}</span></summary>
          <WidgetPreview widget={widget} />
        </details>
        {!same && <button type="button" class="button" aria-label={`Restore ${widget.title}`}
          disabled={disabled} onClick={() => review(widget)}>Restore</button>}
      </div>;
    })}
  </>;
}

interface Review {
  base: number;
  home: HomeTemplate;
  widget: HomeWidget | undefined;
}

function RestoreDialog({ review, preferences, busy, close, save }: {
  review: Review;
  preferences: HistoryProps['preferences'];
  busy: boolean;
  close: () => void;
  save: (homes: HomeTemplate[]) => void;
}) {
  const { base, home, widget } = review;
  const current = preferences.homeTemplates.find((entry) => entry.id === home.id);
  const previous = current?.widgets.find((item) => item.id === widget?.id);
  const plan = planHomeRestore(preferences.homeTemplates, home, widget);
  const stale = base !== preferences.revision || preferences.syncStatus !== 'synced';
  const target = current?.name ?? home.name;
  return <Dialog title={widget ? 'Restore this widget?' : 'Restore this Home?'} onClose={close}>
    <div class="home-history__confirm">
      {widget ? <>
        <strong>{widget.title}</strong>
        <WidgetPreview widget={widget} />
        <p>{previous ? `Replace “${previous.title}” on “${target}” in its current position.`
          : current ? `Add this widget to “${target}”.` : `Recreate “${target}” with this widget only.`}</p>
      </> : <p>{current
        ? `Replace “${target}” and all its widgets with “${home.name}” from this save. Widgets added since then will be removed.`
        : `Recreate “${home.name}” with all ${home.widgets.length} saved widgets.`}</p>}
      <p>The current layout will stay in history. Other Homes and settings stay as they are.</p>
      {!busy && (stale || plan.problem) && <p role="alert">{stale ? 'Your Home changed. Close this preview and review again after sync.' : plan.problem}</p>}
      <footer>
        <button type="button" class="button button--quiet" disabled={busy} onClick={close}>Cancel</button>
        <button type="button" class="button button--primary" disabled={!plan.homes || stale || busy}
          onClick={() => plan.homes && save(plan.homes)}>{busy ? 'Restoring…' : 'Confirm restore'}</button>
      </footer>
    </div>
  </Dialog>;
}

// Reset all transient previews on an account or session change.
export function HomeHistory(props: HistoryProps) {
  return <HistoryPanel key={props.csrfToken} {...props} />;
}

function HistoryPanel({ preferences, csrfToken, onSessionExpired }: HistoryProps) {
  const [attempt, setAttempt] = useState(0);
  const [versions, setVersions] = useState<HomeVersion[] | null>(null);
  const [version, setVersion] = useState<HomeVersion | 'file' | null>(null);
  const [transfer, setTransfer] = useState<'export' | 'import' | null>(null);
  const [preview, setPreview] = useState<{ version: HomeVersion | 'file'; homes: HomeTemplate[] } | null>(null);
  const homes = preview?.version === version ? preview.homes : null;
  const [homeId, setHomeId] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (version === 'file') return;
    const controller = new AbortController();
    const { signal } = controller;
    const read = async () => {
      try {
        if (version) {
          const result = await readHomeVersion(version, csrfToken, signal);
          if (!signal.aborted) setPreview({ version, homes: result });
        } else {
          const result = await listHomeVersions(csrfToken, signal);
          if (!signal.aborted) setVersions(result);
        }
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) onSessionExpired();
        else if (error instanceof ApiError && error.status === 404) setProblem('This version is unavailable. Refresh history to see the latest saves.');
        else setProblem('Could not load Home history. Check your connection and refresh.');
      }
    };
    void read();
    return () => controller.abort();
  }, [attempt, version, csrfToken, onSessionExpired]);

  const select = (item: HomeVersion | 'file' | null) => {
    setVersion(item);
    setPreview(null);
    setHomeId('');
    setProblem('');
    setMessage('');
    setReview(null);
  };
  const refresh = () => {
    select(null);
    setVersions(null);
    setAttempt((n) => n + 1);
  };
  const restore = async (next: HomeTemplate[]) => {
    if (!review || busy) return;
    setBusy(true);
    setProblem('');
    try {
      await preferences.restoreHomes(review.base, next);
      refresh();
      setMessage('Restored and saved.');
    } catch (error) {
      const status = error instanceof ApiError ? error.status : null;
      setProblem(error instanceof ApiError && error.code === 'restore_conflict'
        ? 'The restore was saved. Your newer edits are still on this device. Save an encrypted copy before resolving the conflict.'
        : status === 409 ? 'Your Home changed elsewhere. Wait for sync, then review again.'
        : status === 422 || status === 400 ? 'This restore exceeds Home limits. Try a smaller selection.'
        : 'Could not confirm the restore. Check your synced Home before trying again.');
    } finally {
      setBusy(false);
      setReview(null);
    }
  };
  const saved = homes?.find((home) => home.id === homeId) ?? homes?.[0];
  const current = preferences.homeTemplates.find((entry) => entry.id === saved?.id);
  const ready = preferences.syncStatus === 'synced' && preferences.revision !== null;

  return <><section class="settings-card home-history" aria-label="Home history">
    <div class="settings-card__head">
      <div><Icon name="clock" /><span><h2>Home history</h2>
        <p>Recover a note, shortcut or layout from up to 64 previous saves.</p>
      </span></div>
      <button type="button" class="icon-button" disabled={busy} onClick={refresh} aria-label="Refresh Home history"><Icon name="refresh" /></button>
    </div>
    <div class="home-history__body">
      {problem && <p role="alert">{problem}</p>}
      {message && <p role="status">{message}</p>}
      {!problem && version !== 'file' && (versions === null || (version && !homes)) && <p role="status">Loading {version ? 'preview' : 'history'}…</p>}
      {version !== 'file' && versions?.length === 0 && <p>There are no previous saves yet. After you change a saved Home, its previous version will appear here.</p>}
      {version === 'file' && <div class="home-history__file"><strong>Encrypted file preview</strong>
        <button class="button button--quiet" type="button" disabled={busy} onClick={refresh}>Close file</button>
      </div>}
      {(version === 'file' || (versions && versions.length > 0)) && <div class="home-history__pickers">
        {version !== 'file' && versions && <label>Saved version
          <select disabled={busy} value={version?.revision ?? ''} onChange={(event) => {
            const next = versions.find((item) => item.revision === Number(event.currentTarget.value));
            select(next ?? null);
          }}>
            <option value="">Choose a save…</option>
            {versions.map((item) => <option key={item.revision} value={item.revision}>
              {formatTimestamp(item.updatedAtUnixMs)} · #{item.revision}
            </option>)}
          </select>
        </label>}
        {homes && homes.length > 1 && <label>Home
          <select disabled={busy} value={saved?.id} onChange={(event) => setHomeId(event.currentTarget.value)}>
            {homes.map((home) => <option key={home.id} value={home.id}>{home.name}</option>)}
          </select>
        </label>}
      </div>}
      {saved && version && <>
        {!ready && !busy && <p role="status">Restore is paused until your current Home finishes syncing.</p>}
        <HomePreview key={`${version === 'file' ? version : version.revision}-${saved.id}`} saved={saved} current={current} disabled={busy || !ready}
          review={(widget) => {
            if (ready && preferences.revision !== null) setReview({ base: preferences.revision, home: saved, widget });
          }} />
      </>}
      <div class="home-history__file">
        {globalThis.crypto?.subtle ? <>
          <button type="button" class="button" disabled={busy || preferences.syncStatus === 'loading'}
            onClick={() => setTransfer('export')}>Save encrypted copy</button>
          <button type="button" class="button button--quiet" disabled={busy}
            onClick={() => setTransfer('import')}>Open encrypted file</button>
        </> : <p>Use a trusted HTTPS connection to open or save encrypted Home files.</p>}
      </div>
    </div>
  </section>
    {transfer && <HomeTransfer exporting={transfer === 'export'} homes={preferences.homeTemplates}
      close={() => setTransfer(null)} finish={(file) => {
        setTransfer(null);
        if (!file) {
          setMessage('Download requested. Check the file before closing this tab.');
          return;
        }
        select('file');
        setPreview({ version: 'file', homes: file });
      }} />}
    {review && <RestoreDialog review={review} preferences={preferences} busy={busy}
      close={() => { if (!busy) setReview(null); }} save={(next) => void restore(next)} />}
  </>;
}

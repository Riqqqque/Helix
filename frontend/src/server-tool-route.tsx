import type { ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';

// Only the module is shared. Server identity, requests and edits stay in the mounted tool.
export function serverTool<Props extends object>(name: string, fetchPanel: () => Promise<ComponentType<Props>>) {
  let loaded: ComponentType<Props> | null = null;
  let pending: Promise<ComponentType<Props>> | null = null;
  const load = () => pending ??= fetchPanel().then(panel => {
    loaded = panel;
    return panel;
  }).catch((error: unknown) => {
    pending = null;
    throw error;
  });

  function Tool(props: Props) {
    const [Panel, setPanel] = useState(() => loaded);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
      if (Panel || failed) return;
      let active = true;
      void load().then(panel => {
        if (active) setPanel(() => panel);
      }).catch(() => {
        if (active) setFailed(true);
      });
      return () => { active = false; };
    }, [Panel, failed]);
    if (Panel) return <Panel {...props} />;
    if (!failed) return <p role="status">Loading {name}…</p>;
    return <p role="alert">Could not load {name}.{' '}
      <button type="button" class="button button--quiet" onClick={() => setFailed(false)}>Try again</button>
    </p>;
  }

  return Object.assign(Tool, { load, preload: () => { void load().catch(() => undefined); } });
}

export const ServerFiles = serverTool('server files', () => import('./server-files').then(m => m.ServerFiles));
export const PlayerAnalyticsPanel = serverTool('player activity', () => import('./player-analytics').then(m => m.PlayerAnalyticsPanel));
export const ServerTransferCard = serverTool('server transfers', () => import('./server-transfer').then(m => m.ServerTransferCard));

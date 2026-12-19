import { useEffect, useState } from 'preact/hooks';
import { ApiError } from './api';
import type { HostInventory } from './control-api';
import { getDockerInventory, type DockerContainer } from './docker-api';
import type { HomeWidget } from './home-layout';
import { Dialog } from './modal';
import './home-services.css';

const apps = [
  { id: 'plex', title: 'Plex', port: 32400, path: '/web', names: ['plex', 'pms-docker', 'plex media server', 'plex media serv'] },
  { id: 'immich', title: 'Immich', port: 2283, path: '/', names: ['immich', 'immich-server'] },
  { id: 'seerr', title: 'Seerr', port: 5055, path: '/', names: ['seerr'] },
  { id: 'jellyseerr', title: 'Jellyseerr', port: 5055, path: '/', names: ['jellyseerr'] },
  { id: 'overseerr', title: 'Overseerr', port: 5055, path: '/', names: ['overseerr'] },
  { id: 'jellyfin', title: 'Jellyfin', port: 8096, path: '/', names: ['jellyfin'] },
] as const;

type App = typeof apps[number];
export interface LocalService {
  app: App;
  url: string;
  address: string;
  container?: string;
  listening: boolean;
}

function privateAddress(value: string) {
  if (!/^[0-9a-f:.]+$/iu.test(value)) return false;
  try {
    const host = new URL('http://' + (value.includes(':') ? '[' + value + ']' : value)).hostname;
    if (host !== value && host !== '[' + value + ']') return false;
    return /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|\[f[cd][a-f0-9]{2}:)/u.test(host);
  } catch {
    return false;
  }
}

function matches(address: string, binding: string) {
  return binding === address || binding === (address.includes(':') ? '::' : '0.0.0.0');
}

function identifies(app: App, label: string) {
  return app.names.some((name) => name === label.toLowerCase().replaceAll('_', '-'));
}

// Resolve only host interfaces and published TCP endpoints from Helix's own
// inventory. Listening on a familiar port alone cannot identify an application.
export function discoverServices(
  inventory: Pick<HostInventory, 'interfaces' | 'listeners'> | null,
  containers: readonly Pick<DockerContainer, 'name' | 'image' | 'running' | 'ports'>[],
): LocalService[] {
  if (!inventory) return [];
  const addresses = [...new Set(inventory.interfaces
    .filter((entry) => !/^(lo|docker\d+|veth.*|br-[a-f0-9]+)$/u.test(entry.name) && entry.state?.toLowerCase() !== 'down')
    .flatMap((entry) => entry.addresses.map((item) => item.address)).filter(privateAddress))];
  const found = new Map<string, LocalService>();
  const sockets = inventory.listeners.filter((entry) => /^tcp6?$/u.test(entry.protocol));
  function add(app: App, address: string, port: number, container?: string) {
    if (port < 1 || port > 65535) return;
    const host = address.includes(':') ? '[' + address + ']' : address;
    const url = new URL(`http://${host}:${port}${app.path}`).href;
    if (found.has(url)) return;
    const listening = sockets.some((item) => item.port === port && matches(address, item.address));
    found.set(url, { app, url, address, listening, ...(container ? { container } : {}) });
  }
  for (const item of containers) {
    if (!item.running) continue;
    const image = item.image.split('/').at(-1)?.split(/[:@]/u)[0] ?? '';
    const app = apps.find((candidate) => identifies(candidate, image));
    if (!app) continue;
    for (const raw of item.ports.split(',')) {
      const endpoint = /^(\[[\da-f:]+\]|[\da-f:.]+):(\d{1,5})->(\d{1,5})\/tcp$/iu.exec(raw.trim());
      if (!endpoint || Number(endpoint[3]) !== app.port) continue;
      const binding = endpoint[1]!.replace(/^\[|\]$/gu, '');
      for (const address of addresses) {
        if (matches(address, binding)) add(app, address, Number(endpoint[2]), item.name);
      }
    }
  }
  for (const socket of sockets) {
    const app = apps.find((candidate) => candidate.port === socket.port && identifies(candidate, socket.process ?? ''));
    if (!app) continue;
    for (const address of addresses) {
      if (matches(address, socket.address)) add(app, address, socket.port);
    }
  }
  return [...found.values()].sort((a, b) => a.app.title.localeCompare(b.app.title));
}

export function serviceApp(widget: HomeWidget) {
  return widget.kind === 'shortcut' ? apps.find((app) => widget.content === 'local-service:' + app.id) : undefined;
}

// One Docker read for the active Home, independent of the number of tiles.
// Follow visible inventory refreshes rather than running another timer.
export function useServiceContainers(enabled: boolean, collected: number, csrfToken: string, expire: () => void) {
  const [result, setResult] = useState<{ items: DockerContainer[]; problem: string | null } | null>(null);
  const bucket = Math.floor(collected / 60_000);
  useEffect(() => {
    if (!enabled) {
      setResult(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    void getDockerInventory(csrfToken, signal).then((data) => {
      if (!signal.aborted) setResult({
        items: data.availability === 'ready' ? data.containers : [],
        problem: data.availability !== 'ready' ? 'Docker inventory is unavailable.' : data.truncated ? 'Docker returned a partial list.' : null,
      });
    }).catch((error: unknown) => {
      if (signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) expire();
      else setResult({ items: [], problem: 'Docker inventory is unavailable.' });
    });
    return () => controller.abort();
  }, [enabled, bucket, csrfToken, expire]);
  return result;
}

export function ServiceMark({ app }: { app: App }) {
  return <span class="home-shortcut-icon home-service-icon" aria-hidden="true">
    <svg viewBox="0 0 40 40" fill="none">
      {app.id === 'plex' ? <path fill="#eca925" d="M10 3h10l11 17-11 17H10l11-17z" />
        : app.id === 'immich' ? ['#f35572', '#fcac41', '#57bb8a', '#418beb', '#9b6ee3'].map((color, index) =>
          <path key={color} transform={`rotate(${index * 72} 20 20)`} fill={color} d="M19 17C9 14 13 1 19 1c7 0 7 10 0 16" />)
        : app.id === 'jellyfin' ? <path stroke="#9f8bf6" strokeWidth="4" strokeLinejoin="round" d="M20 5 36 33H4zM20 17l4 8h-8z" />
        : <><path stroke="#a18aff" strokeWidth="4" strokeLinecap="round" d="M31 9C15 -5 2 19 20 20s5 25-11 11" /><circle cx="20" cy="20" r="4" fill="#66d3e7" /></>}
    </svg>
  </span>;
}

export function ServicePicker({ services, widgets, note, close, pin, full }: {
  services: LocalService[]; widgets: HomeWidget[]; note: string | null; close: () => void;
  pin: (item: LocalService) => void; full: boolean;
}) {
  const addresses = [...new Set(services.map((item) => item.address))];
  const host = typeof window === 'undefined' ? '' : window.location.hostname.replace(/^\[|\]$/gu, '');
  const [selected, setSelected] = useState(host);
  const address = addresses.includes(selected) ? selected : addresses[0];
  const pinned = new Set(widgets.flatMap((widget) => {
    if (widget.kind !== 'shortcut') return [];
    try { return [new URL(widget.url).origin]; } catch { return []; }
  }));
  return <Dialog title="Local services" onClose={close}>
    <div class="home-services">
      <p>Choose a shortcut from this host’s Docker and TCP inventory. Check the HTTP address before opening it. Helix does not contact these apps.</p>
      {addresses.length > 1 && <label>Host address
        <select value={address} onChange={(event) => setSelected(event.currentTarget.value)}>
          {addresses.map((value) => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>}
      {note && <p role="status">{note}</p>}
      {full && <p role="alert">Free a widget slot before pinning another service.</p>}
      {!services.length && !note && <p>No recognized services with a private address. Add a shortcut manually for reverse proxies or custom ports.</p>}
      {services.filter((item) => item.address === address).map((item) => {
        const already = pinned.has(new URL(item.url).origin);
        return <div class="home-services__row" key={item.url}>
          <ServiceMark app={item.app} />
          <div><strong>{item.app.title}</strong>
            <span>{item.url}</span>
            <span>{item.container ? 'Docker · ' + item.container : 'TCP listener'}{item.listening && item.container ? ' · Listening' : ''}</span>
          </div>
          <button type="button" class="button" disabled={already || full} onClick={() => pin(item)}
            aria-label={(already ? 'Pinned ' : 'Pin ') + item.app.title}>{already ? 'Pinned' : 'Pin'}</button>
        </div>;
      })}
    </div>
  </Dialog>;
}

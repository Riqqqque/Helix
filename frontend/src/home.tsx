import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ComponentType } from 'preact';
import { createPoll, pollWhenVisible } from './polling';
import type { PreferenceSyncStatus } from './use-dashboard-preferences';
import { serverIsLive, serverStatusLabel, serverStatusTone, type HostInventory, type ManagedServer } from './control-api';
import type { LoadPhase } from './dashboard-model';
import { readForgottenImportedServers, readHiddenImportedServers } from './imported-server-visibility';
import { ServerArtwork } from './server-artwork';
import { serverDetailHash } from './server-hash';
import { Dialog } from './modal';
import './prism-home.css';
import { calculatePercent, formatBytes, formatDuration, formatPercent } from './format';
import {
  exportHomeWidgetsClipboard,
  newHomeWidgetId,
  parseHomeWidgetsClipboard,
  pasteHomeWidgets,
  readWidgetClipboard,
  saveWidgetClipboard,
} from './home-clipboard';
import {
  exportHomeTemplate,
  homarrShortcutSize,
  homeShortcutUrls,
  importHomeTemplate,
  importHomarrOntoHome,
  MAX_HOME_TEMPLATES,
  MAX_NOTE_TEXT_CHARACTERS,
  MAX_TOTAL_WIDGETS,
  MAX_WIDGETS_PER_HOME,
  newHomarrShortcuts,
  normalizeShortcutUrl,
  validShortcutFolder,
  parseGlobeWidgetConfiguration,
  parseNoteWidgetConfiguration,
  parseWeatherWidgetConfiguration,
  remainingWidgetSlots,
  serializeGlobeWidgetConfiguration,
  serializeNoteWidgetConfiguration,
  serializeWeatherWidgetConfiguration,
  type HomeTemplate,
  type HomeWidget,
  type HomeWidgetKind,
  type NoteWidgetConfiguration,
} from './home-layout';
import { copyFlashLabel, useCopyFlash } from './copy-button';
import {
  GRID_COLUMNS,
  GRID_MAX_HEIGHT,
  GRID_ROW_PX,
  applyLayout,
  cellToPixels,
  clampRect,
  gridHeight,
  minimumSpan,
  pixelsToCell,
  pixelsToSpan,
  placeItem,
  resolveLayout,
  type GridItem,
  type GridRect,
} from './home-grid';
import { discoverServices, serviceApp, ServiceMark, ServicePicker, useServiceContainers, type LocalService } from './home-services';
import { DockerInventoryPanel } from './docker-panel';
import { getHomarrCatalog, type HomarrWidgetCandidate } from './docker-api';
import { shortcutIconUrl, shortcutLetter } from './shortcut-icons';
import { Sparkline } from './dashboard-ui';
import { Icon, type IconName } from './icons';
import type { SystemOverview } from './types';
import { getWeatherForecast, type WeatherForecast } from './weather-api';
import { StrandFrame } from './strand-frame';
import { listStrands, type StrandSummary } from './strands-api';
import { getGlobeSnapshot, type GlobeSnapshot } from './globe-api';
import { ApiError } from './api';
import { HomeReminders, NewReminder, NotePreview } from './home-notes';
import {
  applyMobileOrder, FolderInput, FolderSetting, inShortcutFolder, listeningLocally, MobileOrder,
  mobileWidgets, shortcutFolders,
} from './home-organize';
import './home-tools.css';

interface HomeLiveData {
  overview: SystemOverview | null;
  inventory: HostInventory | null;
  servers: ManagedServer[];
}

interface HomeReadings extends HomeLiveData {
  services: LocalService[];
  serverNotice: string | null;
  hostNotice: string | null;
  inventoryNotice: string | null;
}

function readingNotice(label: string, phase?: LoadPhase): string | null {
  if (phase === 'loading') return `Loading ${label.toLowerCase()}…`;
  if (phase === 'error') return `${label} unavailable`;
  if (phase === 'stale') return `${label} out of date`;
  return null;
}

export interface HomePageProps extends HomeLiveData {
  serversEnabled?: boolean;
  serversPhase?: LoadPhase;
  overviewPhase?: LoadPhase;
  inventoryPhase?: LoadPhase;
  csrfToken: string;
  displayName: string;
  templates: HomeTemplate[];
  activeHomeId: string;
  syncStatus: PreferenceSyncStatus;
  homeFocus: boolean;
  canManageDocker: boolean;
  onHomeChange: (templates: HomeTemplate[], activeHomeId: string) => void;
  onHomeFocusToggle: () => void;
  onSessionExpired: () => void;
}

const widgetIcons: Record<HomeWidgetKind, IconName> = {
  clock: 'clock',
  host: 'activity',
  servers: 'servers',
  storage: 'storage',
  weather: 'weather',
  note: 'note',
  shortcut: 'external',
  graphs: 'activity',
  docker: 'host',
  strand: 'strands',
  globe: 'globe',
};

function ShortcutMark({ name, url, icon, size = 22 }: { name: string; url: string; icon?: string | null; size?: number }) {
  const resolved = shortcutIconUrl({ name, url, icon: icon ?? null });
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [resolved]);
  if (resolved !== null && !failed) {
    return <img class="home-shortcut-icon" loading="lazy" decoding="async" referrerPolicy="no-referrer" src={resolved} alt="" width={size} height={size} onError={() => setFailed(true)} />;
  }
  return <span class="home-shortcut-badge" aria-hidden="true">{shortcutLetter(name)}</span>;
}

function ShortcutHeaderMark({ widget }: { widget: HomeWidget }) {
  const app = serviceApp(widget);
  if (app && !widget.icon) return <ServiceMark app={app} />;
  return <ShortcutMark name={widget.title} url={widget.url} icon={widget.icon} size={16} />;
}

function makeWidget(kind: HomeWidgetKind): HomeWidget {
  const defaults: Record<HomeWidgetKind, Omit<HomeWidget, 'id' | 'kind'>> = {
    clock: { size: 'compact', height: 'medium', title: 'Right now', content: '', url: '', color: '', icon: '' },
    host: { size: 'wide', height: 'medium', title: 'Host pulse', content: '', url: '', color: '', icon: '' },
    servers: { size: 'wide', height: 'medium', title: 'Servers', content: '', url: '', color: '', icon: '' },
    storage: { size: 'wide', height: 'medium', title: 'Storage', content: '', url: '', color: '', icon: '' },
    weather: { size: 'wide', height: 'medium', title: 'Weather', content: '', url: '', color: '', icon: '' },
    note: { size: 'compact', height: 'medium', title: 'Notes', content: '', url: '', color: '', icon: '' },
    shortcut: { size: 'compact', height: 'short', title: 'Shortcut', content: '', url: '', color: '', icon: '' },
    graphs: { size: 'wide', height: 'medium', title: 'Live graphs', content: '', url: '', color: '', icon: '' },
    docker: { size: 'wide', height: 'tall', title: 'Docker', content: '', url: '', color: '', icon: '' },
    strand: { size: 'wide', height: 'tall', title: 'Strand', content: '', url: '', color: '', icon: '' },
    globe: { size: 'wide', height: 'tall', title: 'Globe', content: serializeGlobeWidgetConfiguration({ version: 1, flow: false }), url: '', color: '', icon: '' },
  };
  return { id: newHomeWidgetId(kind), kind, ...defaults[kind] };
}

function CopyGlyph({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <rect x="8" y="8" width="12" height="12" rx="1.5" />
      <path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8" />
    </svg>
  );
}

function WidgetToolbar({
  widget,
  onSettings,
  onCopy,
  onRemove,
  onGrab,
  copied = false,
  canDrag,
}: {
  widget: HomeWidget;
  onSettings: () => void;
  onCopy: () => void;
  onRemove: () => void;
  onGrab: (event: PointerEvent) => void;
  copied?: boolean;
  canDrag: boolean;
}) {
  return (
    <div class="home-widget__toolbar" role="group" aria-label={`Arrange ${widget.title}`}>
      {canDrag && (
        <button class="home-widget__grip" type="button" onPointerDown={onGrab} title="Drag to move" aria-label={`Move ${widget.title}. Select it and use arrow keys to move, Shift and arrows to resize.`}>
          <Icon name="menu" size={14} />
        </button>
      )}
      <button type="button" class={copied ? 'is-copied' : undefined} onClick={onCopy} aria-label={copied ? 'Copied' : `Copy ${widget.title}`} title={copied ? 'Copied' : 'Copy widget'}>
        {copied ? <Icon name="check" size={14} /> : <CopyGlyph size={14} />}
      </button>
      <button type="button" onClick={onSettings} aria-haspopup="dialog" aria-label={`Open ${widget.title} settings`} title={`${widget.title} settings`}>
        <Icon name="settings" size={14} />
      </button>
      <button class="is-danger" type="button" onClick={onRemove} aria-label={`Remove ${widget.title}`} title="Remove widget">
        <Icon name="trash" size={14} />
      </button>
    </div>
  );
}

function ClockWidget() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => pollWhenVisible(() => setNow(new Date()), 1_000), []);
  return (
    <div class="home-clock">
      <strong>{now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</strong>
      <span>{now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</span>
      <small>{Intl.DateTimeFormat().resolvedOptions().timeZone}</small>
    </div>
  );
}

function weatherCondition(code: number): string {
  if (code === 0) return 'Clear';
  if (code <= 3) return 'Partly cloudy';
  if (code === 45 || code === 48) return 'Fog';
  if (code <= 57) return 'Drizzle';
  if (code <= 67) return 'Rain';
  if (code <= 77) return 'Snow';
  if (code <= 82) return 'Rain showers';
  if (code <= 86) return 'Snow showers';
  return 'Thunderstorms';
}

function WeatherWidget({ widget, editing, onChange, csrfToken }: {
  widget: HomeWidget;
  editing: boolean;
  onChange: (patch: Partial<HomeWidget>) => void;
  csrfToken: string;
}) {
  const configuration = useMemo(() => parseWeatherWidgetConfiguration(widget.content), [widget.content]);
  const [forecast, setForecast] = useState<WeatherForecast | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (configuration.location.length < 2) {
      setForecast(null);
      setError(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void getWeatherForecast(configuration.location, configuration.unit, csrfToken, controller.signal)
      .then((next) => setForecast(next))
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : 'Weather is unavailable.');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [configuration.location, configuration.unit, csrfToken]);

  if (editing || configuration.location.length < 2) {
    return (
      <div class="home-weather-editor">
        <label><span>City or postal code</span><input value={configuration.location} maxLength={120} placeholder="Denver, Colorado" onInput={(event) => onChange({ content: serializeWeatherWidgetConfiguration({ ...configuration, location: event.currentTarget.value }) })} /></label>
        <label><span>Temperature</span><select value={configuration.unit} onChange={(event) => onChange({ content: serializeWeatherWidgetConfiguration({ ...configuration, unit: event.currentTarget.value === 'celsius' ? 'celsius' : 'fahrenheit' }) })}><option value="fahrenheit">Fahrenheit</option><option value="celsius">Celsius</option></select></label>
        <small>Type your city. Helix looks it up through Open-Meteo. Browser location access stays off.</small>
      </div>
    );
  }
  if (error !== null) {
    return <div class="home-weather-state"><Icon name="warning" /><strong>Weather unavailable</strong><span>{error}</span></div>;
  }
  if (forecast === null) {
    return <div class="home-weather-state"><Icon name="refresh" class={loading ? 'is-spinning' : undefined} /><strong>Loading weather</strong><span>{configuration.location}</span></div>;
  }
  const locationDetail = [forecast.location.name, forecast.location.adminArea, forecast.location.country]
    .filter(Boolean)
    .join(', ');
  return (
    <div class="home-weather">
      <div class="home-weather-current">
        <span>{locationDetail}</span>
        <strong>{Math.round(forecast.current.temperature)}{forecast.current.temperatureUnit}</strong>
        <small>{weatherCondition(forecast.current.weatherCode)} · feels like {Math.round(forecast.current.apparentTemperature)}{forecast.current.temperatureUnit}</small>
        <dl><div><dt>Humidity</dt><dd>{Math.round(forecast.current.relativeHumidityPercent)}%</dd></div><div><dt>Wind</dt><dd>{Math.round(forecast.current.windSpeed)} {forecast.current.windSpeedUnit}</dd></div></dl>
      </div>
      <div class="home-weather-days">
        {forecast.daily.slice(0, 5).map((day) => <div key={day.date}><span>{new Date(`${day.date}T12:00:00`).toLocaleDateString([], { weekday: 'short' })}</span><strong>{Math.round(day.temperatureMax)}°</strong><small>{Math.round(day.temperatureMin)}° · {day.precipitationProbabilityMax === null ? '—' : `${Math.round(day.precipitationProbabilityMax)}%`}</small></div>)}
      </div>
      <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo</a>
    </div>
  );
}

function HomeMetric({ label, percent, used, total }: {
  label: string;
  percent: number | null;
  used?: number | bigint | undefined;
  total?: number | bigint | undefined;
}) {
  const value = percent === null ? '—' : used === undefined ? formatPercent(percent) : formatBytes(used);
  const capacity = total === undefined || percent === null ? '' : formatBytes(total);
  const [amount, unit] = value.split(' ');
  const sameUnit = unit !== undefined && capacity.endsWith(` ${unit}`);
  return (
    <div class="prism-home-metric">
      <span>{label}</span>
      <strong>{sameUnit ? amount : value}{capacity && <small> / {capacity}</small>}</strong>
      <div aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(100, percent ?? 0))}%` }} /></div>
    </div>
  );
}

function HomeSummary({ overview, inventory, servers, serverNotice, hostNotice, inventoryNotice }: HomeReadings) {
  const memory = overview?.memory;
  // The root filesystem avoids counting bind mounts of the same disk twice.
  const root = inventory?.mounts.find((mount) => mount.target === '/');
  const fallback = overview?.storage.mounts.find((mount) => mount.mountPoint === '/');
  const used = root?.usedBytes ?? fallback?.usedBytes;
  const total = root?.sizeBytes ?? fallback?.totalBytes;
  const online = servers.filter((server) => serverIsLive(server.status)).length;
  let headline = 'Host overview';
  if (servers.length === 1) headline = online ? '1 server online' : 'No servers online';
  if (servers.length > 1) headline = `${online} of ${servers.length} servers online`;
  const detail = hostNotice ?? (overview === null ? 'Host metrics unavailable' : `Up ${formatDuration(overview.uptimeSeconds)} · ${overview.cpu.logicalCores} logical cores · Helix ${overview.helixVersion}`);
  return (
    <section class="prism-home-summary" aria-label="Home server">
      <div class="prism-home-label"><Icon name="servers" size={14} />Home server</div>
      <h2>{serverNotice ?? headline}</h2>
      <p>{[detail, inventoryNotice].filter(Boolean).join(' · ')}</p>
      <div class="prism-home-metrics">
        <HomeMetric label="CPU" percent={overview?.cpu.usagePercent ?? null} />
        <HomeMetric label="Memory" used={memory?.usedBytes} total={memory?.totalBytes} percent={memory ? calculatePercent(memory.usedBytes, memory.totalBytes) : null} />
        <HomeMetric label="Root disk" used={used} total={total} percent={used !== undefined && total !== undefined ? calculatePercent(used, total) : null} />
      </div>
    </section>
  );
}

function HostWidget({ overview, inventory }: Pick<HomePageProps, 'overview' | 'inventory'>) {
  const memory = overview === null
    ? null
    : calculatePercent(overview.memory.usedBytes, overview.memory.totalBytes);
  return (
    <div class="home-stat-grid">
      <div><span>CPU</span><strong>{overview?.cpu.usagePercent === null || overview === null ? '—' : formatPercent(overview.cpu.usagePercent)}</strong><small>{inventory?.cpuModel ?? `${overview?.cpu.logicalCores ?? '—'} cores`}</small></div>
      <div><span>Memory</span><strong>{memory === null ? '—' : formatPercent(memory)}</strong><small>{overview === null ? 'Waiting for host' : `${formatBytes(overview.memory.availableBytes)} available`}</small></div>
      <div><span>Uptime</span><strong>{overview === null ? '—' : formatDuration(overview.uptimeSeconds)}</strong><small>{overview?.hostname ?? 'Host not reported'}</small></div>
      <div><span>Load</span><strong>{inventory?.loadAverage[0].toFixed(2) ?? '—'}</strong><small>{inventory === null ? '1 minute average' : `${inventory.processCount.toLocaleString()} processes · ${inventory.threadCount.toLocaleString()} threads`}</small></div>
    </div>
  );
}

function GraphsWidget({ overview, inventory }: Pick<HomePageProps, 'overview' | 'inventory'>) {
  const [samples, setSamples] = useState<Array<{ cpu: number | null; memory: number | null; load: number | null }>>([]);
  useEffect(() => {
    const cpu = overview?.cpu.usagePercent ?? null;
    const memory = overview === null ? null : calculatePercent(overview.memory.usedBytes, overview.memory.totalBytes);
    const load = inventory?.loadAverage[0] ?? null;
    if (cpu === null && memory === null && load === null) return;
    setSamples((current) => [...current, { cpu, memory, load }].slice(-60));
  }, [overview, inventory]);
  return (
    <div class="home-graphs">
      <div><span>CPU</span><Sparkline values={samples.map((sample) => sample.cpu)} label="CPU" /></div>
      <div><span>Memory</span><Sparkline values={samples.map((sample) => sample.memory)} label="Memory" /></div>
      <div><span>Load</span><Sparkline values={samples.map((sample) => sample.load)} label="Load" /></div>
    </div>
  );
}

function ServersWidget({ servers, serverNotice }: Pick<HomeReadings, 'servers' | 'serverNotice'>) {
  const ordered = useMemo(
    () => servers.slice().sort((left, right) => Number(serverIsLive(right.status)) - Number(serverIsLive(left.status))).slice(0, 5),
    [servers],
  );
  if (serverNotice && !ordered.length) return <div class="home-widget__empty">{serverNotice}</div>;
  return (
    <div class="home-server-list">
      {ordered.map((server) => (
        <a href={serverDetailHash(server.id)} key={server.id}>
          <ServerArtwork server={server} />
          <div>
            <strong>{server.name}</strong>
            <small>{server.software} {server.version} · {server.manager === 'helix' ? 'Helix' : 'AMP'}</small>
          </div>
          {!serverNotice && serverIsLive(server.status) && server.playerCountVerified &&
            <small class="prism-player-count">{server.playersOnline}/{server.maxPlayers} players</small>}
          <span>
            {!serverNotice && <span class={`status-dot status-dot--${serverStatusTone(server.status)}`} />}
            {serverNotice ?? serverStatusLabel(server.status, server.manager)}
          </span>
        </a>
      ))}
      {ordered.length === 0 && <div class="home-widget__empty">No visible servers. <a href="#servers">Open Servers</a></div>}
    </div>
  );
}

function StorageWidget({ inventory }: Pick<HomePageProps, 'inventory'>) {
  const mounts = useMemo(
    () => (inventory?.mounts ?? []).filter((mount) => mount.sizeBytes >= 1_000_000_000).slice().sort((left, right) => right.sizeBytes - left.sizeBytes).slice(0, 4),
    [inventory],
  );
  return (
    <div class="home-storage-list">
      {mounts.map((mount) => (
        <a href="#storage" key={`${mount.source}-${mount.target}`}>
          <div><strong>{mount.target}</strong><span>{formatBytes(mount.availableBytes)} free</span></div>
          <div class="progress"><span style={{ width: `${Math.min(100, mount.usePercent)}%` }} /></div>
          <small>{formatPercent(mount.usePercent)} used · {formatBytes(mount.sizeBytes)}</small>
        </a>
      ))}
      {mounts.length === 0 && <div class="home-widget__empty">No mounted storage reported.</div>}
    </div>
  );
}

// Clearing a name while typing must not submit a blank Home or page.
function NameInput({ value, onName }: { value: string; onName: (name: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <input value={draft ?? value} maxLength={48} onInput={(event) => {
    const name = event.currentTarget.value;
    setDraft(name);
    if (name.trim()) onName(name.trim());
  }} onBlur={() => setDraft(null)} />;
}

function NoteWidget({ widget, editing, onChange }: {
  widget: HomeWidget;
  editing: boolean;
  onChange: (patch: Partial<HomeWidget>) => void;
}) {
  const configuration = useMemo(() => parseNoteWidgetConfiguration(widget.content), [widget.content]);
  const [error, setError] = useState<string | null>(null);
  const activePage = configuration.pages.find((page) => page.id === configuration.activePageId)
    ?? configuration.pages[0]!;
  const save = (next: NoteWidgetConfiguration): boolean => {
    const content = serializeNoteWidgetConfiguration(next);
    if (content === null) {
      setError('Edit too large. The previous note was kept. Split the text into another widget.');
      return false;
    }
    setError(null);
    onChange({ content });
    return true;
  };
  const updatePage = (patch: Partial<typeof activePage>): boolean => {
    return save({
      ...configuration,
      pages: configuration.pages.map((page) => page.id === activePage.id ? { ...page, ...patch } : page),
    });
  };
  const addPage = (): void => {
    if (configuration.pages.length >= 8) return;
    const id = `page-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const page = { id, title: `Page ${configuration.pages.length + 1}`, content: '' };
    save({ ...configuration, activePageId: id, pages: [...configuration.pages, page] });
  };
  const removePage = (): void => {
    if (configuration.pages.length <= 1) return;
    if (!window.confirm(`Delete the page “${activePage.title}” and its text?`)) return;
    const pages = configuration.pages.filter((page) => page.id !== activePage.id);
    save({ ...configuration, activePageId: pages[0]!.id, pages });
  };
  const canEditContent = editing || configuration.editableOutsideLayout;
  const [reading, setReading] = useState(false);
  const [reminder, setReminder] = useState(false);
  const otherContentCharacters = configuration.pages
    .filter((page) => page.id !== activePage.id)
    .reduce((total, page) => total + Array.from(page.content).length, 0);
  const activePageLimit = Math.max(0, MAX_NOTE_TEXT_CHARACTERS - otherContentCharacters);

  return (
    <div class="home-note-workspace">
      <div class="home-note-pages" role="tablist" aria-label={`${widget.title} pages`}>
        {configuration.pages.map((page) => <button key={page.id} class={page.id === activePage.id ? 'is-active' : ''} type="button" role="tab" aria-selected={page.id === activePage.id} onClick={() => save({ ...configuration, activePageId: page.id })}>{page.title}</button>)}
        {editing && <button type="button" disabled={configuration.pages.length >= 8} onClick={addPage} title="Add note page"><Icon name="plus" size={13} /></button>}
      </div>
      {editing && <div class="home-note-page-settings">
        <label><span>Page name</span><NameInput key={activePage.id} value={activePage.title} onName={(title) => updatePage({ title })} /></label>
        <button class="button button--danger-quiet" type="button" aria-label="Remove page" title="Remove page" disabled={configuration.pages.length <= 1} onClick={removePage}>
          <Icon name="trash" size={13} /><span>Remove page</span>
        </button>
      </div>}
      {error !== null && <small role="alert">{error}</small>}
      {canEditContent && <div class="home-note-actions">
        <button type="button" aria-pressed={reading} onClick={() => setReading(!reading)}>{reading ? 'Write' : 'Preview'}</button>
        <button type="button" aria-pressed={reminder} onClick={() => setReminder(!reminder)}>Reminder</button>
        {!reading && <small title="Headings, bold, italics, code and task lists"># Heading · **bold** · - [ ] Task</small>}
      </div>}
      {canEditContent && reminder && <NewReminder key={activePage.id} close={() => setReminder(false)} add={(line) => {
        const content = activePage.content + (activePage.content ? '\n' : '') + line;
        if (Array.from(content).length > activePageLimit) {
          setError('There is no space for this reminder. Try a shorter note.');
          return false;
        }
        if (!updatePage({ content })) return false;
        setReading(true);
        return true;
      }} />}
      {canEditContent && !reading
        ? <textarea class="home-note-editor" aria-label={activePage.title} value={activePage.content} placeholder="Write a note…" onInput={(event) => {
          const content = event.currentTarget.value;
          if (content.length > activePageLimit && (content.length > activePageLimit * 2 || Array.from(content).length > activePageLimit)) {
            setError('This widget holds 7,000 characters across all pages. The previous note was kept.');
            event.currentTarget.value = activePage.content;
          } else if (!updatePage({ content })) event.currentTarget.value = activePage.content;
        }} />
        : activePage.content.trim()
          ? <NotePreview content={activePage.content} editable={canEditContent} change={(content) => updatePage({ content })} />
          : <p class="home-note is-empty">{canEditContent ? 'Choose Write to add text.' : 'No note yet. Open widget settings to allow quick editing.'}</p>}
    </div>
  );
}

function StrandHomeWidget({ widget, editing, onChange, csrfToken, onSessionExpired }: {
  widget: HomeWidget;
  editing: boolean;
  onChange: (patch: Partial<HomeWidget>) => void;
  csrfToken: string;
  onSessionExpired: () => void;
}) {
  const [options, setOptions] = useState<StrandSummary[]>([]);
  useEffect(() => {
    let mounted = true;
    void listStrands(csrfToken).then((strands) => {
      if (mounted) setOptions(strands.filter((strand) => strand.enabled && strand.hasWidget));
    }).catch(() => {
      if (mounted) setOptions([]);
    });
    return () => { mounted = false; };
  }, [csrfToken]);
  const selected = options.find((strand) => strand.id === widget.url);
  if (editing) {
    return (
      <label class="home-shortcut-editor">
        <span>Installed Strand</span>
        <select value={widget.url} onChange={(event) => {
          const next = options.find((strand) => strand.id === event.currentTarget.value);
          onChange({ url: event.currentTarget.value, title: next?.name ?? widget.title });
        }}>
          <option value="">Choose a Strand with helix:ui.widget</option>
          {options.map((strand) => <option key={strand.id} value={strand.id}>{strand.name}</option>)}
        </select>
      </label>
    );
  }
  if (selected === undefined) {
    return <div class="home-widget__empty">Enable a Strand with the widget capability, then pick it in edit mode.</div>;
  }
  return (
    <StrandFrame
      strandId={selected.id}
      uiEntry={selected.uiEntry}
      csrfToken={csrfToken}
      surface="widget"
      title={selected.name}
      onSessionExpired={onSessionExpired}
    />
  );
}

function LazyGlobeMap(props: { snapshot: GlobeSnapshot; flow: boolean; compact?: boolean }) {
  const [Map, setMap] = useState<ComponentType<{ snapshot: GlobeSnapshot; flow: boolean; compact?: boolean }> | null>(null);
  useEffect(() => {
    let live = true;
    void import('./globe-map').then((module) => {
      if (live) setMap(() => module.GlobeMap);
    });
    return () => { live = false; };
  }, []);
  if (Map === null) return <div class="home-widget__empty">Loading map…</div>;
  return <Map {...props} />;
}

function GlobeHomeWidget({
  widget,
  editing,
  onChange,
  csrfToken,
  onSessionExpired,
}: {
  widget: HomeWidget;
  editing: boolean;
  onChange: (patch: Partial<HomeWidget>) => void;
  csrfToken: string;
  onSessionExpired: () => void;
}) {
  const configuration = parseGlobeWidgetConfiguration(widget.content);
  const [snapshot, setSnapshot] = useState<GlobeSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const globe = createPoll(
      (signal) => getGlobeSnapshot(csrfToken, signal),
      (next) => {
        setSnapshot(next);
        setError(null);
      },
      (reason) => {
        if (reason instanceof ApiError && reason.status === 401) onSessionExpired();
        else setError(reason instanceof Error ? reason.message : 'Globe could not load.');
      },
    );
    if (document.visibilityState !== 'hidden') void globe.tick();
    const unwatch = pollWhenVisible(globe.tick, 8_000);
    return () => {
      unwatch();
      globe.stop();
    };
  }, [csrfToken, onSessionExpired]);
  return (
    <div class="home-globe-widget">
      {error !== null && <div class="home-widget__empty">{error}</div>}
      {snapshot === null && error === null && <div class="home-widget__empty">Reading connections…</div>}
      {snapshot !== null && <LazyGlobeMap snapshot={snapshot} flow={configuration.flow} compact />}
      {editing && (
        <label class="home-widget-toggle">
          <input
            class="toggle-input"
            type="checkbox"
            checked={configuration.flow}
            onChange={(event) => onChange({ content: serializeGlobeWidgetConfiguration({ version: 1, flow: event.currentTarget.checked }) })}
          />
          <span><strong>Data motion</strong><small>Dots travel faster where more sessions share a country. Off keeps solid lines.</small></span>
        </label>
      )}
    </div>
  );
}

function WidgetBody({ widget, editing, onChange, data, csrfToken, canManageDocker, onSessionExpired }: {
  widget: HomeWidget;
  editing: boolean;
  onChange: (patch: Partial<HomeWidget>) => void;
  data: HomeReadings;
  csrfToken: string;
  canManageDocker: boolean;
  onSessionExpired: () => void;
}) {
  if (widget.kind === 'clock') return <ClockWidget />;
  if (widget.kind === 'host' || widget.kind === 'graphs') {
    const Widget = widget.kind === 'host' ? HostWidget : GraphsWidget;
    const notice = [data.hostNotice, data.inventoryNotice].filter(Boolean).join(' · ');
    return <>{notice && <p class="prism-reading-notice">{notice}</p>}<Widget overview={data.overview} inventory={data.inventory} /></>;
  }
  if (widget.kind === 'servers') return <ServersWidget servers={data.servers} serverNotice={data.serverNotice} />;
  if (widget.kind === 'storage') return data.inventoryNotice
    ? <div class="home-widget__empty">{data.inventoryNotice}</div>
    : <StorageWidget inventory={data.inventory} />;
  if (widget.kind === 'docker') return <DockerInventoryPanel csrfToken={csrfToken} canManage={canManageDocker} compact onSessionExpired={onSessionExpired} />;
  if (widget.kind === 'weather') return <WeatherWidget widget={widget} editing={editing} onChange={onChange} csrfToken={csrfToken} />;
  if (widget.kind === 'note') return <NoteWidget widget={widget} editing={editing} onChange={onChange} />;
  if (widget.kind === 'strand') {
    return <StrandHomeWidget widget={widget} editing={editing} onChange={onChange} csrfToken={csrfToken} onSessionExpired={onSessionExpired} />;
  }
  if (widget.kind === 'globe') {
    return <GlobeHomeWidget widget={widget} editing={editing} onChange={onChange} csrfToken={csrfToken} onSessionExpired={onSessionExpired} />;
  }

  if (editing) return <ShortcutEditor widget={widget} onChange={onChange} />;
  const href = normalizeShortcutUrl(widget.url);
  if (href.length === 0) {
    return <div class="home-widget__empty">Turn on edit mode to add this shortcut’s address.</div>;
  }
  const service = new URL(href);
  const hostname = service.hostname;
  const listening = !data.inventoryNotice && listeningLocally(service, data.inventory);
  const app = serviceApp(widget);
  const observed = app && data.services.find((item) => item.url === service.href && item.app === app);
  const status = !app ? null : listening ? 'Listening' : observed?.container ? 'Published' : 'Unknown';
  return (
    <a class="home-shortcut" href={href} target="_blank" rel="noopener noreferrer"
      title={app ? `${hostname} · ${observed?.container ?? app.title} · Host inventory only. App response has not been checked.` : hostname}
      aria-label={`${widget.title} (${hostname})${status ? ' · ' + status : ''}`}>
      {app && !widget.icon ? <ServiceMark app={app} /> : <ShortcutMark name={widget.title} url={href} icon={widget.icon} size={64} />}
      <span class="prism-shortcut-title"><strong>{widget.title}</strong>
        {status && <small class="home-service-status">{status}</small>}
      </span>
      {!app && listening && <i class="home-listener" aria-label="TCP listener detected" title="The host has a matching TCP listener. Application response has not been checked." />}
      <Icon name="external" size={15} />
    </a>
  );
}

type ShortcutDetails = Pick<HomeWidget, 'title' | 'url' | 'icon' | 'folder'> & { content?: string };

function ShortcutEditor({ widget, onChange }: { widget: HomeWidget; onChange: (patch: Partial<HomeWidget>) => void }) {
  return (
    <div class="home-shortcut-editor">
      <label><span>Web address</span><input value={widget.url} maxLength={2_048} placeholder="https://example.com" inputMode="url" onInput={(event) => {
        const url = event.currentTarget.value;
        onChange({ url, icon: shortcutIconUrl({ name: widget.title, url, icon: widget.icon }) ?? '',
          ...(serviceApp(widget) ? { content: '' } : {}) });
      }} /></label>
      {widget.url.trim().length > 0 && !normalizeShortcutUrl(widget.url) && <small role="alert">Use a complete http:// or https:// address.</small>}
    </div>
  );
}

function AddShortcutDialog({ onAdd, onClose }: { onAdd: (shortcut: ShortcutDetails) => void; onClose: () => void }) {
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [folder, setFolder] = useState('');
  const url = normalizeShortcutUrl(address);
  const valid = url.length > 0 && url.length <= 2_048 && (!folder || validShortcutFolder(folder));
  const title = name.trim();
  return (
    <Dialog title="Add shortcut" onClose={onClose}>
      <form class="dialog-form" onSubmit={(event) => {
        event.preventDefault();
        if (valid && title) onAdd({ title, url, ...(folder ? { folder } : {}), icon: shortcutIconUrl({ name: title, url, icon: null }) ?? '' });
      }}>
        <label><span>Name</span><input required maxLength={80} value={name} onInput={(event) => setName(event.currentTarget.value)} /></label>
        <label><span>Web address</span><input required maxLength={2_048} value={address} type="url" placeholder="https://example.com" onInput={(event) => setAddress(event.currentTarget.value)} /></label>
        <FolderInput path={folder} setPath={setFolder} />
        {address.trim() && (!url || url.length > 2_048) && <small role="alert">{url.length > 2_048 ? 'The encoded address exceeds 2,048 characters.' : 'Use a complete http:// or https:// address.'}</small>}
        <div class="dialog-actions">
          <button class="button button--quiet" type="button" onClick={onClose}>Cancel</button>
          <button class="button button--primary" type="submit" disabled={!valid || !title}>Add shortcut</button>
        </div>
      </form>
    </Dialog>
  );
}

export function WidgetSettings({ widget, rect, otherHomes, onChange, onResize, onCopyToHome, onCopy, onRemove, onClose }: {
  widget: HomeWidget;
  rect: GridRect;
  otherHomes: HomeTemplate[];
  onChange: (patch: Partial<HomeWidget>) => void;
  onResize: (span: { w: number; h: number }) => void;
  onCopyToHome: (homeId: string) => void;
  onCopy: () => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const note = widget.kind === 'note' ? parseNoteWidgetConfiguration(widget.content) : null;
  const [noteError, setNoteError] = useState(false);
  const min = minimumSpan(widget.kind);
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
  return (
    <Dialog wide title={`${widget.title || widget.kind} settings`} onClose={onClose}>
      <div class="home-widget-settings__grid">
        <label class="home-widget-settings__title"><span>Title</span><input value={widget.title} maxLength={80} onInput={(event) => onChange({ title: event.currentTarget.value })} onBlur={(event) => { if (event.currentTarget.value.trim().length === 0) onChange({ title: widget.kind }); }} /></label>
        <label>
          <span>Width</span>
          <select value={rect.w} onChange={(event) => onResize({ w: Number(event.currentTarget.value), h: rect.h })}>
            {range(min.w, GRID_COLUMNS).map((columns) => <option key={columns} value={columns}>{columns === GRID_COLUMNS ? 'Full row' : `${columns} of ${GRID_COLUMNS} columns`}</option>)}
          </select>
        </label>
        <label>
          <span>Height</span>
          <select value={rect.h} onChange={(event) => onResize({ w: rect.w, h: Number(event.currentTarget.value) })}>
            {range(min.h, GRID_MAX_HEIGHT).map((rows) => <option key={rows} value={rows}>{rows} rows · {rows * GRID_ROW_PX + (rows - 1) * 12}px</option>)}
          </select>
        </label>
        <label><span>Accent</span><span class="home-color-control"><input type="color" value={widget.color || '#b5a6ff'} onInput={(event) => onChange({ color: event.currentTarget.value.toLowerCase() })} /><button type="button" onClick={() => onChange({ color: '' })}>Use Home color</button></span></label>
        {otherHomes.length > 0 && (
          <label>
            <span>Copy to another Home</span>
            <select value="" onChange={(event) => { const homeId = event.currentTarget.value; event.currentTarget.value = ''; if (homeId.length > 0) onCopyToHome(homeId); }}>
              <option value="">Choose a Home</option>
              {otherHomes.map((home) => <option key={home.id} value={home.id}>{home.name}</option>)}
            </select>
          </label>
        )}
      </div>
      {widget.kind === 'shortcut' && <>
        <ShortcutEditor widget={widget} onChange={onChange} />
        <FolderSetting key={widget.id} widget={widget} change={(folder) => onChange({ folder })} />
      </>}
      {note !== null && <label class="home-widget-toggle"><input class="toggle-input" type="checkbox" checked={note.editableOutsideLayout} onChange={(event) => {
        const content = serializeNoteWidgetConfiguration({ ...note, editableOutsideLayout: event.currentTarget.checked });
        setNoteError(content === null);
        if (content !== null) onChange({ content });
        else event.currentTarget.checked = note.editableOutsideLayout;
      }} /><span><strong>Quick editing</strong><small>Allow this note to be edited without turning on layout mode.</small></span></label>}
      {noteError && <small role="alert">This note is too large to change the setting. The original was kept.</small>}
      {widget.kind === 'globe' && (() => {
        const globe = parseGlobeWidgetConfiguration(widget.content);
        return (
          <label class="home-widget-toggle">
            <input class="toggle-input" type="checkbox" checked={globe.flow} onChange={(event) => onChange({ content: serializeGlobeWidgetConfiguration({ version: 1, flow: event.currentTarget.checked }) })} />
            <span><strong>Data motion</strong><small>Animate the strands. Faster travel means more sessions or queued traffic toward that country.</small></span>
          </label>
        );
      })()}
      <div class="dialog-actions">
        <button class="button button--danger-quiet" type="button" onClick={onRemove}>Remove widget</button>
        <button class="button button--quiet" type="button" onClick={onCopy}>Copy widget</button>
        <button class="button button--primary" type="button" onClick={onClose}>Done</button>
      </div>
    </Dialog>
  );
}

function downloadHomeTemplate(template: HomeTemplate): void {
  const blob = new Blob([exportHomeTemplate(template)], { type: 'application/json' });
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = `${template.name.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '') || 'helix-home'}.helix-home.json`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(href), 0);
}

// File and clipboard reads can finish after another edit, a Home switch or navigation.
function useCurrentHome(templates: HomeTemplate[], activeHomeId: string): () => boolean {
  const current = useRef<{ templates: HomeTemplate[]; activeHomeId: string } | null>(null);
  useLayoutEffect(() => {
    current.current = { templates, activeHomeId };
    return () => { current.current = null; };
  }, [templates, activeHomeId]);
  return () => current.current?.templates === templates && current.current.activeHomeId === activeHomeId;
}

function HomeTemplatePanel({ templates, activeHomeId, onHomeChange, onClose }: {
  templates: HomeTemplate[];
  activeHomeId: string;
  onHomeChange: (templates: HomeTemplate[], activeHomeId: string) => void;
  onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const active = templates.find((template) => template.id === activeHomeId) ?? templates[0]!;
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const confirmDelete = deleteId === active.id;
  const isCurrent = useCurrentHome(templates, activeHomeId);
  const update = (patch: Partial<HomeTemplate>): void => onHomeChange(
    templates.map((template) => template.id === active.id ? { ...template, ...patch } : template), active.id,
  );
  const duplicate = (): void => {
    if (templates.length >= MAX_HOME_TEMPLATES) return;
    if (active.widgets.length > remainingWidgetSlots(templates)) {
      setError(`Duplicating this Home would exceed the ${MAX_TOTAL_WIDGETS}-widget limit across Homes.`);
      return;
    }
    const id = `home-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const copy: HomeTemplate = {
      ...active,
      id,
      name: `${Array.from(active.name).slice(0, 43).join('')} copy`,
      widgets: active.widgets.map((widget, index) => ({ ...widget, id: `${widget.kind}-${Date.now().toString(36)}-${index.toString(36)}` })),
    };
    onHomeChange([...templates, copy], id);
  };
  const create = (): void => {
    if (templates.length >= MAX_HOME_TEMPLATES) return;
    const id = `home-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    onHomeChange([...templates, { id, name: `Home ${templates.length + 1}`, accent: active.accent, widgets: [] }], id);
  };
  const remove = (): void => {
    if (templates.length <= 1) return;
    if (!confirmDelete) {
      setDeleteId(active.id);
      return;
    }
    const remaining = templates.filter((template) => template.id !== active.id);
    onHomeChange(remaining, remaining[0]!.id);
    setDeleteId(null);
  };
  const importFile = async (file: File | undefined): Promise<void> => {
    if (file === undefined || templates.length >= MAX_HOME_TEMPLATES) return;
    setError(null);
    try {
      if (file.size > 70_000) throw new Error('Template files must be 70 KB or smaller.');
      const imported = importHomeTemplate(await file.text());
      if (!isCurrent()) throw new Error('Homes changed while reading the file. Import it again.');
      if (imported.widgets.length > remainingWidgetSlots(templates)) {
        throw new Error(`Importing this Home would exceed the ${MAX_TOTAL_WIDGETS}-widget limit across Homes.`);
      }
      onHomeChange([...templates, imported], imported.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Template could not be imported.');
    }
  };

  return (
    <section class="home-template-panel" aria-label="Home templates">
      <div class="home-template-panel__head"><div><strong>Homes</strong><span>Switch workspaces or share a layout as a file.</span></div><button type="button" onClick={onClose} aria-label="Close Home templates"><Icon name="close" size={15} /></button></div>
      <div class="home-template-tabs">{templates.map((template) => <button key={template.id} class={template.id === active.id ? 'is-active' : ''} type="button" onClick={() => { onHomeChange(templates, template.id); setDeleteId(null); }}><span style={{ background: template.accent }} /><strong>{template.name}</strong><small>{template.widgets.length} widget{template.widgets.length === 1 ? '' : 's'}</small></button>)}</div>
      <div class="home-template-editor">
        <label><span>Name</span><NameInput key={active.id} value={active.name} onName={(name) => update({ name })} /></label>
        <label><span>Home accent</span><input type="color" value={active.accent} onInput={(event) => update({ accent: event.currentTarget.value.toLowerCase() })} /></label>
        <div class="home-template-actions"><button class="button button--quiet" type="button" disabled={templates.length >= MAX_HOME_TEMPLATES} onClick={create}><Icon name="plus" size={14} />New blank</button><button class="button button--quiet" type="button" disabled={templates.length >= MAX_HOME_TEMPLATES} onClick={duplicate}><Icon name="file" size={14} />Duplicate</button><button class="button button--quiet" type="button" onClick={() => downloadHomeTemplate(active)}><Icon name="update" size={14} />Export</button><label class={`button button--quiet${templates.length >= MAX_HOME_TEMPLATES ? ' is-disabled' : ''}`}><Icon name="backup" size={14} />Import<input type="file" accept="application/json,.json,.helix-home.json" disabled={templates.length >= MAX_HOME_TEMPLATES} onChange={(event) => void importFile(event.currentTarget.files?.[0])} /></label></div>
        <div class="home-template-delete"><button class="button button--danger-quiet" type="button" disabled={templates.length <= 1} onClick={remove}><Icon name="trash" size={14} />{confirmDelete ? `Delete ${active.name}` : 'Delete Home'}</button>{confirmDelete && <button class="button button--quiet" type="button" onClick={() => setDeleteId(null)}>Keep it</button>}</div>
      </div>
      {error !== null && <div class="settings-form-error" role="alert"><Icon name="warning" size={14} />{error}</div>}
      <small class="home-template-safety"><Icon name="backup" size={13} />Export saves a copy of this Home, including its notes and shortcuts. Keep the file private.</small>
    </section>
  );
}

export function HomePage({ overview, inventory, servers, serversEnabled = true, serversPhase, overviewPhase, inventoryPhase, displayName, templates, activeHomeId, syncStatus, onHomeChange, csrfToken, homeFocus, onHomeFocusToggle, canManageDocker, onSessionExpired }: HomePageProps) {
  const visibleServers = useMemo(() => {
    if (!serversEnabled) return [];
    const hidden = new Set([...readHiddenImportedServers(), ...readForgottenImportedServers()]);
    return servers.filter((server) => !hidden.has(server.id));
  }, [servers, serversEnabled]);
  const [servicesOpen, setServicesOpen] = useState(false);
  const activeTemplate = templates.find((template) => template.id === activeHomeId) ?? templates[0]!;
  const widgets = activeTemplate.widgets;
  const showServices = servicesOpen || widgets.some((item) => !!serviceApp(item));
  const docker = useServiceContainers(showServices, inventory?.collectedAtUnixMs ?? 0, csrfToken, onSessionExpired);
  const inventoryNotice = readingNotice('Inventory', inventoryPhase);
  const services = useMemo(() => showServices && !inventoryNotice
    ? discoverServices(inventory, docker?.items ?? []) : [], [inventory, inventoryNotice, docker, showServices]);
  const readings: HomeReadings = {
    services,
    overview,
    inventory,
    servers: visibleServers,
    serverNotice: serversEnabled ? readingNotice('Server status', serversPhase) : null,
    hostNotice: readingNotice('Host metrics', overviewPhase),
    inventoryNotice,
  };
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [settingsWidgetId, setSettingsWidgetId] = useState<string | null>(null);
  const [addingShortcut, setAddingShortcut] = useState(false);
  const [folder, setFolder] = useState('');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [expandedNoteId, setExpandedNoteId] = useState<string | null>(null);
  const gridRef = useRef<HTMLElement | null>(null);
  const [gridWidth, setGridWidth] = useState(0);
  const [preview, setPreview] = useState<GridItem[] | null>(null);
  const [floating, setFloating] = useState<{ id: string; left: number; top: number; width: number; height: number } | null>(null);
  const dragRef = useRef<{
    id: string;
    mode: 'move' | 'resize';
    start: GridItem[];
    rect: GridItem;
    grabX: number;
    grabY: number;
    startWidth: number;
    startHeight: number;
    pointerX: number;
    pointerY: number;
    latest: GridItem[] | null;
  } | null>(null);
  const [homarrOpen, setHomarrOpen] = useState(false);
  const [homarrLoading, setHomarrLoading] = useState(false);
  const [homarrError, setHomarrError] = useState<string | null>(null);
  const [homarrNote, setHomarrNote] = useState<string | null>(null);
  const [homarrWidgets, setHomarrWidgets] = useState<HomarrWidgetCandidate[]>([]);
  const [homarrSelected, setHomarrSelected] = useState<string[]>([]);
  const [selectedWidgetId, setSelectedWidgetId] = useState<string | null>(null);
  const [layoutNotice, setLayoutNotice] = useState<{ message: string; warning: boolean } | null>(null);
  const showLayoutNotice = (message: string, warning = false): void => setLayoutNotice({ message, warning });
  const pasteRequest = useRef(0);
  const copyFlash = useCopyFlash();
  const [copiedSource, setCopiedSource] = useState<string | null>(null);
  const isCurrent = useCurrentHome(templates, activeHomeId);
  const expandedNote = expandedNoteId === null ? undefined : widgets.find((widget) => widget.id === expandedNoteId && widget.kind === 'note');
  useLayoutEffect(() => {
    setExpandedNoteId(null);
    setAddingShortcut(false);
    setServicesOpen(false);
    setFolder('');
    setMobileOpen(false);
    setLayoutNotice(null);
    setSettingsWidgetId(null);
    setSelectedWidgetId(null);
    return () => { pasteRequest.current++; };
  }, [activeTemplate.id]);
  const existingShortcutUrls = useMemo(() => homeShortcutUrls(widgets), [widgets]);
  const otherHomes = templates.filter((template) => template.id !== activeTemplate.id);

  const changeWidgets = (update: (current: HomeWidget[]) => HomeWidget[]): void => {
    onHomeChange(
      templates.map((template) => template.id === activeTemplate.id ? { ...template, widgets: update(widgets) } : template),
      activeTemplate.id,
    );
  };

  const updateWidget = (id: string, patch: Partial<HomeWidget>): void => {
    changeWidgets((current) => current.map((widget) => {
      if (widget.id !== id) return widget;
      const result = { ...widget, ...patch };
      if (result.folder === '') delete result.folder;
      return result;
    }));
  };
  const removeWidget = (widget: HomeWidget): void => {
    if (widget.kind === 'note' && !window.confirm(`Delete “${widget.title}” and all its note pages from this Home?`)) return;
    if (widget.kind === 'shortcut' && !window.confirm(`Remove the “${widget.title}” shortcut from this Home?`)) return;
    setSettingsWidgetId(null);
    setSelectedWidgetId(null);
    setLayoutNotice(null);
    changeWidgets((current) => current.filter((candidate) => candidate.id !== widget.id));
  };
  const canAddWidget = (): boolean => {
    if (widgets.length >= MAX_WIDGETS_PER_HOME || remainingWidgetSlots(templates) <= 0) {
      showLayoutNotice(`Widget limit reached. Each Home holds ${MAX_WIDGETS_PER_HOME} widgets, with ${MAX_TOTAL_WIDGETS} across all Homes.`, true);
      setAdding(false);
      return false;
    }
    return true;
  };
  const addWidget = (kind: HomeWidgetKind, shortcut?: ShortcutDetails): void => {
    if (!canAddWidget()) return;
    changeWidgets((current) => [...current, { ...makeWidget(kind), ...shortcut }]);
    setLayoutNotice(null);
    setFolder('');
    setAdding(false);
  };
  const folders = useMemo(() => shortcutFolders(widgets), [widgets]);
  const filter = editing || !folders.includes(folder) ? '' : folder;
  const visibleWidgets = useMemo(() => filter ? widgets.filter((item) => inShortcutFolder(item, filter)) : widgets, [filter, widgets]);
  const layout = useMemo(() => resolveLayout(visibleWidgets), [visibleWidgets]);
  const items = preview ?? layout;
  const positions = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const rectFor = (id: string): GridItem | undefined => positions.get(id);
  const desktopOrder = useMemo(() => [...visibleWidgets].sort((a, b) => {
    const ra = positions.get(a.id);
    const rb = positions.get(b.id);
    return ra === undefined || rb === undefined ? 0 : ra.y - rb.y || ra.x - rb.x;
  }), [visibleWidgets, positions]);
  const stacked = gridWidth > 0 && gridWidth < 720;
  const orderedWidgets = useMemo(() => stacked ? mobileWidgets(desktopOrder) : desktopOrder, [stacked, desktopOrder]);
  const commitLayout = (next: GridItem[]): void => {
    changeWidgets((current) => applyLayout(current, next));
  };
  const setWidgetRect = (id: string, rect: GridRect): void => {
    const widget = widgets.find((item) => item.id === id);
    if (widget === undefined) return;
    commitLayout(placeItem(layout, id, clampRect(rect, widget.kind)));
  };
  const finishDrag = (): void => {
    dragRef.current = null;
    setPreview(null);
    setFloating(null);
  };

  useLayoutEffect(() => {
    const element = gridRef.current;
    if (element === null) return;
    const measure = (): void => setGridWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const beginPointer = (event: PointerEvent, id: string, mode: 'move' | 'resize'): void => {
    if (!editing || stacked || event.button !== 0) return;
    const rect = layout.find((item) => item.id === id);
    const grid = gridRef.current;
    if (rect === undefined || grid === null) return;
    event.preventDefault();
    event.stopPropagation();
    const bounds = grid.getBoundingClientRect();
    const box = cellToPixels(rect, gridWidth);
    dragRef.current = {
      id, mode, start: layout, rect,
      grabX: event.clientX - bounds.left - box.left,
      grabY: event.clientY - bounds.top - box.top,
      startWidth: box.width, startHeight: box.height,
      pointerX: event.clientX, pointerY: event.clientY,
      latest: null,
    };
    setSelectedWidgetId(id);
    setSettingsWidgetId(null);
    setFloating({ id, ...box });
  };

  useEffect(() => {
    if (!editing) return;
    const move = (event: PointerEvent): void => {
      const drag = dragRef.current;
      const grid = gridRef.current;
      if (drag === null || grid === null) return;
      const widget = widgets.find((item) => item.id === drag.id);
      if (widget === undefined) return;
      const bounds = grid.getBoundingClientRect();
      let target: GridRect;
      if (drag.mode === 'move') {
        const left = event.clientX - bounds.left - drag.grabX;
        const top = event.clientY - bounds.top - drag.grabY;
        setFloating({ id: drag.id, left, top, width: drag.startWidth, height: drag.startHeight });
        target = { ...pixelsToCell(left, top, gridWidth), w: drag.rect.w, h: drag.rect.h };
      } else {
        const width = Math.max(40, drag.startWidth + event.clientX - drag.pointerX);
        const height = Math.max(40, drag.startHeight + event.clientY - drag.pointerY);
        const origin = cellToPixels(drag.rect, gridWidth);
        setFloating({ id: drag.id, left: origin.left, top: origin.top, width, height });
        target = { x: drag.rect.x, y: drag.rect.y, ...pixelsToSpan(width, height, gridWidth) };
      }
      const next = placeItem(drag.start, drag.id, clampRect(target, widget.kind));
      drag.latest = next;
      setPreview(next);
      if (event.clientY < 72) window.scrollBy({ top: -14, behavior: 'auto' });
      else if (event.clientY > window.innerHeight - 72) window.scrollBy({ top: 14, behavior: 'auto' });
    };
    const up = (): void => {
      const drag = dragRef.current;
      if (drag === null) return;
      if (drag.latest !== null) commitLayout(drag.latest);
      finishDrag();
    };
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && dragRef.current !== null) {
        event.preventDefault();
        finishDrag();
        return;
      }
      if (dragRef.current !== null || selectedWidgetId === null || stacked) return;
      const target = event.target;
      if (target instanceof Element && target.closest('input, textarea, select, [role="dialog"]')) return;
      const step: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      const delta = step[event.key];
      const rect = layout.find((item) => item.id === selectedWidgetId);
      if (delta === undefined || rect === undefined) return;
      event.preventDefault();
      setWidgetRect(rect.id, event.shiftKey
        ? { x: rect.x, y: rect.y, w: rect.w + delta[0], h: rect.h + delta[1] }
        : { x: rect.x + delta[0], y: rect.y + delta[1], w: rect.w, h: rect.h });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', finishDrag);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', finishDrag);
      window.removeEventListener('keydown', key);
    };
  }, [editing, widgets, layout, gridWidth, selectedWidgetId, stacked, templates, activeTemplate.id]);
  const rememberClipboard = (copied: HomeWidget[]): void => {
    saveWidgetClipboard(copied);
    try {
      void navigator.clipboard?.writeText(exportHomeWidgetsClipboard(copied)).catch(() => undefined);
    } catch {
      // LAN HTTP often blocks the clipboard API; the in-browser copy still works.
    }
  };
  const copyWidgets = (copied: HomeWidget[], source: 'all' | 'selection' = 'selection'): void => {
    if (copied.length === 0) return;
    rememberClipboard(copied);
    copyFlash.show('copied');
    setCopiedSource(source === 'all' || copied.length !== 1 ? 'all' : copied[0]!.id);
    showLayoutNotice(copied.length === 1
      ? `Copied ${copied[0]!.title}. Switch Homes and paste, or paste here.`
      : `Copied ${copied.length} widgets. Switch Homes and paste, or paste here.`);
  };
  const applyPaste = (incoming: HomeWidget[], homeId = activeTemplate.id): void => {
    const result = pasteHomeWidgets(templates, homeId, incoming, homeId === activeTemplate.id ? selectedWidgetId : null);
    if ('error' in result) {
      showLayoutNotice(result.error, true);
      return;
    }
    onHomeChange(result.templates, activeTemplate.id);
    if (homeId === activeTemplate.id) {
      const last = result.pasted[result.pasted.length - 1];
      if (last !== undefined) setSelectedWidgetId(last.id);
    }
    const destination = templates.find((template) => template.id === homeId)?.name ?? 'that Home';
    const label = result.pasted.length === 1 ? result.pasted[0]!.title : `${result.pasted.length} widgets`;
    const partial = result.pasted.length !== incoming.length;
    showLayoutNotice(!partial
      ? `Pasted ${label} onto ${destination}.`
      : `Pasted ${result.pasted.length} of ${incoming.length} onto ${destination}. That Home was full after that.`, partial);
  };
  const pasteFromClipboard = async (): Promise<void> => {
    const request = ++pasteRequest.current;
    let incoming = readWidgetClipboard();
    try {
      const text = await navigator.clipboard.readText();
      const parsed = parseHomeWidgetsClipboard(text);
      if (parsed.length > 0) incoming = parsed;
    } catch {
      // Use the in-browser copy when the system clipboard is blocked.
    }
    if (request !== pasteRequest.current) return;
    if (!isCurrent()) {
      showLayoutNotice('Homes changed while reading the clipboard. Paste again.', true);
      return;
    }
    if (incoming.length === 0) {
      showLayoutNotice('Copy a widget first.', true);
      return;
    }
    applyPaste(incoming);
  };
  useEffect(() => {
    if (!editing) return;
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const target = event.target;
      if (target instanceof Element && target.closest('input, textarea, select, [role="dialog"]')) return;
      if (event.key === 'c' || event.key === 'C') {
        if (window.getSelection()?.toString()) return;
        const widget = widgets.find((item) => item.id === selectedWidgetId);
        if (widget === undefined) return;
        event.preventDefault();
        copyWidgets([widget]);
        return;
      }
      if (event.key === 'v' || event.key === 'V') {
        event.preventDefault();
        void pasteFromClipboard();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, selectedWidgetId, widgets, templates, activeTemplate.id]);
  const loadHomarr = async (): Promise<void> => {
    setHomarrLoading(true);
    setHomarrError(null);
    setHomarrNote(null);
    setHomarrOpen(true);
    try {
      const catalog = await getHomarrCatalog(csrfToken);
      const already = homeShortcutUrls(widgets);
      const importable = catalog.widgets.filter((widget) => !already.has(widget.url));
      setHomarrWidgets(catalog.widgets);
      setHomarrSelected(catalog.widgets.map((widget) => widget.url));
      if (catalog.availability !== 'ready') {
        setHomarrError(catalog.note);
        setHomarrNote(null);
        return;
      }
      if (catalog.widgets.length === 0) {
        setHomarrNote(catalog.note ?? 'Homarr has no http(s) shortcuts Helix can import.');
        return;
      }
      if (importable.length === 0) {
        setHomarrNote('Those Homarr apps are already on this Home. Uncheck any you want to skip, then import again.');
        return;
      }
      setHomarrNote(catalog.note ?? `Helix adds these shortcuts onto ${activeTemplate.name} in Homarr’s layout order, with matching icons.`);
    } catch (reason) {
      setHomarrWidgets([]);
      setHomarrSelected([]);
      setHomarrNote(null);
      setHomarrError(reason instanceof Error ? reason.message : 'Helix could not read Homarr.');
    } finally {
      setHomarrLoading(false);
    }
  };
  const importHomarr = (): void => {
    const chosen = homarrWidgets.filter((widget) => homarrSelected.includes(widget.url));
    const additions = newHomarrShortcuts(chosen, []);
    if (additions.length === 0) return;
    const shortcuts = additions.map((widget, index) => ({
      id: newHomeWidgetId('shortcut', index.toString(36)),
      kind: 'shortcut' as const,
      size: homarrShortcutSize(),
      height: 'short' as const,
      title: widget.name.slice(0, 80),
      content: '',
      url: widget.url,
      color: '',
      icon: shortcutIconUrl({ name: widget.name, url: widget.url, icon: widget.icon }) ?? '',
    }));
    const result = importHomarrOntoHome(templates, activeTemplate.id, shortcuts);
    if ('error' in result) {
      setHomarrError(result.error);
      return;
    }
    onHomeChange(result.templates, activeTemplate.id);
    setHomarrOpen(false);
    setAdding(false);
    setEditing(true);
    showLayoutNotice(`Added ${result.added} shortcut${result.added === 1 ? '' : 's'} to ${activeTemplate.name}. Copy them onto another Home if you want a second copy.`);
  };

  return (
    <div class="page page--home" style={{ '--home-accent': activeTemplate.accent }}>
      <div class="page-head home-page-head">
        <div>
          <h1>{editing || homeFocus ? activeTemplate.name : displayName.trim() ? `Welcome back, ${displayName.trim()}` : 'Welcome back'}</h1>
          <div class={`home-local-note home-local-note--${syncStatus}`} role="status">
            {!editing && !homeFocus && <span class="prism-home-name">{activeTemplate.name}</span>}
            <Icon name={syncStatus === 'synced' ? 'check' : syncStatus === 'local' || syncStatus === 'conflict' ? 'warning' : 'refresh'} size={14} />
            <span>{syncStatus === 'synced' ? 'Saved to Helix' : syncStatus === 'saving' ? 'Saving…' : syncStatus === 'loading' ? 'Loading your layout…'
              : syncStatus === 'conflict' ? 'Home sync paused. Export your edits, then free space for both copies.'
              : 'Changes haven’t synced. Export important edits before closing this tab.'}</span>
            {(syncStatus === 'local' || syncStatus === 'conflict') && <button class="button button--quiet" type="button" onClick={() => downloadHomeTemplate(activeTemplate)}>Export this Home</button>}
          </div>
        </div>
        <div class="page-head-actions home-page-actions">
          {editing && widgets.length > 1 && <button class="button button--quiet" type="button" onClick={() => setMobileOpen(true)}>Mobile order</button>}
          {editing && <button class="button button--quiet" type="button" onClick={() => setAdding((value) => !value)}><Icon name="plus" size={15} />Add widget</button>}
          {editing && <button class="button button--quiet" type="button" disabled={homarrLoading} onClick={() => void loadHomarr()}>{homarrLoading ? 'Reading Homarr…' : 'Import from Homarr'}</button>}
          {editing && <button class={`button button--quiet${copyFlash.flash === 'copied' && copiedSource === 'all' ? ' is-copied' : ''}${copyFlash.flash === 'failed' && copiedSource === 'all' ? ' is-failed' : ''}`} type="button" disabled={widgets.length === 0} onClick={() => copyWidgets(widgets, 'all')}>{copyFlash.flash === 'copied' && copiedSource === 'all' ? <Icon name="check" size={15} /> : <CopyGlyph size={15} />}{copyFlashLabel(copiedSource === 'all' ? copyFlash.flash : 'idle', 'Copy all')}</button>}
          {editing && <button class="button button--quiet" type="button" onClick={() => void pasteFromClipboard()}><CopyGlyph size={15} />Paste</button>}
          {editing && otherHomes.length > 0 && (
            <label class="home-copy-all-select">
              <span class="sr-only">Paste copied widgets onto another Home</span>
              <select
                value=""
                onChange={(event) => {
                  const homeId = event.currentTarget.value;
                  event.currentTarget.value = '';
                  if (homeId.length === 0) return;
                  const incoming = readWidgetClipboard();
                  if (incoming.length === 0) {
                    showLayoutNotice('Copy a widget first.', true);
                    return;
                  }
                  applyPaste(incoming, homeId);
                }}
              >
                <option value="">Paste onto another Home</option>
                {otherHomes.map((home) => <option key={home.id} value={home.id}>{home.name}</option>)}
              </select>
            </label>
          )}
          <button class={`button${homeFocus ? ' button--primary' : ' button--quiet'}`} type="button" aria-pressed={homeFocus} onClick={onHomeFocusToggle}><Icon name="expand" size={15} />{homeFocus ? 'Exit full screen' : 'Full screen'}</button>
          <button class={`button${templatesOpen ? ' button--primary' : ' button--quiet'}`} type="button" aria-pressed={templatesOpen} onClick={() => setTemplatesOpen((value) => !value)}><Icon name="home" size={15} />Homes</button>
          <button class={`button${editing ? ' button--primary' : ''}`} type="button" aria-pressed={editing} onClick={() => {
            if (!editing && widgets.some((widget) => widget.layout === undefined)) commitLayout(resolveLayout(widgets));
            setFolder('');
            pasteRequest.current++;
            setLayoutNotice(null);
            setEditing((value) => !value);
            setAdding(false);
            setHomarrOpen(false);
            setSettingsWidgetId(null);
            setSelectedWidgetId(null);
            finishDrag();
          }}><Icon name={editing ? 'check' : 'edit'} size={15} />{editing ? 'Done editing' : 'Customize'}</button>
        </div>
      </div>
      {templatesOpen && <HomeTemplatePanel templates={templates} activeHomeId={activeTemplate.id} onHomeChange={onHomeChange} onClose={() => setTemplatesOpen(false)} />}
      {editing && homarrOpen && (
        <section class="home-widget-catalog home-homarr-catalog" aria-label="Import Homarr shortcuts">
          <div>
            <strong>Homarr shortcuts</strong>
            <span>
              {homarrLoading
                ? 'Reading Homarr apps from this host…'
                : homarrWidgets.length > 0
                  ? (homarrNote ?? `Helix adds these shortcuts onto ${activeTemplate.name} in Homarr’s layout order, with matching icons.`)
                  : (homarrError ?? homarrNote ?? `Helix adds these shortcuts onto ${activeTemplate.name}.`)}
            </span>
          </div>
          {homarrError !== null && homarrWidgets.length > 0 && <p class="home-homarr-error" role="status">{homarrError}</p>}
          <div class="home-homarr-list">
            {homarrWidgets.map((widget) => {
              const alreadyOnHome = existingShortcutUrls.has(widget.url);
              return (
                <label key={widget.url} class={`home-homarr-item${alreadyOnHome ? ' is-present' : ''}`}>
                  <input
                    type="checkbox"
                    checked={homarrSelected.includes(widget.url)}
                    onChange={() => setHomarrSelected((current) => current.includes(widget.url) ? current.filter((item) => item !== widget.url) : [...current, widget.url])}
                  />
                  <ShortcutMark name={widget.name} url={widget.url} icon={widget.icon} size={28} />
                  <span>
                    <strong>{widget.name}</strong>
                    <small>{alreadyOnHome ? `Already on ${activeTemplate.name}` : widget.url}</small>
                  </span>
                </label>
              );
            })}
          </div>
          <div class="home-homarr-actions">
            <button class="button button--quiet" type="button" onClick={() => setHomarrOpen(false)}>Cancel</button>
            <button class="button button--primary" type="button" disabled={homarrSelected.length === 0 || homarrLoading} onClick={importHomarr}>Add {homarrSelected.length} to {activeTemplate.name}</button>
          </div>
        </section>
      )}
      {editing && adding && (
        <section class="home-widget-catalog" aria-label="Add a widget">
          <div><strong>Add a widget</strong><span>Every widget can be moved and resized after it is added.</span></div>
          <button type="button" onClick={() => setServicesOpen(true)}><Icon name="host" /><span><strong>Local services</strong><small>Find Plex, Immich, Seerr and more</small></span></button>
          {(['clock', 'host', 'graphs', 'servers', 'storage', 'docker', 'weather', 'note', 'shortcut', 'strand', 'globe'] as const).map((kind) => <button type="button" key={kind} onClick={() => addWidget(kind)}><Icon name={widgetIcons[kind]} /><span><strong>{kind === 'host' ? 'Host pulse' : kind === 'graphs' ? 'Live graphs' : kind === 'docker' ? 'Docker' : kind === 'strand' ? 'Strand' : kind === 'globe' ? 'Globe' : kind[0]?.toUpperCase() + kind.slice(1)}</strong><small>{kind === 'shortcut' ? 'Open a website' : kind === 'note' ? 'Keep synced notes' : kind === 'weather' ? 'Five-day forecast' : kind === 'graphs' ? 'CPU, memory, and load' : kind === 'docker' ? 'All containers on this host' : kind === 'strand' ? 'An installed Strand page' : kind === 'globe' ? 'World map of this host and connections' : 'Live dashboard data'}</small></span></button>)}
        </section>
      )}
      {editing && <div class="home-editing-hint"><Icon name="menu" size={14} /><span>{stacked
        ? 'Widen the window to move and resize widgets. Settings, copy, and remove still work here.'
        : 'Drag a title bar to move or a corner to resize. Use arrows to move a selected widget and Shift + arrows to resize. Open settings to edit, copy or remove a widget.'}</span></div>}
      {editing && settingsWidgetId !== null && (() => {
        const widget = widgets.find((item) => item.id === settingsWidgetId);
        const rect = rectFor(settingsWidgetId);
        if (widget === undefined || rect === undefined) return null;
        return <WidgetSettings key={widget.id} widget={widget} rect={rect} otherHomes={otherHomes}
          onChange={(patch) => updateWidget(widget.id, patch)}
          onResize={(span) => setWidgetRect(widget.id, { x: rect.x, y: rect.y, ...span })}
          onCopyToHome={(homeId) => { applyPaste([widget], homeId); setSettingsWidgetId(null); }}
          onCopy={() => { copyWidgets([widget]); setSettingsWidgetId(null); }}
          onRemove={() => removeWidget(widget)}
          onClose={() => setSettingsWidgetId(null)} />;
      })()}
      {layoutNotice !== null && <div class="home-layout-notice" role={layoutNotice.warning ? 'alert' : 'status'}><Icon name={layoutNotice.warning ? 'warning' : 'check'} size={14} /><span>{layoutNotice.message}</span></div>}
      {!editing && !homeFocus && (
        <>
          <HomeSummary {...readings} />
          <div class="prism-home-heading">
            <h2>{orderedWidgets[0]?.kind === 'shortcut' ? 'Shortcuts' : 'Your widgets'}</h2>
            <button class="prism-home-action" type="button" disabled={syncStatus === 'loading'} onClick={() => { if (canAddWidget()) setAddingShortcut(true); }}><Icon name="plus" size={15} />Add shortcut</button>
          </div>
        </>
      )}
      {mobileOpen && <MobileOrder desktop={desktopOrder} close={() => setMobileOpen(false)} save={(ids) => {
        changeWidgets((current) => applyMobileOrder(current, ids));
        setMobileOpen(false);
      }} />}
      {!editing && folders.length > 0 && <label class="home-folder-filter">Shortcut folder
        <select value={filter} onChange={(event) => setFolder(event.currentTarget.value)}>
          <option value="">All widgets</option>
          {folders.map((path) => <option value={path} key={path}>{path.split('/').join(' / ')}</option>)}
        </select>
      </label>}
      {!editing && <HomeReminders widgets={widgets} open={(widget, pageId) => {
        const note = parseNoteWidgetConfiguration(widget.content);
        if (pageId !== note.activePageId) {
          const content = serializeNoteWidgetConfiguration({ ...note, activePageId: pageId });
          if (content !== null) updateWidget(widget.id, { content });
        }
        setFolder('');
        setExpandedNoteId(widget.id);
      }} />}
      <section
        ref={gridRef}
        class={`home-grid${editing ? ' is-editing' : ''}${stacked ? ' is-stacked' : ''}${floating !== null ? ' is-arranging' : ''}`}
        aria-label="Home widgets"
        style={stacked || gridWidth === 0 ? undefined : { height: `${gridHeight(items, editing ? 3 : 0)}px` }}
      >
        {editing && !stacked && floating !== null && (() => {
          const target = rectFor(floating.id);
          if (target === undefined) return null;
          const box = cellToPixels(target, gridWidth);
          return <div class="home-grid__placeholder" aria-hidden="true" style={{ transform: `translate(${box.left}px, ${box.top}px)`, width: `${box.width}px`, height: `${box.height}px` }} />;
        })()}
        {orderedWidgets.map((widget) => {
          const rect = rectFor(widget.id);
          const dragging = floating?.id === widget.id;
          const box = rect === undefined || gridWidth === 0 ? null : cellToPixels(rect, gridWidth);
          const style: Record<string, string> = {};
          if (widget.color.length > 0) style['--widget-accent'] = widget.color;
          if (stacked && rect !== undefined) style.height = `${rect.h * GRID_ROW_PX + (rect.h - 1) * 12}px`;
          else if (dragging && floating !== null) Object.assign(style, { transform: `translate(${floating.left}px, ${floating.top}px)`, width: `${floating.width}px`, height: `${floating.height}px` });
          else if (box !== null) Object.assign(style, { transform: `translate(${box.left}px, ${box.top}px)`, width: `${box.width}px`, height: `${box.height}px` });
          return (
            <article
              class={`home-widget home-widget--kind-${widget.kind}${dragging ? ' is-dragging' : ''}${editing && selectedWidgetId === widget.id ? ' is-selected' : ''}`}
              key={widget.id}
              style={style}
              onFocusIn={(event) => {
                if (editing && event.target instanceof Element && event.target.closest('.home-widget__toolbar')) setSelectedWidgetId(widget.id);
              }}
              onClick={(event) => {
                if (!editing) return;
                const target = event.target;
                if (target instanceof Element && target.closest('button, input, select, textarea, a')) return;
                setSelectedWidgetId(widget.id);
              }}
            >
              <header onPointerDown={(event) => {
                const target = event.target;
                if (target instanceof Element && target.closest('button, input, select, textarea, a')) return;
                beginPointer(event, widget.id, 'move');
              }}>
                <div>{widget.kind === 'shortcut' ? <ShortcutHeaderMark widget={widget} /> : <Icon name={widgetIcons[widget.kind]} size={16} />}<h2 title={widget.title}>{widget.title}</h2></div>
                {!editing && serversEnabled && widget.kind === 'servers' && <a class="prism-home-action" href="#servers">View all <Icon name="chevron" size={14} /></a>}
                {!editing && widget.kind === 'note' && <button class="prism-home-action" type="button" onClick={() => setExpandedNoteId(widget.id)} aria-label={`Expand ${widget.title}`}><Icon name="expand" size={15} /></button>}
                {editing && <WidgetToolbar widget={widget} canDrag={!stacked} copied={copyFlash.flash === 'copied' && copiedSource === widget.id}
                  onGrab={(event) => beginPointer(event, widget.id, 'move')}
                  onSettings={() => { setSelectedWidgetId(widget.id); setSettingsWidgetId(widget.id); }}
                  onCopy={() => { setSelectedWidgetId(widget.id); copyWidgets([widget]); }}
                  onRemove={() => removeWidget(widget)} />}
              </header>
              {!serversEnabled && widget.kind === 'servers'
                ? <div class="home-widget__empty">Servers are disabled in Settings.</div>
                : <WidgetBody widget={widget} editing={editing} onChange={(patch) => updateWidget(widget.id, patch)} data={readings} csrfToken={csrfToken} canManageDocker={canManageDocker} onSessionExpired={onSessionExpired} />}
              {editing && !stacked && <span class="home-widget__resize" role="presentation" title="Drag to resize" onPointerDown={(event) => beginPointer(event, widget.id, 'resize')} />}
            </article>
          );
        })}
        {widgets.length === 0 && <div class="home-grid-empty"><Icon name="overview" size={26} /><strong>This Home is empty</strong><span>{editing ? 'Choose Add widget to get started.' : 'Choose Customize to add widgets.'}</span></div>}
      </section>
      {servicesOpen && <ServicePicker services={services} widgets={widgets}
        note={inventoryNotice ?? (docker === null ? 'Reading Docker inventory…' : docker.problem)}
        full={widgets.length >= MAX_WIDGETS_PER_HOME || remainingWidgetSlots(templates) <= 0}
        close={() => setServicesOpen(false)} pin={(item) => {
          if (!isCurrent() || !services.includes(item)) return;
          addWidget('shortcut', { title: item.app.title, url: item.url, icon: '', content: 'local-service:' + item.app.id });
          setServicesOpen(false);
        }} />}
      {addingShortcut && <AddShortcutDialog onClose={() => setAddingShortcut(false)} onAdd={(shortcut) => {
        addWidget('shortcut', shortcut);
        setAddingShortcut(false);
      }} />}
      {expandedNote && (
        <Dialog wide title={expandedNote.title} onClose={() => setExpandedNoteId(null)}>
          <div class="prism-expanded-note">
            <NoteWidget key={expandedNote.id} widget={expandedNote} editing={false} onChange={(patch) => updateWidget(expandedNote.id, patch)} />
          </div>
        </Dialog>
      )}
    </div>
  );
}

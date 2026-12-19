import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { createPoll, pollWhenVisible } from './polling';
import { JobMeter } from './job-meter';
import { StageText } from './hytale-sign-in';
import { ApiError, getSystemOverview } from './api';
import { OperationError } from './operation-error';
import {
  getJob,
  getHostInventory,
  getServers,
  type ManagedServer,
} from './control-api';
import {
  bindOperationJournal,
  dismissOperationNotice,
  forgetResumableOperation,
  markOperationUnavailable,
  OPERATION_CONTINUITY_EVENT,
  operationStorageKey,
  readResumableOperations,
  updateResumableOperation,
  visibleOperationNotices,
  type ResumableOperation,
} from './operation-continuity';
import type { DashboardData, DashboardResource as Resource, LoadPhase } from './dashboard-model';
import {
  applyDashboardColors,
  visibleDashboardSections,
  type PrimaryDashboardSectionId,
  type RefreshIntervalMs,
} from './dashboard-preferences';
import { PageHead } from './dashboard-ui';
import { preloadFileManager } from './file-manager-route';
import { formatBytes, formatPercent } from './format';
import { HomeRoute, preloadHomeRoute } from './home-route';
import { preloadDockerPanel } from './docker-panel-route';
import { OverviewRoute, preloadOverviewRoute } from './overview-route';
import { readHomeFocus, saveHomeFocus } from './home-layout';
import { getHostIntegration } from './host-api';
import { HooksRoute, preloadHooksRoute } from './hooks-route';
import { StrandsRoute, preloadStrandsRoute } from './strands-route';
import { GlobeRoute, preloadGlobeRoute } from './globe-route';
import { SecurityRoute, preloadSecurityRoute } from './security-route';
import { Icon, type IconName } from './icons';
import { DISMISSALS_CHANGED_EVENT, dismissNotice, isDismissed } from './dismissals';
import {
  preloadHostUpdatesRoute,
  preloadNetworkOperationsRoute,
} from './infrastructure-routes';
import { Dialog } from './modal';
import { serverDetailHash, serverTools } from './server-hash';
import { readHiddenImportedServers, readForgottenImportedServers } from './imported-server-visibility';
import { dashboardSectionForHash, type DashboardSectionId } from './navigation';
import type { NavArrangeApi } from './nav-arrange';
import { preloadServersRoute, ServersRoute } from './servers-route';
import { preloadSettingsRoute, SettingsRoute } from './settings-route';
import { RecoveryRoute, HealthRoute, ActivityRoute } from './workspace-routes';
import { FileTransferStatus } from './file-transfer-status';
import { useWatches } from './watch-rules';
import { useHealthHistory } from './health-history';
import { searchHomes } from './home-search';
import type { HomeTemplate } from './home-layout';
import { preloadMachinesRoute, MachinesRoute } from './machines-route';
import { preloadTerminalRoute, TerminalRoute } from './terminal-route';
import {
  HostPageRoute,
  NetworkPageRoute,
  preloadWorkspacePages,
  StoragePageRoute,
} from './workspace-pages-route';
import {
  applyThemePreference,
  readThemePreference,
  saveThemePreference,
  type ThemePreference,
} from './theme';
import type { AuthenticatedUser } from './types';
import { useDashboardPreferences } from './use-dashboard-preferences';

const EMPTY_RESOURCE = { data: null, phase: 'loading', error: null } as const;
const navigation: ReadonlyArray<{
  id: DashboardSectionId;
  label: string;
  description: string;
  icon: IconName;
}> = [
  { id: 'overview', label: 'Overview', description: 'Live host summary', icon: 'overview' },
  { id: 'home', label: 'Home', description: 'Custom dashboard', icon: 'home' },
  { id: 'storage', label: 'Storage', description: 'Disks and files', icon: 'storage' },
  { id: 'network', label: 'Network', description: 'Interfaces and ports', icon: 'network' },
  { id: 'host', label: 'Host', description: 'Services and processes', icon: 'host' },
  { id: 'security', label: 'Security', description: 'Host and Helix protections', icon: 'security' },
  { id: 'terminal', label: 'Terminal', description: 'Direct Linux shell', icon: 'terminal' },
  { id: 'machines', label: 'Machines', description: 'Rack servers and SSH', icon: 'machines' },
  { id: 'servers', label: 'Servers', description: 'Game server instances', icon: 'servers' },
  { id: 'hooks', label: 'Hooks', description: 'Connected services', icon: 'hooks' },
  { id: 'strands', label: 'Strands', description: 'Installable extensions', icon: 'strands' },
  { id: 'globe', label: 'Globe', description: 'World map of connections', icon: 'globe' },
  { id: 'recovery', label: 'Recovery', description: 'Backups, notes and shortcut history', icon: 'backup' },
  { id: 'health', label: 'Health', description: 'Capacity, memory and service health', icon: 'activity' },
  { id: 'activity', label: 'Activity', description: 'Job history and alert rules', icon: 'bell' },
  { id: 'settings', label: 'Settings', description: 'Dashboard and account', icon: 'settings' },
];

function preloadForSection(section: DashboardSectionId, csrfToken: string): (() => void) | undefined {
  if (section === 'storage') return () => { preloadFileManager(); preloadWorkspacePages(); };
  if (section === 'home') return preloadHomeRoute;
  if (section === 'network') return () => { preloadNetworkOperationsRoute(); preloadWorkspacePages(); };
  if (section === 'host') return () => { preloadHostUpdatesRoute(); preloadDockerPanel(); preloadWorkspacePages(); };
  if (section === 'overview') return () => { preloadOverviewRoute(); preloadDockerPanel(); };
  if (section === 'terminal') return preloadTerminalRoute;
  if (section === 'machines') return preloadMachinesRoute;
  if (section === 'servers') return preloadServersRoute;
  if (section === 'hooks') return () => preloadHooksRoute(csrfToken);
  if (section === 'strands') return preloadStrandsRoute;
  if (section === 'globe') return preloadGlobeRoute;
  if (section === 'security') return () => preloadSecurityRoute(csrfToken);
  if (section === 'settings') return preloadSettingsRoute;
  return undefined;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : 'Helix could not complete that request.';
}

function isSessionError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.code === 'csrf_rejected');
}

function useActiveSection(): DashboardSectionId {
  const initial = typeof window === 'undefined' ? '' : window.location.hash;
  const [section, setSection] = useState(() => dashboardSectionForHash(initial));
  useEffect(() => {
    const update = (): void => setSection(dashboardSectionForHash(window.location.hash));
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  return section;
}

function useDashboardResource<T>(
  read: (token: string, signal: AbortSignal) => Promise<T>,
  csrfToken: string,
  onSessionExpired: () => void,
  intervalMs: number | null,
) {
  const [resource, setResource] = useState<Resource<T>>(EMPTY_RESOURCE);
  const enabled = intervalMs !== null;
  const poll = useMemo(() => enabled ? createPoll(
    (signal) => read(csrfToken, signal),
    (data) => setResource({ data, phase: 'ready', error: null }),
    (error) => {
      if (isSessionError(error)) onSessionExpired();
      else setResource((current) => ({
        data: current.data,
        phase: current.data === null ? 'error' : 'stale',
        error: describeError(error),
      }));
    },
    // Keep the last failure visible until a successful retry.
    () => setResource((current) => current.phase === 'ready' ? { ...current, phase: 'refreshing' } : current),
  ) : null, [csrfToken, enabled, onSessionExpired, read]);

  useEffect(() => {
    if (!poll) return;
    void poll.tick();
    return poll.stop;
  }, [poll]);
  useEffect(() => {
    if (poll && intervalMs !== null) return pollWhenVisible(poll.tick, intervalMs);
  }, [poll, intervalMs]);

  return [resource, poll?.refresh] as const;
}

function useDashboardData(
  csrfToken: string,
  onSessionExpired: () => void,
  refreshIntervalMs: RefreshIntervalMs,
  hostIntegrationNeeded: boolean,
): DashboardData {
  // Slow inventory reads should never delay the first server list or its next refresh.
  const [overview, refreshOverview] = useDashboardResource(getSystemOverview, csrfToken, onSessionExpired, refreshIntervalMs);
  const [inventory, refreshInventory] = useDashboardResource(getHostInventory, csrfToken, onSessionExpired, refreshIntervalMs);
  const [servers, refreshServers] = useDashboardResource(getServers, csrfToken, onSessionExpired, refreshIntervalMs);
  const [integration, refreshIntegration] = useDashboardResource(getHostIntegration, csrfToken, onSessionExpired, hostIntegrationNeeded ? 30_000 : null);
  const refresh = useCallback(async (): Promise<void> => {
    await Promise.all([refreshOverview?.(), refreshInventory?.(), refreshServers?.(), refreshIntegration?.()]);
  }, [refreshOverview, refreshInventory, refreshServers, refreshIntegration]);

  return {
    overview,
    inventory,
    servers,
    integration,
    refresh,
    isRefreshing: [overview, inventory, servers, hostIntegrationNeeded ? integration : null]
      .some((item) => item?.phase === 'loading' || item?.phase === 'refreshing'),
    refreshIntervalMs,
  };
}

function HelixBrand() {
  return (
    <div class="helix-brand" aria-label="Helix">
      <img src="/helix-mark.svg" width="42" height="42" alt="" />
      <span>Helix</span>
    </div>
  );
}

export function liveStatus(phases: readonly LoadPhase[]) {
  if (phases.some((phase) => phase === 'stale' || phase === 'error')) return { tone: 'warning', label: 'Update failed' };
  if (phases.includes('loading')) return { tone: 'idle', label: 'Connecting' };
  return { tone: 'good', label: 'Connected' };
}

function Sidebar({
  active,
  status,
  csrfToken,
  order,
  hiddenPages,
  serversEnabled,
  onOrderChange,
  onHiddenPagesChange,
  onServersEnabledChange,
}: {
  active: DashboardSectionId;
  status: ReturnType<typeof liveStatus>;
  csrfToken: string;
  order: readonly PrimaryDashboardSectionId[];
  hiddenPages: readonly PrimaryDashboardSectionId[];
  serversEnabled: boolean;
  onOrderChange: (order: PrimaryDashboardSectionId[]) => void;
  onHiddenPagesChange: (pages: PrimaryDashboardSectionId[]) => void;
  onServersEnabledChange: (enabled: boolean) => void;
}) {
  const [arranging, setArranging] = useState(false);
  const [arrange, setArrange] = useState<NavArrangeApi | null>(null);
  const visibleOrder = visibleDashboardSections(order, hiddenPages, serversEnabled);
  const loadArrange = (): void => {
    if (arrange !== null) return;
    void import('./nav-arrange').then((module) => setArrange(module));
  };
  return (
    <aside class="sidebar">
      <HelixBrand />
      <nav class="sidebar-nav" aria-label="Dashboard">
        <div class="sidebar-nav__head"><span>Workspace</span><button type="button" class={arranging ? 'is-active' : ''} aria-pressed={arranging} onPointerEnter={loadArrange} onFocus={loadArrange} onClick={() => { loadArrange(); setArranging((value) => !value); }}><Icon name={arranging ? 'check' : 'edit'} size={13} /><span>{arranging ? 'Done' : 'Arrange'}</span></button></div>
        <div class="sidebar-nav__primary">
          {visibleOrder.map((section) => {
            const item = navigation.find((entry) => entry.id === section)!;
            const visibleIndex = visibleOrder.indexOf(section);
            return (
              <div class={`nav-item-wrap${arranging ? ' is-arranging' : ''}`} key={item.id}>
                <a href={`#${item.id}`} class={`nav-item${active === item.id ? ' is-active' : ''}`} aria-current={active === item.id ? 'page' : undefined} title={item.description} onPointerEnter={preloadForSection(item.id, csrfToken)} onFocus={preloadForSection(item.id, csrfToken)}>
                  <Icon name={item.icon} size={19} /><span>{item.label}</span>
                </a>
                {arranging && arrange !== null && (
                  <arrange.NavOrderButtons
                    label={item.label}
                    section={section}
                    visibleIndex={visibleIndex}
                    visibleCount={visibleOrder.length}
                    order={order}
                    hiddenPages={hiddenPages}
                    serversEnabled={serversEnabled}
                    onOrderChange={onOrderChange}
                    onHide={(page) => arrange.hideArrangedPage(hiddenPages, page, serversEnabled, order, active, onHiddenPagesChange, onServersEnabledChange)}
                  />
                )}
              </div>
            );
          })}
        </div>
        {arranging && arrange !== null && (
          <arrange.NavAddCatalog
            order={order}
            hiddenPages={hiddenPages}
            serversEnabled={serversEnabled}
            pages={navigation}
            onAdd={(page) => arrange.addArrangedPage(hiddenPages, page, onHiddenPagesChange, onServersEnabledChange)}
          />
        )}
        <a href="#recovery" class={`nav-item nav-item--settings${active === 'recovery' ? ' is-active' : ''}`} aria-current={active === 'recovery' ? 'page' : undefined} title="Backups and Home history"><Icon name="backup" size={19} /><span>Recovery</span></a>
        <a href="#settings" class={`nav-item${active === 'settings' ? ' is-active' : ''}`} aria-current={active === 'settings' ? 'page' : undefined} title="Dashboard and account settings" onPointerEnter={preloadForSection('settings', csrfToken)} onFocus={preloadForSection('settings', csrfToken)}><Icon name="settings" size={19} /><span>Settings</span></a>
      </nav>
      <div class="sidebar-foot">
        <span class={`status-dot status-dot--${status.tone}`} />
        <span role="status">{status.label}</span>
        <a class="sidebar-help" href="https://github.com/Riqqqque/Helix/wiki" target="_blank" rel="noreferrer">Help</a>
      </div>
    </aside>
  );
}

function MobileNav({
  active,
  csrfToken,
  order,
  hiddenPages,
  serversEnabled,
}: {
  active: DashboardSectionId;
  csrfToken: string;
  order: readonly PrimaryDashboardSectionId[];
  hiddenPages: readonly PrimaryDashboardSectionId[];
  serversEnabled: boolean;
}) {
  const visible = visibleDashboardSections(order, hiddenPages, serversEnabled);
  const items = [...visible, 'recovery' as const, 'settings' as const].map((id) => navigation.find((entry) => entry.id === id)!);
  return (
    <nav class="mobile-nav" aria-label="Dashboard">
      {items.map((item) => (
        <a
          key={item.id}
          href={`#${item.id}`}
          class={active === item.id ? 'is-active' : ''}
          aria-current={active === item.id ? 'page' : undefined}
          onPointerEnter={preloadForSection(item.id, csrfToken)}
          onFocus={preloadForSection(item.id, csrfToken)}
        >
          <Icon name={item.icon} size={18} />
          <span>{item.label}</span>
        </a>
      ))}
    </nav>
  );
}

function useTopbarMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: Event): void => {
      if (event.target instanceof Node && !ref.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      ref.current?.querySelector('button')?.focus();
    };
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('focusin', closeOutside, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('focusin', closeOutside, true);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return { open, setOpen, ref };
}

function ThemeMenu({ theme, onChange }: { theme: ThemePreference; onChange: (theme: ThemePreference) => void }) {
  const { open, setOpen, ref } = useTopbarMenu();
  const setPreference = (next: ThemePreference): void => {
    onChange(next);
    setOpen(false);
  };
  const labelForTheme = (option: ThemePreference): string => {
    if (option === 'system') return 'Use device setting';
    if (option === 'oled') return 'OLED';
    return option[0]!.toUpperCase() + option.slice(1);
  };
  return (
    <div class="menu-wrap" ref={ref}>
      <button class="icon-button" type="button" onClick={() => setOpen(!open)} aria-label="Change theme" aria-expanded={open}>
        <Icon name={theme === 'light' ? 'sun' : 'moon'} />
      </button>
      {open && (
        <div class="pop-menu pop-menu--theme">
          <strong>Theme</strong>
          {(['system', 'midnight', 'oled', 'light'] as const).map((option) => (
            <button key={option} type="button" aria-pressed={theme === option} onClick={() => setPreference(option)}>
              <span>{labelForTheme(option)}</span>
              {theme === option && <Icon name="check" size={15} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function AccountMenu({ user, onLogout }: { user: AuthenticatedUser; onLogout: () => Promise<void> }) {
  const { open, setOpen, ref } = useTopbarMenu();
  const [busy, setBusy] = useState(false);
  return (
    <div class="menu-wrap" ref={ref}>
      <button class="account-button" type="button" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span class="account-name">{user.displayName}</span>
        <Icon name="chevron" size={14} />
      </button>
      {open && (
        <div class="pop-menu pop-menu--account">
          <div class="account-detail">
            <strong>{user.displayName}</strong>
            <span>@{user.loginName}</span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onLogout().finally(() => setBusy(false));
            }}
          >
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}

function useOperations(userId: string): ResumableOperation[] {
  const [operations, setOperations] = useState<ResumableOperation[]>([]);
  useEffect(() => {
    const sync = (): void => setOperations(readResumableOperations());
    const onStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key === operationStorageKey(userId)) sync();
    };
    sync();
    window.addEventListener(OPERATION_CONTINUITY_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(OPERATION_CONTINUITY_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, [userId]);
  return operations;
}

function NotificationsMenu({
  items,
  operations,
}: {
  items: ReadonlyArray<{ id: string; title: string; body: string; href: string }>;
  operations: ResumableOperation[];
}) {
  const { open, setOpen, ref } = useTopbarMenu();
  const [, setTick] = useState(0);
  const visible = items.filter((item) => !isDismissed(item.id));
  const count = visible.length + operations.length;
  useEffect(() => {
    const refresh = (): void => setTick((value) => value + 1);
    window.addEventListener(DISMISSALS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(DISMISSALS_CHANGED_EVENT, refresh);
  }, []);
  return (
    <div class="notifications-wrap" ref={ref}>
      <button
        class="icon-button"
        type="button"
        aria-expanded={open}
        aria-label={count === 0 ? 'Notifications' : `${count} notifications`}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="bell" />
      </button>
      {open && (
        <div class="notifications-menu" role="dialog" aria-label="Notifications">
          <h2>Notifications</h2>
          <a href="#activity" onClick={() => setOpen(false)}>All jobs and alert rules</a>
          {count === 0 ? <p>No notices right now.</p> : visible.map((item) => (
            <div class="notifications-item" key={item.id}>
              <div>
                <strong>{item.title}</strong>
                <span>{item.body}</span>
                <a href={item.href} onClick={() => setOpen(false)}>Open</a>
              </div>
              <button class="icon-button" type="button" aria-label={`Dismiss ${item.title}`} onClick={() => { dismissNotice(item.id); setTick((value) => value + 1); }}>
                <Icon name="close" size={14} />
              </button>
            </div>
          ))}
          {operations.map(operation => <OperationItem key={operation.id} operation={operation} history />)}
        </div>
      )}
    </div>
  );
}

export function switchResults(pages: readonly DashboardSectionId[], servers: readonly ManagedServer[], query: string) {
  const results = [...pages, 'health' as const, 'activity' as const, 'recovery' as const, 'settings' as const].map((id) => {
    const page = navigation.find((item) => item.id === id)!;
    return { href: '#' + id, label: page.label, detail: page.description, icon: page.icon };
  });
  const term = query.trim().toLowerCase();
  const terms = term.split(/\s+/u);
  if (pages.includes('servers')) {
    const excluded = new Set([...readHiddenImportedServers(), ...readForgottenImportedServers()]);
    for (const server of servers) {
      if (excluded.has(server.id)) continue;
      const href = serverDetailHash(server.id);
      results.push({ href, label: server.name, detail: server.software, icon: 'servers' });
      if (server.manager !== 'helix' || !term) continue;
      for (const tool of serverTools) {
        const action = tool === 'console' && server.kind === 'minecraft' ? 'Crash Doctor'
          : tool === 'advanced' && server.kind === 'minecraft' ? 'Test a clone' : '';
        if (terms.some(word => tool.includes(word) || action.toLowerCase().includes(word))) results.push({
          href: href + '?tab=' + tool, label: tool[0]!.toUpperCase() + tool.slice(1) + ' · ' + server.name,
          detail: action || server.software, icon: 'servers',
        });
      }
    }
  }
  return results.filter((item) => terms.every(word => (item.label + ' ' + item.detail).toLowerCase().includes(word)))
    .sort((a, b) => Number(b.label.toLowerCase().startsWith(term)) - Number(a.label.toLowerCase().startsWith(term)));
}

function QuickSwitch({ pages, servers, homes, close }: {
  homes: HomeTemplate[];
  pages: readonly DashboardSectionId[];
  servers: readonly ManagedServer[];
  close: () => void;
}) {
  const [query, setQuery] = useState('');
  const results = switchResults(pages, servers, query);
  const saved = useMemo(() => pages.includes('home') ? searchHomes(homes, query) : [], [homes, pages, query]);
  return (
    <Dialog title="Quick switch" onClose={close}>
      <input class="switch-search" data-modal-autofocus type="search" placeholder="Pages, servers, shortcuts and notes" aria-label="Search Helix" autoComplete="off" spellcheck={false}
        value={query} onInput={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.isComposing && results[0]) {
            event.preventDefault();
            window.location.hash = results[0].href;
            close();
          }
        }} />
      <div class="switch-results">
        {results.map((item) => <a key={item.href} href={item.href} onClick={close}>
          <Icon name={item.icon} size={18} /><span>{item.label}</span><small>{item.detail}</small>
        </a>)}
        {saved.map(item => item.url ?
          <a key={item.id} href={item.url} target="_blank" rel="noopener noreferrer" onClick={close}>
            <Icon name="home" size={18} /><span>{item.label}</span><small>{item.home} · Shortcut</small>
          </a> : <details key={item.id}><summary>{item.label} <small>{item.home} · Note</small></summary>
            <p>{item.note || 'Empty page'}</p></details>)}
        {!results.length && !saved.length && <span role="status">No matches</span>}
      </div>
    </Dialog>
  );
}

function Topbar({
  openSwitch,
  section,
  hostname,
  refreshedAt,
  user,
  notices,
  operations,
  onRefresh,
  onLogout,
  theme,
  onThemeChange,
}: {
  openSwitch: () => void;
  section: DashboardSectionId;
  hostname: string;
  refreshedAt: number | null;
  user: AuthenticatedUser;
  operations: ResumableOperation[];
  notices: ReadonlyArray<{ id: string; title: string; body: string; href: string }>;
  onRefresh: () => Promise<void>;
  onLogout: () => Promise<void>;
  theme: ThemePreference;
  onThemeChange: (theme: ThemePreference) => void;
}) {
  const item = navigation.find((entry) => entry.id === section) ?? navigation[0]!;
  const [manualRefresh, setManualRefresh] = useState(false);
  const refreshNow = async (): Promise<void> => {
    if (manualRefresh) return;
    setManualRefresh(true);
    try {
      await onRefresh();
    } finally {
      setManualRefresh(false);
    }
  };
  return (
    <header class="topbar">
      <div class="topbar-title">
        <span>{hostname}</span>
        <Icon name="chevron" size={13} />
        <strong>{item.label}</strong>
      </div>
      <div class="topbar-actions">
        {refreshedAt !== null && <span class="last-update">Updated {new Date(refreshedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>}
        <button type="button" class="icon-button quick-switch" onClick={openSwitch} aria-label="Quick switch" aria-haspopup="dialog" aria-keyshortcuts="Control+k Meta+k">
          <Icon name="search" size={17} /><span>Quick switch</span><kbd>Ctrl K</kbd>
        </button>
        <NotificationsMenu key={user.id} operations={operations} items={notices} />
        <button class="icon-button" type="button" disabled={manualRefresh} onClick={() => void refreshNow()} aria-label="Refresh dashboard" aria-busy={manualRefresh}>
          <Icon name="refresh" />
        </button>
        <ThemeMenu theme={theme} onChange={onThemeChange} />
        <AccountMenu user={user} onLogout={onLogout} />
      </div>
    </header>
  );
}

export interface DashboardProps {
  user: AuthenticatedUser;
  csrfToken: string;
  onSessionExpired: () => void;
  onAccountUpdated: () => void;
  onLogout: () => Promise<void>;
}

function ServersModuleDisabled({ onEnable }: { onEnable: () => void }) {
  return (
    <div class="page page--servers-disabled">
      <PageHead title="Servers" detail="This Helix does not show the game-server dashboard yet." />
      <section class="surface servers-disabled-card">
        <Icon name="servers" size={28} />
        <strong>Game servers are turned off</strong>
        <p>
          Existing Minecraft, V Rising, and imported servers keep running. Turn this on to create, start, stop, and manage them from Helix.
        </p>
        <button class="button button--primary" type="button" onClick={onEnable}>
          Enable Servers
        </button>
        <small>You can also do this later from Settings.</small>
      </section>
    </div>
  );
}

function OperationItem({ operation, history = false }: { operation: ResumableOperation; history?: boolean }) {
  const active = operation.status === 'queued' || operation.status === 'running';
  return (
    <div class={`operation-continuity__item operation-continuity__item--${operation.status}`}>
      <div>
        <strong>{operation.label} · {operation.status}</strong>
        {history && <small>{new Date(operation.createdAtUnixMs).toLocaleString()}</small>}
        <span><StageText text={operation.stage} /></span>
        {active && <JobMeter job={operation} label={operation.label} />}
        {operation.error !== null && <OperationError message={operation.error} />}
      </div>
      {(!history || !active) && (
        <button class="icon-button" type="button"
          aria-label={history ? `Remove ${operation.label} from notifications` : `Dismiss ${operation.label}`}
          onClick={() => history ? forgetResumableOperation(operation.id) : dismissOperationNotice(operation.id)}>
          <Icon name="close" size={14} />
        </button>
      )}
    </div>
  );
}

function OperationContinuity({
  operations,
  csrfToken,
  onRefresh,
  onSessionExpired,
}: {
  operations: ResumableOperation[];
  csrfToken: string;
  onRefresh: () => Promise<void>;
  onSessionExpired: () => void;
}) {
  const [trackingError, setTrackingError] = useState<{ id: string; message: string } | null>(null);
  const [tick, setTick] = useState(0);
  const visible = visibleOperationNotices(operations);
  const nextExpiry = Math.min(...visible.map(item => item.noticeUntilUnixMs));
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = window.setTimeout(() => setTick(value => value + 1), Math.max(0, nextExpiry - Date.now()));
    return () => window.clearTimeout(timer);
  }, [nextExpiry, tick]);

  const activeIds = operations
    .filter((item) => item.status === 'queued' || item.status === 'running')
    .map((item) => item.id)
    .join(',');

  useEffect(() => {
    if (activeIds.length === 0) return;
    const controller = new AbortController();
    let inFlight = false;
    const poll = (): void => {
      if (inFlight) return;
      inFlight = true;
      const ids = activeIds.split(',');
      void Promise.allSettled(ids.map((id) => getJob(id, csrfToken, controller.signal))).then((results) => {
        if (controller.signal.aborted) return;
        let shouldRefresh = false;
        let firstError: { id: string; message: string } | null = null;
        for (const [index, result] of results.entries()) {
          const id = ids[index];
          if (!id) continue;
          if (result.status === 'fulfilled') {
            updateResumableOperation(result.value);
            if (result.value.status === 'complete' || result.value.status === 'failed') shouldRefresh = true;
          } else if (isSessionError(result.reason)) {
            onSessionExpired();
            return;
          } else if (result.reason instanceof ApiError && (result.reason.status === 404 ||
            (result.reason.status === 400 && /does not exist|invalid job|job id/i.test(result.reason.message)))) {
            markOperationUnavailable(id);
            shouldRefresh = true;
          } else if (firstError === null) {
            firstError = { id, message: describeError(result.reason) };
          }
        }
        setTrackingError(firstError);
        if (shouldRefresh) void onRefresh();
      }).finally(() => { inFlight = false; });
    };
    const stopPolling = pollWhenVisible(poll, 1_000);
    return () => {
      stopPolling();
      controller.abort();
    };
  }, [activeIds, csrfToken, onRefresh, onSessionExpired]);

  if (visible.length === 0) return null;
  return (
    <aside class="operation-continuity" aria-label="Background operations" aria-live="polite">
      <div class="operation-continuity__head">
        <span><Icon name="performance" size={16} /><strong>Background activity</strong></span>
        <small>Also in Notifications</small>
      </div>
      {visible.map(operation => <OperationItem key={operation.id} operation={operation} />)}
      {trackingError !== null && visible.some(item => item.id === trackingError.id && (item.status === 'queued' || item.status === 'running')) &&
        <small class="operation-continuity__error">Status check delayed. {trackingError.message} Helix will check again without repeating the action.</small>}
    </aside>
  );
}

export function Dashboard({ user, csrfToken, onSessionExpired, onAccountUpdated, onLogout }: DashboardProps) {
  useLayoutEffect(() => bindOperationJournal(user.id), [user.id]);
  const active = useActiveSection();
  const [theme, setTheme] = useState<ThemePreference>(readThemePreference);
  const dashboardPreferences = useDashboardPreferences(csrfToken, onSessionExpired);
  const { navigationOrder, hiddenPages, metricsRefreshMs: refreshIntervalMs, serversEnabled } = dashboardPreferences;
  const hostIntegrationNeeded = active === 'overview' || active === 'settings' || active === 'health';
  const data = useDashboardData(csrfToken, onSessionExpired, refreshIntervalMs, hostIntegrationNeeded);
  const history = useHealthHistory(user.id, data);
  const jobs = useOperations(user.id);
  const watches = useWatches(user.id, data, jobs);
  useEffect(() => {
    preloadForSection(active, csrfToken)?.();
  }, [active, csrfToken]);
  useEffect(() => {
    applyDashboardColors(dashboardPreferences.colors);
  }, [dashboardPreferences.colors]);
  const refreshedAt = Math.max(data.overview.data?.collectedAtUnixMs ?? 0, data.inventory.data?.collectedAtUnixMs ?? 0, data.integration.data?.collectedAtUnixMs ?? 0) || null;
  const hostname = data.overview.data?.hostname ?? 'Server';

  useEffect(() => {
    saveThemePreference(theme);
    const colorPreference = window.matchMedia('(prefers-color-scheme: light)');
    const apply = (): void => { applyThemePreference(theme, colorPreference.matches); };
    apply();
    if (theme === 'system') colorPreference.addEventListener('change', apply);
    return () => colorPreference.removeEventListener('change', apply);
  }, [theme]);

  const changeNavigationOrder = (next: PrimaryDashboardSectionId[]): void => {
    dashboardPreferences.setNavigationOrder(next);
  };
  const changeRefreshInterval = (next: RefreshIntervalMs): void => {
    dashboardPreferences.setMetricsRefreshMs(next);
  };

  const [homeFocus, setHomeFocus] = useState(readHomeFocus);
  const homeFocused = active === 'home' && homeFocus;
  const themeLabel = theme === 'system' ? 'System' : theme === 'midnight' ? 'Midnight' : theme === 'oled' ? 'OLED' : 'Light';
  const toggleHomeFocus = (): void => {
    setHomeFocus((current) => {
      const next = !current;
      saveHomeFocus(next);
      return next;
    });
  };

  const notices = watches.notices.concat((data.inventory.data?.mounts ?? [])
    .filter((mount) => mount.usePercent >= 90)
    .map((mount) => ({
      id: `capacity:${mount.target}`,
      title: `${mount.target} is ${formatPercent(mount.usePercent)} full`,
      body: `${formatBytes(mount.availableBytes)} remains on ${mount.source}.`,
      href: '#storage',
    })));

  const [switchOpen, setSwitchOpen] = useState(false);
  useEffect(() => {
    if (active === 'terminal' || homeFocused) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.shiftKey ||
          !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
      if (document.querySelector('[aria-modal="true"],dialog[open]') ||
          (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable],.xterm'))) return;
      event.preventDefault();
      setSwitchOpen(true);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [active, homeFocused]);

  return (
    <>
      {switchOpen && <QuickSwitch pages={visibleDashboardSections(navigationOrder, hiddenPages, serversEnabled)} homes={dashboardPreferences.homeTemplates} servers={data.servers.data ?? []} close={() => setSwitchOpen(false)} />}
      <a class="skip-link" href="#main-content" onClick={(event) => {
        event.preventDefault();
        document.getElementById('main-content')?.focus();
      }}>Skip to content</a>
      <div class={`dashboard-shell${homeFocused ? ' is-home-focus' : ''}`}>
        <Sidebar active={active} status={liveStatus([data.overview.phase, data.inventory.phase, data.servers.phase])} csrfToken={csrfToken} order={navigationOrder} hiddenPages={hiddenPages} serversEnabled={serversEnabled} onOrderChange={changeNavigationOrder} onHiddenPagesChange={dashboardPreferences.setHiddenPages} onServersEnabledChange={dashboardPreferences.setServersEnabled} />
        <div class="dashboard-workspace">
          <Topbar openSwitch={() => setSwitchOpen(true)} section={active} hostname={hostname} refreshedAt={refreshedAt} user={user} operations={jobs} notices={notices} onRefresh={data.refresh} onLogout={onLogout} theme={theme} onThemeChange={setTheme} />
          <MobileNav active={active} csrfToken={csrfToken} order={navigationOrder} hiddenPages={hiddenPages} serversEnabled={serversEnabled} />
          <main id="main-content" tabIndex={-1}>
            <FileTransferStatus key={user.id} csrfToken={csrfToken} onSessionExpired={onSessionExpired} />
            {active === 'activity' && <ActivityRoute data={data} jobs={jobs} watches={watches} />}
            {active === 'health' && <HealthRoute csrfToken={csrfToken} data={data} history={history} />}
            {active === 'recovery' && <RecoveryRoute key={user.id} preferences={dashboardPreferences} serversEnabled={serversEnabled} servers={data.servers} csrfToken={csrfToken} capabilities={user.capabilities} onSessionExpired={onSessionExpired} />}
            {active === 'overview' && <OverviewRoute data={data} themeLabel={themeLabel} csrfToken={csrfToken} canManageDocker={user.capabilities.includes('system.settings.write')} onSessionExpired={onSessionExpired} />}
            {active === 'home' && <HomeRoute serversEnabled={serversEnabled} serversPhase={data.servers.phase} overviewPhase={data.overview.phase} inventoryPhase={data.inventory.phase} overview={data.overview.data} inventory={data.inventory.data} servers={data.servers.data ?? []} displayName={user.displayName} templates={dashboardPreferences.homeTemplates} activeHomeId={dashboardPreferences.activeHomeId} syncStatus={dashboardPreferences.syncStatus} onHomeChange={dashboardPreferences.setHomeState} csrfToken={csrfToken} homeFocus={homeFocused} onHomeFocusToggle={toggleHomeFocus} canManageDocker={user.capabilities.includes('system.settings.write')} onSessionExpired={onSessionExpired} />}
            {active === 'storage' && <StoragePageRoute data={data} csrfToken={csrfToken} onSessionExpired={onSessionExpired} />}
            {active === 'network' && <NetworkPageRoute data={data} csrfToken={csrfToken} canManageFirewall={user.capabilities.includes('network.firewall.write')} onSessionExpired={onSessionExpired} />}
            {active === 'host' && <HostPageRoute data={data} csrfToken={csrfToken} canManageDocker={user.capabilities.includes('system.settings.write')} canPower={user.capabilities.includes('system.power')} onSessionExpired={onSessionExpired} />}
            {active === 'security' && <SecurityRoute csrfToken={csrfToken} canManage={user.capabilities.includes('system.settings.write')} themeLabel={themeLabel} helixVersion={data.overview.data?.helixVersion ?? null} onSessionExpired={onSessionExpired} />}
            {active === 'terminal' && <TerminalRoute csrfToken={csrfToken} canOpen={user.capabilities.includes('terminal.open')} onSessionExpired={onSessionExpired} />}
            {active === 'machines' && <MachinesRoute csrfToken={csrfToken} canView={user.capabilities.includes('machines.view')} canManage={user.capabilities.includes('machines.manage')} onSessionExpired={onSessionExpired} />}
            {active === 'servers' && (serversEnabled ? <ServersRoute data={data} csrfToken={csrfToken} canManageServers={user.capabilities.includes('games.manage')} canManageBackups={user.capabilities.includes('games.backups.manage')} canManageNetwork={user.capabilities.includes('network.firewall.write')} onSessionExpired={onSessionExpired} /> : <ServersModuleDisabled onEnable={() => dashboardPreferences.setServersEnabled(true)} />)}
            {active === 'hooks' && <HooksRoute csrfToken={csrfToken} canManage={user.capabilities.includes('system.settings.write')} onSessionExpired={onSessionExpired} />}
            {active === 'strands' && <StrandsRoute csrfToken={csrfToken} canManage={user.capabilities.includes('system.settings.write')} onSessionExpired={onSessionExpired} />}
            {active === 'globe' && <GlobeRoute csrfToken={csrfToken} onSessionExpired={onSessionExpired} />}
            {active === 'settings' && <SettingsRoute user={user} csrfToken={csrfToken} theme={theme} refreshIntervalMs={refreshIntervalMs} navigationOrder={navigationOrder} hiddenPages={hiddenPages} colors={dashboardPreferences.colors} serversEnabled={serversEnabled} preferenceSyncStatus={dashboardPreferences.syncStatus} hostIntegration={data.integration} servers={data.servers.data ?? []} onThemeChange={setTheme} onRefreshIntervalChange={changeRefreshInterval} onNavigationOrderChange={changeNavigationOrder} onHiddenPagesChange={dashboardPreferences.setHiddenPages} onColorsChange={dashboardPreferences.setColors} onServersEnabledChange={dashboardPreferences.setServersEnabled} onAccountUpdated={onAccountUpdated} onHostIntegrationRefresh={data.refresh} />}
          </main>
        </div>
      </div>
      <OperationContinuity key={user.id} operations={jobs} csrfToken={csrfToken} onRefresh={data.refresh} onSessionExpired={onSessionExpired} />
    </>
  );
}

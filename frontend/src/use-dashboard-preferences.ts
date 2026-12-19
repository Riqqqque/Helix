import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { ApiError } from './api';
import {
  defaultDashboardColors,
  defaultHiddenPages,
  isFactoryRefreshInterval,
  primaryDashboardSections,
  readDashboardColors,
  readHiddenPages,
  readNavigationOrder,
  readRefreshInterval,
  saveDashboardColors,
  saveHiddenPages,
  saveNavigationOrder,
  saveRefreshInterval,
  saveServersEnabled,
  readServersEnabled,
  type DashboardColors,
  type PrimaryDashboardSectionId,
  type RefreshIntervalMs,
} from './dashboard-preferences';
import {
  defaultHomeTemplates,
  defaultHomeWidgets,
  MAX_HOME_TEMPLATES,
  MAX_TOTAL_WIDGETS,
  normalizeHomeTemplates,
  readActiveHomeId,
  readHomeTemplates,
  saveActiveHomeId,
  saveHomeTemplates,
  saveHomeWidgets,
  type HomeTemplate,
  type HomeWidget,
} from './home-layout';
import {
  getDashboardPreferences,
  normalizeDashboardPreferences,
  putDashboardPreferences,
  type DashboardPreferences,
} from './preferences-api';

export type PreferenceSyncStatus = 'loading' | 'synced' | 'saving' | 'local' | 'conflict';
type PreferenceKey = keyof DashboardPreferences;

interface DashboardPreferenceState extends DashboardPreferences {
  syncStatus: PreferenceSyncStatus;
  revision: number | null;
  restoreHomes: (revision: number, homes: HomeTemplate[]) => Promise<void>;
  setNavigationOrder: (value: PrimaryDashboardSectionId[]) => void;
  setMetricsRefreshMs: (value: RefreshIntervalMs) => void;
  setHomeWidgets: (value: HomeWidget[]) => void;
  setHomeTemplates: (value: HomeTemplate[]) => void;
  setActiveHomeId: (value: string) => void;
  setHomeState: (templates: HomeTemplate[], activeHomeId: string) => void;
  setColors: (value: DashboardColors) => void;
  setServersEnabled: (value: boolean) => void;
  setHiddenPages: (value: PrimaryDashboardSectionId[]) => void;
}

const SAVE_DEBOUNCE_MS = 700;
const RETRY_DELAY_MS = 30_000;
const MAX_PREFERENCE_BYTES = 65_536;

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function shouldMigrateLocalPreferences(
  remoteRevision: number,
  preferences: DashboardPreferences,
): boolean {
  if (remoteRevision !== 0) return false;
  return (
    !sameValue(preferences.navigationOrder, primaryDashboardSections) ||
    !isFactoryRefreshInterval(preferences.metricsRefreshMs) ||
    !sameValue(preferences.homeWidgets, defaultHomeWidgets) ||
    !sameValue(preferences.homeTemplates, defaultHomeTemplates) ||
    preferences.activeHomeId !== defaultHomeTemplates[0]?.id ||
    !sameValue(preferences.colors, defaultDashboardColors) ||
    preferences.serversEnabled !== true ||
    !sameValue(preferences.hiddenPages, defaultHiddenPages)
  );
}

function cachePreferences(preferences: DashboardPreferences): void {
  saveNavigationOrder(preferences.navigationOrder);
  saveRefreshInterval(preferences.metricsRefreshMs);
  saveHomeWidgets(preferences.homeWidgets);
  saveHomeTemplates(preferences.homeTemplates);
  saveActiveHomeId(preferences.activeHomeId, preferences.homeTemplates);
  saveDashboardColors(preferences.colors);
  saveServersEnabled(preferences.serversEnabled);
  saveHiddenPages(preferences.hiddenPages);
}

export function mergePreferenceChanges(
  remote: DashboardPreferences,
  local: DashboardPreferences,
  dirty: ReadonlySet<PreferenceKey>,
): DashboardPreferences {
  const homeDirty = dirty.has('homeWidgets') || dirty.has('homeTemplates');
  const homeTemplates = homeDirty ? local.homeTemplates : remote.homeTemplates;
  const activeId = homeDirty || dirty.has('activeHomeId') ? local.activeHomeId : remote.activeHomeId;
  const active = homeTemplates.find(({ id }) => id === activeId) ?? homeTemplates[0]!;
  return {
    navigationOrder: dirty.has('navigationOrder') ? local.navigationOrder : remote.navigationOrder,
    metricsRefreshMs: dirty.has('metricsRefreshMs') ? local.metricsRefreshMs : remote.metricsRefreshMs,
    homeWidgets: active.widgets,
    homeTemplates,
    activeHomeId: active.id,
    colors: dirty.has('colors') ? local.colors : remote.colors,
    serversEnabled: dirty.has('serversEnabled') ? local.serversEnabled : remote.serversEnabled,
    hiddenPages: dirty.has('hiddenPages') ? local.hiddenPages : remote.hiddenPages,
  };
}

// Only overwrite a Home if it still matches the copy that was edited. Older
// browser drafts have no base, so protect every differing server copy.
export function rebasePreferenceChanges(
  remote: DashboardPreferences,
  local: DashboardPreferences,
  dirty: ReadonlySet<PreferenceKey>,
  base: readonly HomeTemplate[] | null,
): DashboardPreferences | null {
  const merged = mergePreferenceChanges(remote, local, dirty);
  if (!dirty.has('homeTemplates') && !dirty.has('homeWidgets')) return merged;

  const templates = [...remote.homeTemplates];
  for (const original of base ?? []) {
    const index = templates.findIndex(({ id }) => id === original.id);
    if (index >= 0 && !local.homeTemplates.some(({ id }) => id === original.id)
      && sameValue(templates[index], original)) {
      templates.splice(index, 1);
    }
  }
  let selectedId = local.activeHomeId;
  const ids = new Set([...remote.homeTemplates, ...local.homeTemplates].map(({ id }) => id));
  for (const draft of local.homeTemplates) {
    const original = base?.find(({ id }) => id === draft.id);
    const index = templates.findIndex(({ id }) => id === draft.id);
    if (sameValue(draft, original) || sameValue(draft, templates[index])) continue;
    if (index < 0) {
      templates.push(draft);
    } else if (sameValue(templates[index], original)) {
      templates[index] = draft;
    } else {
      let suffix = 1;
      while (ids.has(`home-recovered-${suffix}`)) suffix += 1;
      const id = `home-recovered-${suffix}`;
      ids.add(id);
      templates.push({ ...draft, id, name: Array.from(`Recovered ${draft.name}`).slice(0, 48).join('').trim() });
      if (draft.id === selectedId) selectedId = id;
    }
  }
  const active = templates.find(({ id }) => id === selectedId) ?? templates[0];
  if (!active || templates.length > MAX_HOME_TEMPLATES
    || templates.reduce((total, home) => total + home.widgets.length, 0) > MAX_TOTAL_WIDGETS) return null;
  const next = { ...merged, homeTemplates: templates, activeHomeId: active.id, homeWidgets: active.widgets };
  return new TextEncoder().encode(JSON.stringify(next)).length > MAX_PREFERENCE_BYTES ? null : next;
}

const UNSYNCED_STORAGE_KEY = 'helix.dashboard.unsynced';
const dashboardPreferenceKeys: readonly PreferenceKey[] = [
  'navigationOrder',
  'metricsRefreshMs',
  'homeWidgets',
  'homeTemplates',
  'activeHomeId',
  'colors',
  'serversEnabled',
  'hiddenPages',
];

export interface UnsyncedDashboardPreferences {
  dirty: PreferenceKey[];
  preferences: DashboardPreferences;
  baseTemplates: HomeTemplate[] | null;
}

function parseUnsyncedDirty(value: unknown): PreferenceKey[] {
  if (!Array.isArray(value)) return [];
  const allowed = new Set<string>(dashboardPreferenceKeys);
  const dirty: PreferenceKey[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !allowed.has(item) || dirty.includes(item as PreferenceKey)) continue;
    dirty.push(item as PreferenceKey);
  }
  return dirty;
}

export function readUnsyncedDashboardPreferences(): UnsyncedDashboardPreferences | null {
  try {
    const raw = globalThis.localStorage?.getItem(UNSYNCED_STORAGE_KEY);
    if (raw === null || raw === undefined || raw.length === 0) return null;
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const dirty = parseUnsyncedDirty(record.dirty);
    if (dirty.length === 0) return null;
    if (typeof record.preferences !== 'object' || record.preferences === null || Array.isArray(record.preferences)) {
      return null;
    }
    return {
      dirty,
      preferences: normalizeDashboardPreferences(record.preferences as DashboardPreferences),
      baseTemplates: Array.isArray(record.baseTemplates) && record.baseTemplates.length > 0
        ? normalizeHomeTemplates(record.baseTemplates) : null,
    };
  } catch {
    return null;
  }
}

export function writeUnsyncedDashboardPreferences(
  dirty: ReadonlySet<PreferenceKey>,
  preferences: DashboardPreferences,
  baseTemplates: readonly HomeTemplate[] | null = null,
): string | null {
  try {
    if (dirty.size === 0) {
      globalThis.localStorage?.removeItem(UNSYNCED_STORAGE_KEY);
      return null;
    }
    const draft = JSON.stringify({
      dirty: dashboardPreferenceKeys.filter((key) => dirty.has(key)),
      preferences: normalizeDashboardPreferences(preferences),
      baseTemplates: dirty.has('homeTemplates') || dirty.has('homeWidgets') ? baseTemplates : null,
    });
    globalThis.localStorage?.setItem(UNSYNCED_STORAGE_KEY, draft);
    return draft;
  } catch {
    // Browser storage is a convenience; the in-memory copy still applies.
    return null;
  }
}

export function clearUnsyncedDashboardPreferences(expected?: string): void {
  try {
    if (expected !== undefined && globalThis.localStorage?.getItem(UNSYNCED_STORAGE_KEY) !== expected) return;
    globalThis.localStorage?.removeItem(UNSYNCED_STORAGE_KEY);
  } catch {
    // Ignoring storage failures keeps the dashboard usable.
  }
}

function readStoredDashboardPreferences(): DashboardPreferences {
  const homeTemplates = readHomeTemplates();
  const activeHomeId = readActiveHomeId(homeTemplates);
  return {
    navigationOrder: readNavigationOrder(),
    metricsRefreshMs: readRefreshInterval(),
    homeTemplates,
    activeHomeId,
    homeWidgets: homeTemplates.find((template) => template.id === activeHomeId)?.widgets ?? [],
    colors: readDashboardColors(),
    serversEnabled: readServersEnabled(),
    hiddenPages: readHiddenPages(),
  };
}

export function useDashboardPreferences(
  csrfToken: string,
  onSessionExpired: () => void,
): DashboardPreferenceState {
  const [startup] = useState(readUnsyncedDashboardPreferences);
  const [preferences, setPreferences] = useState<DashboardPreferences>(
    () => startup?.preferences ?? readStoredDashboardPreferences(),
  );
  const [syncStatus, setSyncStatus] = useState<PreferenceSyncStatus>('loading');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [syncTick, setSyncTick] = useState(0);
  const stateRef = useRef(preferences);
  const lastDraftRef = useRef<string | null>(null);
  const baseTemplatesRef = useRef(startup ? startup.baseTemplates : preferences.homeTemplates);
  const conflictRef = useRef(false);
  const revisionRef = useRef<number | null>(null);
  const initializedRef = useRef(false);
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const dirtyRef = useRef(new Set<PreferenceKey>(startup?.dirty));
  const generationsRef = useRef<Record<PreferenceKey, number>>({
    navigationOrder: 0,
    metricsRefreshMs: 0,
    homeWidgets: 0,
    homeTemplates: 0,
    activeHomeId: 0,
    colors: 0,
    serversEnabled: 0,
    hiddenPages: 0,
  });
  const retryTimerRef = useRef<number | null>(null);

  const commitLocal = useCallback((next: DashboardPreferences): void => {
    stateRef.current = next;
    setPreferences(next);
    cachePreferences(next);
    if (dirtyRef.current.size === 0) {
      // A different tab may already have written its own pending edits.
      if (lastDraftRef.current !== null) clearUnsyncedDashboardPreferences(lastDraftRef.current);
      lastDraftRef.current = null;
    } else {
      lastDraftRef.current = writeUnsyncedDashboardPreferences(dirtyRef.current, next, baseTemplatesRef.current);
    }
  }, []);

  const change = useCallback(<Key extends PreferenceKey>(
    key: Key,
    value: DashboardPreferences[Key],
  ): void => {
    const next = { ...stateRef.current, [key]: value };
    dirtyRef.current.add(key);
    generationsRef.current[key] += 1;
    commitLocal(next);
    setSyncStatus(revisionRef.current === null ? 'local' : 'saving');
    setSyncTick((current) => current + 1);
  }, [commitLocal]);

  const changeHome = useCallback((homeTemplates: HomeTemplate[], activeHomeId: string): void => {
    const selected = homeTemplates.find((template) => template.id === activeHomeId) ?? homeTemplates[0];
    if (selected === undefined) return;
    const next = {
      ...stateRef.current,
      homeTemplates,
      activeHomeId: selected.id,
      homeWidgets: selected.widgets,
    };
    for (const key of ['homeWidgets', 'homeTemplates', 'activeHomeId'] as const) {
      if (key !== 'activeHomeId' && homeTemplates === stateRef.current.homeTemplates) continue;
      dirtyRef.current.add(key);
      generationsRef.current[key] += 1;
    }
    commitLocal(next);
    setSyncStatus(revisionRef.current === null ? 'local' : 'saving');
    setSyncTick((current) => current + 1);
  }, [commitLocal]);

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    const load = async (): Promise<void> => {
      try {
        const record = await getDashboardPreferences(csrfToken, controller.signal);
        if (!mountedRef.current || controller.signal.aborted) return;
        initializedRef.current = true;
        const migrating = shouldMigrateLocalPreferences(record.revision, stateRef.current);
        const next = migrating ? stateRef.current : rebasePreferenceChanges(
          record.preferences, stateRef.current, dirtyRef.current, baseTemplatesRef.current,
        );
        if (!next) {
          // Never pass an oversized merge through the normalizer, which would
          // silently truncate it. Keep the draft and retry when the user edits.
          revisionRef.current = null;
          conflictRef.current = true;
          setSyncStatus('conflict');
          return;
        }
        revisionRef.current = record.revision;
        baseTemplatesRef.current = record.preferences.homeTemplates;
        conflictRef.current = false;
        if (migrating) {
          for (const key of dashboardPreferenceKeys) dirtyRef.current.add(key);
        }
        commitLocal(next);
        setSyncStatus(dirtyRef.current.size === 0 ? 'synced' : 'saving');
        if (dirtyRef.current.size > 0) setSyncTick((current) => current + 1);
      } catch (error) {
        if (!mountedRef.current || controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) {
          onSessionExpired();
          return;
        }
        initializedRef.current = true;
        setSyncStatus('local');
        retryTimerRef.current = window.setTimeout(
          () => setLoadAttempt((current) => current + 1),
          RETRY_DELAY_MS,
        );
      }
    };
    void load();
    return () => {
      controller.abort();
      if (retryTimerRef.current !== null) window.clearTimeout(retryTimerRef.current);
    };
  }, [commitLocal, csrfToken, loadAttempt, onSessionExpired]);

  // A restore is a one-shot compare-and-swap. It must never enter the normal
  // draft retry loop, where a rebase could apply it to an unreviewed revision.
  const restoreHomes = useCallback(async (revision: number, homes: HomeTemplate[]): Promise<void> => {
    if (!mountedRef.current || revision !== revisionRef.current || dirtyRef.current.size
      || !initializedRef.current || conflictRef.current || inFlightRef.current) {
      throw new ApiError('Review the latest Home before restoring.', 409);
    }
    const before = stateRef.current;
    const desired = normalizeDashboardPreferences({ ...before, homeTemplates: homes });
    if (!sameValue(desired.homeTemplates, homes)
      || new TextEncoder().encode(JSON.stringify(desired)).length > MAX_PREFERENCE_BYTES) {
      throw new ApiError('This restore exceeds Home limits.', 422);
    }
    inFlightRef.current = true;
    setSyncStatus('saving');
    try {
      const accepted = await putDashboardPreferences(revision, desired, csrfToken);
      if (!mountedRef.current) return;
      const merged = rebasePreferenceChanges(
        accepted.preferences, stateRef.current, dirtyRef.current, before.homeTemplates,
      );
      if (!merged) {
        revisionRef.current = null;
        conflictRef.current = true;
        setSyncStatus('conflict');
        throw new ApiError('The restore was saved, but local edits need review.', 409, 'restore_conflict');
      }
      baseTemplatesRef.current = accepted.preferences.homeTemplates;
      revisionRef.current = accepted.revision;
      commitLocal(merged);
      setSyncStatus(dirtyRef.current.size === 0 ? 'synced' : 'saving');
      if (dirtyRef.current.size) setSyncTick((current) => current + 1);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'restore_conflict') throw error;
      if (mountedRef.current) {
        revisionRef.current = null;
        setSyncStatus('loading');
        if (error instanceof ApiError && error.status === 401) onSessionExpired();
        else setLoadAttempt((attempt) => attempt + 1);
      }
      throw error;
    } finally {
      inFlightRef.current = false;
    }
  }, [commitLocal, csrfToken, onSessionExpired]);

  const flushPendingPreferences = useCallback(async (): Promise<void> => {
    if (!initializedRef.current || revisionRef.current === null || dirtyRef.current.size === 0) return;
    if (inFlightRef.current) {
      setSyncTick((current) => current + 1);
      return;
    }
    inFlightRef.current = true;
    setSyncStatus('saving');
    const dirty = new Set(dirtyRef.current);
    const generations = { ...generationsRef.current };
    const desired = stateRef.current;
    try {
      const accepted = await putDashboardPreferences(revisionRef.current, desired, csrfToken);
      if (!mountedRef.current) return;
      revisionRef.current = accepted.revision;
      baseTemplatesRef.current = accepted.preferences.homeTemplates;
      for (const key of dirty) {
        if (generationsRef.current[key] === generations[key]) dirtyRef.current.delete(key);
      }
      const next = mergePreferenceChanges(accepted.preferences, stateRef.current, dirtyRef.current);
      commitLocal(next);
      setSyncStatus(dirtyRef.current.size === 0 ? 'synced' : 'saving');
      if (dirtyRef.current.size > 0) setSyncTick((current) => current + 1);
    } catch (error) {
      if (!mountedRef.current) return;
      if (error instanceof ApiError && error.status === 401) {
        onSessionExpired();
      } else if (error instanceof ApiError && error.status === 409) {
        // Reload and rebase the latest draft, including edits during the PUT.
        // A failed reload must never authorize writing to a newer revision.
        revisionRef.current = null;
        setLoadAttempt((current) => current + 1);
      } else {
        setSyncStatus('local');
        retryTimerRef.current = window.setTimeout(
          () => setSyncTick((current) => current + 1),
          RETRY_DELAY_MS,
        );
      }
    } finally {
      inFlightRef.current = false;
    }
  }, [commitLocal, csrfToken, onSessionExpired]);

  useEffect(() => {
    if (!initializedRef.current || dirtyRef.current.size === 0) return;
    const timer = window.setTimeout(() => {
      if (conflictRef.current) setLoadAttempt((current) => current + 1);
      else void flushPendingPreferences();
    }, SAVE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [flushPendingPreferences, syncTick]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const flushNow = (): void => {
      void flushPendingPreferences();
    };
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') flushNow();
    };
    window.addEventListener('pagehide', flushNow);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flushNow);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [flushPendingPreferences]);

  useEffect(() => () => {
    mountedRef.current = false;
    if (retryTimerRef.current !== null) window.clearTimeout(retryTimerRef.current);
  }, []);

  return {
    ...preferences,
    syncStatus,
    revision: revisionRef.current,
    restoreHomes,
    setNavigationOrder: (value) => change('navigationOrder', value),
    setMetricsRefreshMs: (value) => change('metricsRefreshMs', value),
    setHomeWidgets: (value) => changeHome(
      preferences.homeTemplates.map((template) => template.id === preferences.activeHomeId ? { ...template, widgets: value } : template),
      preferences.activeHomeId,
    ),
    setHomeTemplates: (value) => changeHome(value, preferences.activeHomeId),
    setActiveHomeId: (value) => changeHome(preferences.homeTemplates, value),
    setHomeState: changeHome,
    setColors: (value) => change('colors', value),
    setServersEnabled: (value: boolean) => {
      const currentHidden = stateRef.current.hiddenPages;
      const nextHidden: PrimaryDashboardSectionId[] = value
        ? currentHidden.filter((id) => id !== 'servers')
        : currentHidden.includes('servers') ? currentHidden : [...currentHidden, 'servers'];
      const next = { ...stateRef.current, serversEnabled: value, hiddenPages: nextHidden };
      dirtyRef.current.add('serversEnabled');
      generationsRef.current.serversEnabled += 1;
      if (!sameValue(nextHidden, stateRef.current.hiddenPages)) {
        dirtyRef.current.add('hiddenPages');
        generationsRef.current.hiddenPages += 1;
      }
      commitLocal(next);
      setSyncStatus(revisionRef.current === null ? 'local' : 'saving');
      setSyncTick((current) => current + 1);
    },
    setHiddenPages: (value) => change('hiddenPages', value),
  };
}

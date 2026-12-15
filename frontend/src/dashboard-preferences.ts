import type { DashboardSectionId } from './navigation';

export const primaryDashboardSections = [
  'overview',
  'home',
  'storage',
  'network',
  'host',
  'security',
  'terminal',
  'machines',
  'servers',
  'hooks',
  'strands',
  'globe',
] as const satisfies ReadonlyArray<DashboardSectionId>;

export type PrimaryDashboardSectionId = (typeof primaryDashboardSections)[number];

export const refreshIntervalOptions = [1_000, 2_000, 5_000, 10_000, 30_000] as const;
export type RefreshIntervalMs = (typeof refreshIntervalOptions)[number];

export interface DashboardColors {
  accent: string;
  text: string;
  surface: string;
}

export const defaultDashboardColors: DashboardColors = { accent: '', text: '', surface: '' };

export const defaultHiddenPages: readonly PrimaryDashboardSectionId[] = ['globe'];

const NAVIGATION_STORAGE_KEY = 'helix.dashboard.navigation';
const HIDDEN_PAGES_STORAGE_KEY = 'helix.dashboard.hidden-pages';
const REFRESH_STORAGE_KEY = 'helix.dashboard.refresh-interval';
const COLORS_STORAGE_KEY = 'helix.dashboard.colors';
const SERVERS_ENABLED_STORAGE_KEY = 'helix.dashboard.servers-enabled';

export const DASHBOARD_PREFERENCES_EVENT = 'helix:dashboard-preferences';

function canStore(): boolean {
  return typeof globalThis.localStorage !== 'undefined';
}

function announcePreferenceChange(): void {
  if (typeof globalThis.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
    globalThis.dispatchEvent(new CustomEvent(DASHBOARD_PREFERENCES_EVENT));
  }
}

export function normalizeNavigationOrder(value: unknown): PrimaryDashboardSectionId[] {
  if (!Array.isArray(value)) return [...primaryDashboardSections];

  const allowed = new Set<string>(primaryDashboardSections);
  const seen = new Set<string>();
  const order = value.filter((item): item is PrimaryDashboardSectionId => {
    if (typeof item !== 'string' || !allowed.has(item) || seen.has(item)) return false;
    seen.add(item);
    return true;
  });

  for (const section of primaryDashboardSections) {
    if (!seen.has(section)) order.push(section);
  }
  return order;
}

export function readNavigationOrder(): PrimaryDashboardSectionId[] {
  try {
    if (!canStore()) return [...primaryDashboardSections];
    const stored = globalThis.localStorage.getItem(NAVIGATION_STORAGE_KEY);
    return normalizeNavigationOrder(stored === null ? null : JSON.parse(stored));
  } catch {
    return [...primaryDashboardSections];
  }
}

export function saveNavigationOrder(order: readonly PrimaryDashboardSectionId[]): void {
  try {
    if (canStore()) {
      globalThis.localStorage.setItem(
        NAVIGATION_STORAGE_KEY,
        JSON.stringify(normalizeNavigationOrder(order)),
      );
    }
  } catch {
    // Browser storage is a convenience; the dashboard remains usable without it.
  }
  announcePreferenceChange();
}

export function normalizeHiddenPages(value: unknown): PrimaryDashboardSectionId[] {
  if (!Array.isArray(value)) return [...defaultHiddenPages];
  const allowed = new Set<string>(primaryDashboardSections);
  const seen = new Set<string>();
  const pages: PrimaryDashboardSectionId[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !allowed.has(item) || seen.has(item)) continue;
    seen.add(item);
    pages.push(item as PrimaryDashboardSectionId);
  }
  return pages;
}

export function readHiddenPages(): PrimaryDashboardSectionId[] {
  try {
    if (!canStore()) return [...defaultHiddenPages];
    const stored = globalThis.localStorage.getItem(HIDDEN_PAGES_STORAGE_KEY);
    if (stored === null) return [...defaultHiddenPages];
    return normalizeHiddenPages(JSON.parse(stored));
  } catch {
    return [...defaultHiddenPages];
  }
}

export function saveHiddenPages(pages: readonly PrimaryDashboardSectionId[]): void {
  try {
    if (canStore()) {
      globalThis.localStorage.setItem(
        HIDDEN_PAGES_STORAGE_KEY,
        JSON.stringify(normalizeHiddenPages(pages)),
      );
    }
  } catch {
    // Browser storage is a convenience; the dashboard remains usable without it.
  }
  announcePreferenceChange();
}

export function visibleDashboardSections(
  order: readonly PrimaryDashboardSectionId[],
  hiddenPages: readonly PrimaryDashboardSectionId[],
  serversEnabled: boolean,
): PrimaryDashboardSectionId[] {
  const hidden = new Set(hiddenPages);
  return normalizeNavigationOrder(order).filter(
    (id) => !hidden.has(id) && (id !== 'servers' || serversEnabled),
  );
}

export const defaultRefreshIntervalMs: RefreshIntervalMs = 5_000;
const LEGACY_FACTORY_REFRESH_INTERVAL_MS: RefreshIntervalMs = 1_000;

export function isFactoryRefreshInterval(value: RefreshIntervalMs): boolean {
  return value === defaultRefreshIntervalMs || value === LEGACY_FACTORY_REFRESH_INTERVAL_MS;
}

export function normalizeRefreshInterval(value: unknown): RefreshIntervalMs {
  const candidate = typeof value === 'string' ? Number(value) : value;
  return refreshIntervalOptions.includes(candidate as RefreshIntervalMs)
    ? (candidate as RefreshIntervalMs)
    : defaultRefreshIntervalMs;
}

export function readRefreshInterval(): RefreshIntervalMs {
  try {
    const stored = canStore() ? globalThis.localStorage.getItem(REFRESH_STORAGE_KEY) : null;
    if (stored === null) return defaultRefreshIntervalMs;
    return normalizeRefreshInterval(stored);
  } catch {
    return defaultRefreshIntervalMs;
  }
}

export function saveRefreshInterval(value: RefreshIntervalMs): void {
  try {
    if (canStore()) globalThis.localStorage.setItem(REFRESH_STORAGE_KEY, String(value));
  } catch {
    // Browser storage is a convenience; the in-memory preference still applies.
  }
  announcePreferenceChange();
}

function normalizeColor(value: unknown): string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/u.test(value) ? value.toLowerCase() : '';
}

export function normalizeDashboardColors(value: unknown): DashboardColors {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ...defaultDashboardColors };
  const record = value as Record<string, unknown>;
  return {
    accent: normalizeColor(record.accent),
    text: normalizeColor(record.text),
    surface: normalizeColor(record.surface),
  };
}

export function readDashboardColors(): DashboardColors {
  try {
    const stored = canStore() ? globalThis.localStorage.getItem(COLORS_STORAGE_KEY) : null;
    return normalizeDashboardColors(stored === null ? null : JSON.parse(stored));
  } catch {
    return { ...defaultDashboardColors };
  }
}

export function saveDashboardColors(value: DashboardColors): void {
  try {
    if (canStore()) globalThis.localStorage.setItem(COLORS_STORAGE_KEY, JSON.stringify(normalizeDashboardColors(value)));
  } catch {
    // Browser storage is only a local fallback for the server-backed preference.
  }
  announcePreferenceChange();
}

export function readServersEnabled(): boolean {
  try {
    if (!canStore()) return true;
    const stored = globalThis.localStorage.getItem(SERVERS_ENABLED_STORAGE_KEY);
    if (stored === null) return true;
    return stored !== 'false';
  } catch {
    return true;
  }
}

export function saveServersEnabled(enabled: boolean): void {
  try {
    if (canStore()) globalThis.localStorage.setItem(SERVERS_ENABLED_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Browser storage is a convenience; the dashboard remains usable without it.
  }
  announcePreferenceChange();
}

function accentInk(hex: string): string {
  const linear = (offset: number) => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
  return luminance > 0.179 ? '#000000' : '#ffffff';
}

export function applyDashboardColors(value: DashboardColors): void {
  if (typeof document === 'undefined') return;
  const colors = normalizeDashboardColors(value);
  const root = document.documentElement.style;
  const entries: Array<[string, string]> = [
    ['--accent', colors.accent],
    ['--accent-ink', colors.accent ? accentInk(colors.accent) : ''],
    ['--text', colors.text],
    ['--surface', colors.surface],
  ];
  for (const [property, color] of entries) {
    if (color.length === 0) root.removeProperty(property);
    else root.setProperty(property, color);
  }
}

export function moveNavigationItem(
  order: readonly PrimaryDashboardSectionId[],
  section: PrimaryDashboardSectionId,
  offset: -1 | 1,
): PrimaryDashboardSectionId[] {
  const normalized = normalizeNavigationOrder(order);
  const index = normalized.indexOf(section);
  const destination = index + offset;
  if (index === -1 || destination < 0 || destination >= normalized.length) return normalized;
  [normalized[index], normalized[destination]] = [normalized[destination]!, normalized[index]!];
  return normalized;
}

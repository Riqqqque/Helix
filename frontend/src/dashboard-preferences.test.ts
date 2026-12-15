import { afterEach, describe, expect, it, vi } from 'vitest';
import { addableDashboardSections, hideDashboardPage, moveVisibleNavigationItem, showDashboardPage } from './dashboard-page-catalog';
import {
  applyDashboardColors,
  moveNavigationItem,
  normalizeHiddenPages,
  normalizeNavigationOrder,
  normalizeRefreshInterval,
  readNavigationOrder,
  readRefreshInterval,
  saveNavigationOrder,
  saveRefreshInterval,
  visibleDashboardSections,
} from './dashboard-preferences';

afterEach(() => vi.unstubAllGlobals());

describe('dashboard preferences', () => {
  it('keeps primary button text readable for custom accents and restores theme defaults', () => {
    const style = { setProperty: vi.fn(), removeProperty: vi.fn() };
    vi.stubGlobal('document', { documentElement: { style } });
    const apply = (accent: string) => applyDashboardColors({ accent, text: '', surface: '' });
    apply('#b5a6ff');
    expect(style.setProperty).toHaveBeenCalledWith('--accent-ink', '#000000');
    apply('#191333');
    expect(style.setProperty).toHaveBeenCalledWith('--accent-ink', '#ffffff');
    apply('');
    expect(style.removeProperty).toHaveBeenCalledWith('--accent-ink');
  });

  it('repairs stale, duplicate, and unknown navigation entries', () => {
    expect(normalizeNavigationOrder(['servers', 'overview', 'servers', 'unknown'])).toEqual([
      'servers',
      'overview',
      'home',
      'storage',
      'network',
      'host',
      'security',
      'terminal',
      'machines',
      'hooks',
      'strands',
      'globe',
    ]);
  });

  it('keeps Globe hidden by default and restores it from the add catalog', () => {
    expect(normalizeHiddenPages(null)).toEqual(['globe']);
    expect(normalizeHiddenPages([])).toEqual([]);
    expect(visibleDashboardSections(normalizeNavigationOrder(null), ['globe'], true)).not.toContain('globe');
    expect(addableDashboardSections(normalizeNavigationOrder(null), ['globe'], true)).toEqual(['globe']);
    expect(hideDashboardPage(['globe'], 'hooks')).toEqual(['globe', 'hooks']);
    expect(showDashboardPage(['globe', 'hooks'], 'hooks')).toEqual(['globe']);
    expect(moveVisibleNavigationItem(normalizeNavigationOrder(null), ['globe'], true, 'overview', 1)[0]).toBe('home');
  });

  it('moves navigation without dropping sections or crossing an edge', () => {
    const order = normalizeNavigationOrder(null);
    expect(moveNavigationItem(order, 'home', -1).slice(0, 2)).toEqual(['home', 'overview']);
    expect(moveNavigationItem(order, 'overview', -1)).toEqual(order);
  });

  it('defaults invalid or missing refresh values to five seconds', () => {
    expect(normalizeRefreshInterval('5000')).toBe(5_000);
    expect(normalizeRefreshInterval(999)).toBe(5_000);
    expect(normalizeRefreshInterval(null)).toBe(5_000);
  });

  it('round trips preferences through browser storage', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    vi.stubGlobal('dispatchEvent', () => true);

    saveNavigationOrder(['servers', 'hooks', 'terminal', 'host', 'network', 'storage', 'home', 'overview']);
    saveRefreshInterval(2_000);

    expect(readNavigationOrder()[0]).toBe('servers');
    expect(readRefreshInterval()).toBe(2_000);
  });
});

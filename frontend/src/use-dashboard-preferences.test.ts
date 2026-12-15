import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultHomeTemplates, defaultHomeWidgets, type HomeTemplate } from './home-layout';
import type { DashboardPreferences } from './preferences-api';
import {
  clearUnsyncedDashboardPreferences,
  mergePreferenceChanges,
  rebasePreferenceChanges,
  readUnsyncedDashboardPreferences,
  shouldMigrateLocalPreferences,
  writeUnsyncedDashboardPreferences,
} from './use-dashboard-preferences';

const defaults: DashboardPreferences = {
    navigationOrder: ['overview', 'home', 'storage', 'network', 'host', 'security', 'terminal', 'machines', 'servers', 'hooks', 'strands', 'globe'],
  metricsRefreshMs: 5_000,
  homeWidgets: defaultHomeWidgets.map((widget) => ({ ...widget })),
  homeTemplates: defaultHomeTemplates.map((template) => ({ ...template, widgets: template.widgets.map((widget) => ({ ...widget })) })),
  activeHomeId: 'home-main',
  colors: { accent: '', text: '', surface: '' },
  serversEnabled: true,
  hiddenPages: ['globe'],
};

afterEach(() => vi.unstubAllGlobals());

function home(id: string, content: string): HomeTemplate {
  return {
    ...defaults.homeTemplates[0]!,
    id,
    widgets: [{ ...defaultHomeWidgets.find((widget) => widget.kind === 'note')!, content }],
  };
}

function homes(...templates: HomeTemplate[]): DashboardPreferences {
  return { ...defaults, homeTemplates: templates, activeHomeId: templates[0]!.id, homeWidgets: templates[0]!.widgets };
}

function mockStorage() {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
}

describe('dashboard preference reconciliation', () => {
  it('never migrates browser defaults over an established server revision', () => {
    expect(shouldMigrateLocalPreferences(8, {
      ...defaults,
      navigationOrder: ['servers', 'overview', 'home', 'storage', 'network', 'host', 'security', 'terminal', 'hooks', 'strands', 'globe'],
    })).toBe(false);
  });

    it('migrates a customized browser layout only into an unset record', () => {
    const local = { ...defaults, metricsRefreshMs: 2_000 as const };
    expect(shouldMigrateLocalPreferences(0, local)).toBe(true);
    expect(shouldMigrateLocalPreferences(1, local)).toBe(false);
    expect(shouldMigrateLocalPreferences(0, defaults)).toBe(false);
    expect(shouldMigrateLocalPreferences(0, { ...defaults, metricsRefreshMs: 1_000 })).toBe(false);
  });

  it('migrates a disabled Servers module into an unset record', () => {
    expect(shouldMigrateLocalPreferences(0, { ...defaults, serversEnabled: false })).toBe(true);
  });

  it('rebases only fields changed by this browser after a CAS conflict', () => {
    const remote: DashboardPreferences = {
      ...defaults,
      navigationOrder: ['home', 'overview', 'storage', 'network', 'host', 'security', 'terminal', 'servers', 'hooks', 'strands', 'globe'],
    };
    const local: DashboardPreferences = {
      ...defaults,
      metricsRefreshMs: 2_000,
    };
    expect(mergePreferenceChanges(remote, local, new Set(['metricsRefreshMs']))).toEqual({
      ...remote,
      metricsRefreshMs: 2_000,
    });
  });

  it('switches Homes without replaying stale widgets over a newer server note', () => {
    const remote = homes(home('one', 'first'), home('two', 'newer note'));
    const local = homes(home('two', 'stale'), home('one', 'first'));
    const next = rebasePreferenceChanges(remote, local, new Set(['activeHomeId']), null);
    expect(next?.homeTemplates).toEqual(remote.homeTemplates);
    expect(next?.activeHomeId).toBe('two');
    expect(next?.homeWidgets).toEqual(remote.homeTemplates[1]!.widgets);
  });

  it('replays an offline edit without replacing unrelated changes or resurrecting deleted Homes', () => {
    mockStorage();
    const base = [home('one', 'original'), home('two', 'old'), home('three', 'old')];
    const local = homes(home('one', 'draft'), base[1]!, base[2]!);
    const remote = homes(base[0]!, home('two', 'remote'), home('four', 'new'));
    writeUnsyncedDashboardPreferences(new Set(['homeTemplates']), local, base);
    const draft = readUnsyncedDashboardPreferences()!;
    const next = rebasePreferenceChanges(remote, draft.preferences, new Set(draft.dirty), draft.baseTemplates);
    expect(next).toEqual(homes(home('one', 'draft'), home('two', 'remote'), home('four', 'new')));
  });

  it('keeps a newer server edit when the old copy was deleted locally', () => {
    const base = [home('one', 'original'), home('two', 'old'), home('three', 'old')];
    const remote = homes(base[0]!, home('two', 'new'), base[2]!);
    const next = rebasePreferenceChanges(remote, homes(base[0]!), new Set(['homeTemplates']), base);
    expect(next).toEqual(homes(base[0]!, home('two', 'new')));
  });

  it('keeps both versions of divergent notes, including drafts saved before base tracking', () => {
    const remote = homes(home('one', 'server edit'), home('home-recovered-1', 'existing'));
    const local = homes(home('one', 'browser edit'));
    for (const base of [null, [home('one', 'original')]]) {
      const next = rebasePreferenceChanges(remote, local, new Set(['homeTemplates']), base)!;
      expect(next.homeTemplates.slice(0, 2)).toEqual(remote.homeTemplates);
      expect(next.homeTemplates[2]).toEqual({ ...local.homeTemplates[0], id: 'home-recovered-2', name: 'Recovered Main' });
      expect(next.activeHomeId).toBe('home-recovered-2');
      expect(next.homeWidgets).toEqual(local.homeWidgets);
    }
  });

  it('pauses before a recovery copy would exceed template, widget or byte limits', () => {
    const full = Array.from({ length: 8 }, (_, i) => home(String(i), 'server'));
    expect(rebasePreferenceChanges(homes(...full), homes(home('0', 'draft')), new Set(['homeTemplates']), null)).toBeNull();
    const many = (id: string) => ({
      ...home(id, ''), widgets: Array.from({ length: 32 }, (_, i) => ({ ...defaultHomeWidgets[0]!, id: String(i) })),
    });
    expect(rebasePreferenceChanges(homes(many('one'), many('two')), homes(home('one', 'draft')), new Set(['homeTemplates']), null)).toBeNull();
    const large = homes(...Array.from({ length: 4 }, (_, i) => home(String(i), '界'.repeat(4_000))));
    expect(rebasePreferenceChanges(large, homes(home('0', '字'.repeat(4_000))), new Set(['homeTemplates']), null)).toBeNull();
  });

  it('does not clear another tab’s newer draft when an earlier save succeeds', () => {
    mockStorage();
    const first = writeUnsyncedDashboardPreferences(new Set(['homeTemplates']), homes(home('one', 'first')))!;
    writeUnsyncedDashboardPreferences(new Set(['homeTemplates']), homes(home('one', 'second')));
    clearUnsyncedDashboardPreferences(first);
    expect(readUnsyncedDashboardPreferences()?.preferences.homeWidgets[0]?.content).toBe('second');
  });

  it('keeps unsynced page order across a reload before Helix finishes saving', () => {
    mockStorage();
    const local: DashboardPreferences = {
      ...defaults,
      navigationOrder: ['servers', 'overview', 'home', 'storage', 'network', 'host', 'security', 'terminal', 'hooks', 'strands', 'globe'],
    };
    writeUnsyncedDashboardPreferences(new Set(['navigationOrder']), local);
    const pending = readUnsyncedDashboardPreferences();
    expect(pending?.dirty).toEqual(['navigationOrder']);
    expect(pending?.preferences.navigationOrder[0]).toBe('servers');
    expect(
      mergePreferenceChanges(defaults, pending!.preferences, new Set(pending!.dirty)).navigationOrder[0],
    ).toBe('servers');
    writeUnsyncedDashboardPreferences(new Set(), local);
    expect(readUnsyncedDashboardPreferences()).toBeNull();
    writeUnsyncedDashboardPreferences(new Set(['navigationOrder']), local);
    clearUnsyncedDashboardPreferences();
    expect(readUnsyncedDashboardPreferences()).toBeNull();
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import render from 'preact-render-to-string';
import { HomeHistory } from './home-history';
import {
  listHomeVersions, parseHomeHistory, planHomeRestore, readHomeVersion,
} from './home-history-model';
import { defaultHomeTemplates, type HomeTemplate, type HomeWidget } from './home-layout';

const note: HomeWidget = {
  id: 'n', title: 'Plan', size: 'wide', height: 'medium', kind: 'note', color: '', url: '', icon: '',
  content: 'previous text', layout: { x: 0, y: 0, w: 4, h: 1 },
};
const shortcut: HomeWidget = {
  ...note, id: 's', kind: 'shortcut', url: 'https://example.com/', title: 'Example', content: '',
};
const saved: HomeTemplate = { ...defaultHomeTemplates[0]!, name: 'Saved', widgets: [note, shortcut] };
const active: HomeTemplate = {
  ...saved, name: 'Current', widgets: [{ ...note, content: 'current text', layout: { x: 3, y: 1, w: 2, h: 2 } }],
};
const other = { ...saved, id: 'other', widgets: [] };
const version = { revision: 3, updatedAtUnixMs: 1_800_000_000_000 };
const record = {
  ...version,
  preferences: {
    navigationOrder: ['home', 'servers'], metricsRefreshMs: 5_000,
    homeTemplates: [saved], homeWidgets: saved.widgets, activeHomeId: saved.id,
    colors: { accent: '', text: '', surface: '' }, serversEnabled: true, hiddenPages: [],
  },
};

afterEach(() => vi.unstubAllGlobals());

describe('Home history', () => {
  it('only requests metadata until a version is selected and always sends session proof', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ versions: [version] }))
      .mockResolvedValueOnce(Response.json(record));
    vi.stubGlobal('fetch', fetch);
    const { signal } = new AbortController();
    expect(await listHomeVersions('proof', signal)).toEqual([version]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await readHomeVersion(version, 'proof', signal)).toEqual([saved]);
    for (const [index, suffix] of ['', '/3'].entries()) {
      expect(fetch).toHaveBeenNthCalledWith(index + 1, `/api/v1/settings/preferences/history${suffix}`,
        expect.objectContaining({
          headers: expect.objectContaining({ 'X-Helix-CSRF': 'proof' }),
          cache: 'no-store', credentials: 'same-origin',
        }));
    }
  });

  it('rejects duplicate, unsorted, excessive or invalid history', () => {
    expect(() => parseHomeHistory({ versions: [version, version] })).toThrow();
    expect(() => parseHomeHistory({ versions: [version, { ...version, revision: 5 }] })).toThrow();
    expect(() => parseHomeHistory({ versions: Array.from({ length: 65 }, (_, i) => ({ ...version, revision: 66 - i })) })).toThrow();
    expect(() => parseHomeHistory({ versions: [{ ...version, updatedAtUnixMs: 9_000_000_000_000_000 }] })).toThrow();
  });

  it('rejects the wrong version before displaying content', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(record)));
    await expect(readHomeVersion({ ...version, revision: 7 }, 'proof', new AbortController().signal)).rejects.toThrow('changed');
  });

  it('restores the whole Home by ID and leaves unrelated Homes intact', () => {
    expect(planHomeRestore([other, active], saved)).toEqual({ homes: [other, saved] });
    expect(planHomeRestore([other], saved)).toEqual({ homes: [other, saved] });
    expect(planHomeRestore([saved], saved).problem).toBeTruthy();
  });

  it('restores a single note in place and gives removed shortcuts a free grid slot', () => {
    const next = planHomeRestore([active], saved, note).homes?.[0];
    expect(next?.widgets[0]).toEqual({ ...note, layout: active.widgets[0]?.layout });
    expect(next?.name).toEqual(active.name);
    const appended = planHomeRestore([active], saved, shortcut).homes?.[0];
    expect(appended?.widgets[0]).toEqual(active.widgets[0]);
    expect(appended?.widgets[1]?.url).toBe(shortcut.url);
    expect(appended?.widgets[1]?.layout).toBeUndefined();
    expect(active.widgets[0]?.content).toBe('current text');
    expect(planHomeRestore([other], saved, note).homes?.[1]?.widgets).toHaveLength(1);
  });

  it('never truncates data or replaces a different widget type on restore', () => {
    const full = { ...active, widgets: Array.from({ length: 32 }, (_, i) => ({ ...note, id: `n${i}` })) };
    const homes = Array.from({ length: 8 }, (_, i) => ({ ...other, id: `h${i}` }));
    expect(planHomeRestore([full], saved, shortcut).problem).toContain('full');
    expect(planHomeRestore(homes, saved).problem).toContain('room');
    expect(planHomeRestore([{ ...full, id: 'a' }, { ...full, id: 'b' }], saved).problem).toContain('too many');
    expect(planHomeRestore([active], saved, { ...shortcut, id: note.id }).problem).toContain('different widget');
  });

  it('does not render private data before preview', () => {
    const html = render(<HomeHistory csrfToken="hidden-proof" onSessionExpired={() => {}} preferences={{
      homeTemplates: [active], syncStatus: 'synced', revision: 4, restoreHomes: vi.fn(),
    }} />);
    expect(html).toContain('Loading history');
    expect(html).not.toContain('current text');
    expect(html).not.toContain('hidden-proof');
  });
});

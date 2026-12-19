import { describe, expect, it } from 'vitest';
import { matches, observe, parseWatches, type Rule } from './watch-rules';
import type { DashboardData } from './dashboard-model';
import type { ResumableOperation } from './operation-continuity';
import { searchHomes } from './home-search';
import type { HomeTemplate, HomeWidget } from './home-layout';

const disk: Rule = { condition: 'disk', enabled: true, minutes: 1, percent: 90 };

describe('Local alert rules', () => {
  it('requires continuous readings and resets on time changes or pause', () => {
    const first = observe(disk, true, undefined, 100, 60000);
    expect(first?.fired).toBe(false);
    expect(observe(disk, true, first, 60100, 60000)?.fired).toBe(true);
    expect(observe(disk, false, first, 200, 60000)).toBeUndefined();
    expect(observe({ ...disk, enabled: false }, true, first, 200, 60000)).toBeUndefined();
    expect(observe(disk, true, first, 60101, 60000)?.fired).toBe(false);
    expect(observe(disk, true, first, 90, 60000)?.since).toBe(90);
  });
  it('rejects corrupt, duplicate and unrecognized rules', () => {
    const parse = (...rules: unknown[]) => parseWatches(JSON.stringify({ rules, events: [] })).rules;
    expect(parse(disk)).toEqual([disk]);
    expect(parse(disk, disk)).toEqual([]);
    for (const condition of ['constructor', null, ['disk'], 'stop']) {
      expect(parse({ ...disk, condition })).toEqual([]);
    }
    expect(parse({ ...disk, minutes: 181 })).toEqual([]);
    expect(parse({ ...disk, action: 'power' })).toEqual([]);
    expect(parseWatches('null').rules).toEqual([]);
  });
  it('tracks new backup outcomes without confusing them with unrelated tasks', () => {
    const data = {} as DashboardData;
    const rule: Rule = { ...disk, condition: 'backup', quiet: true };
    const earlier = { label: 'Server backup', status: 'failed', updatedAtUnixMs: 11 } as ResumableOperation;
    const later = { ...earlier, status: 'complete', updatedAtUnixMs: 12 } as const;
    expect(matches(rule, data, [earlier])).toBe(true);
    expect(matches(rule, data, [earlier, later])).toBe(false);
    expect(matches(rule, data, [later, earlier])).toBe(false);
    expect(matches(rule, data, [earlier, { ...later, label: 'Server update' }])).toBe(true);
    expect(matches(rule, data, [earlier, { ...later, status: 'running' }])).toBe(false);
  });
  it('ignores stale drive readings and unverified player counts', () => {
    const sample = (phase: string, verified: boolean) => ({
      inventory: { phase, data: { mounts: [{ usePercent: 90 }] } },
      servers: { phase, data: [{ status: 'online', playersOnline: 0, playerCountVerified: verified }] },
    } as DashboardData);
    const idle = { ...disk, condition: 'idle' } as const;
    expect(matches(disk, sample('stale', false), [])).toBe(false);
    expect(matches(disk, sample('ready', false), [])).toBe(true);
    expect(matches(idle, sample('ready', false), [])).toBe(false);
    expect(matches(idle, sample('ready', true), [])).toBe(true);
  });
});

it('searches saved pages and folders without opening unsafe or credentialed URLs', () => {
  const link: HomeWidget = { id: 'a', title: 'Status', folder: 'Labs', kind: 'shortcut',
    url: 'https://example.org/', height: 'short', size: 'compact', content: '', color: '', icon: '' };
  const homes: HomeTemplate[] = [{ id: 'h', name: 'Main', accent: '', widgets: [
    link, { ...link, id: 'b', url: 'javascript:void(0)' },
    { ...link, id: 'c', url: 'https://user@example.org/' },
    { ...link, id: 'd', kind: 'note', content: 'Something to remember' },
  ] }];
  expect(searchHomes(homes, ' labs ')).toEqual([{ id: 'h/a', label: 'Status', url: link.url, home: 'Main' }]);
  expect(searchHomes(homes, 'REMEMBER')[0]?.note).toBe('Something to remember');
  expect(searchHomes(homes, ' ')).toEqual([]);
});

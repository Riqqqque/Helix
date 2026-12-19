import { useEffect, useState } from 'preact/hooks';
import type { DashboardData } from './dashboard-model';
import type { ResumableOperation } from './operation-continuity';

export const conditions = {
  disk: 'Any drive reaches',
  memory: 'Memory use reaches',
  failure: 'A game reports failure',
  backup: 'A backup job fails',
  idle: 'Online servers have no players',
} as const;
export type Condition = keyof typeof conditions;
export type Action = 'notify' | 'record' | 'advise';
export interface Rule { condition: Condition; percent: number; enabled: boolean; minutes: number; quiet?: boolean; action?: Action }
export interface Event { condition: Condition; at: number; action?: Action }
interface Watches { rules: Rule[]; events: Event[] }
const empty: Watches = { rules: [], events: [] };

export function parseWatches(raw: string | null): Watches {
  if (!raw || raw.length > 16384) return empty;
  try {
    const value = JSON.parse(raw) as Watches;
    const valid = (key: Condition) => typeof key === 'string' && Object.hasOwn(conditions, key);
    const validAction = (key?: Action) => key === undefined || ['notify', 'record', 'advise'].includes(key);
    if (!Array.isArray(value.rules) || value.rules.length > Object.keys(conditions).length ||
        !Array.isArray(value.events) || value.events.length > 40 ||
        new Set(value.rules.map(r => r.condition)).size !== value.rules.length ||
        value.rules.some(r => !valid(r.condition) || !validAction(r.action) || (r.quiet !== undefined && typeof r.quiet !== 'boolean') || typeof r.enabled !== 'boolean' ||
          !Number.isInteger(r.percent) || r.percent < 1 || r.percent > 100 ||
          !Number.isInteger(r.minutes) || r.minutes < 0 || r.minutes > 180) ||
        value.events.some(e => !valid(e.condition) || !validAction(e.action) || !Number.isSafeInteger(e.at) || e.at < 1 || e.at > 8.64e15)) return empty;
    return value;
  } catch { return empty; }
}

export function matches(rule: Rule, data: DashboardData, jobs: ResumableOperation[]) {
  if (rule.quiet && jobs.some(job => job.status === 'queued' || job.status === 'running')) return false;
  const { inventory, servers, overview } = data;
  switch (rule.condition) {
    case 'disk': return inventory.phase === 'ready' && inventory.data?.mounts.some(m => m.usePercent >= rule.percent) === true;
    case 'memory': {
      const mem = overview.data?.memory;
      return overview.phase === 'ready' && !!mem && mem.totalBytes > 0 && 100 * mem.usedBytes / mem.totalBytes >= rule.percent;
    }
    case 'failure': return servers.phase === 'ready' && !!servers.data?.some(s => s.status === 'failed');
    case 'backup': return latestBackup(jobs)?.status === 'failed';
    case 'idle': {
      const online = servers.data?.filter(s => s.status === 'online' || s.status === 'idle') ?? [];
      return servers.phase === 'ready' && online.length > 0 && online.every(s => s.playerCountVerified && s.playersOnline === 0);
    }
  }
}
export function latestBackup(jobs: ResumableOperation[]) {
  let latest: ResumableOperation | undefined;
  for (const job of jobs) {
    if (job.status !== 'failed' && job.status !== 'complete') continue;
    if (job.label !== 'Server backup' && job.label !== 'Backup check') continue;
    if (!latest || job.updatedAtUnixMs > latest.updatedAtUnixMs) latest = job;
  }
  return latest;
}
export const actions = { notify: 'Notify me', record: 'Log only', advise: 'Notify with next steps' };
export function advice(rule: Rule, data: DashboardData) {
  switch (rule.condition) {
    case 'disk': {
      const count = data.inventory.data?.mounts.filter(m => m.usePercent >= rule.percent).length;
      return (count ?? 0) + ' affected. Use Analyze in Storage to find large folders before deleting files.';
    }
    case 'memory': return 'Check the memory trend and recent server changes before adjusting limits.';
    case 'backup': return 'Check the failed job in Activity. Verify an earlier copy in Recovery before retrying.';
    case 'failure': return 'Review the last boot in Console. For Minecraft, open Crash Doctor before restarting.';
    case 'idle': return 'Confirm the current player list and save progress before stopping a game.';
  }
}
export function describe(rule: Rule) {
  return conditions[rule.condition] + (rule.condition === 'disk' || rule.condition === 'memory' ? ' ' + rule.percent + '%' : '');
}
type Observation = { since: number; last: number; fired: boolean; source?: string };
export function observe(rule: Rule, match: boolean, previous: Observation | undefined, now: number, gap: number): Observation | undefined {
  if (!rule.enabled || !match) return;
  const since = !previous || now < previous.last || now - previous.last > gap ? now : previous.since;
  return { since, last: now, fired: now - since >= rule.minutes * 60000 };
}

export function useWatches(id: string, data: DashboardData, jobs: ResumableOperation[]) {
  const key = 'helix.watch.v1.' + encodeURIComponent(id);
  const [saved, setSaved] = useState({ key: '', value: empty, temporary: false });
  const [active, setActive] = useState<Partial<Record<Condition, Observation>>>({});
  const current = saved.key === key ? saved.value : empty;
  const write = (value: Watches) => {
    let temporary = false;
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { temporary = true; }
    setSaved({ key, value, temporary });
  };
  useEffect(() => {
    const read = () => {
      try { setSaved({ key, value: parseWatches(localStorage.getItem(key)), temporary: false }); }
      catch { setSaved({ key, value: empty, temporary: true }); }
    };
    setActive({});
    read();
    const change = (e: StorageEvent) => { if (!e.key || e.key === key) read(); };
    window.addEventListener('storage', change);
    return () => window.removeEventListener('storage', change);
  }, [key]);
  const { overview, inventory, servers, refreshIntervalMs } = data;
  useEffect(() => {
    if (!current.rules.length || document.hidden) return;
    const now = Date.now();
    const updated = { ...active };
    const events: Event[] = [];
    for (const rule of current.rules) {
      const type = rule.condition;
      const phase = type === 'disk' ? inventory.phase : type === 'memory' ? overview.phase : servers.phase;
      if (type !== 'backup' && phase === 'refreshing') continue;
      const source = type === 'backup' ? latestBackup(jobs)?.id : undefined;
      const previous = active[type]?.source === source ? active[type] : undefined;
      const next = observe(rule, matches(rule, data, jobs), previous, now, Math.max(30_000, 3 * refreshIntervalMs));
      if (next?.fired && !previous?.fired) events.push({ condition: type, at: now, action: rule.action ?? 'notify' });
      if (next) updated[type] = source ? { ...next, source } : next;
      else delete updated[type];
    }
    setActive(updated);
    if (events.length) write({ rules: current.rules, events: [...events, ...current.events].slice(0, 40) });
    // Sample only on new readings, rules or job updates, never on an independent timer.
  }, [current.rules, overview, inventory, servers, jobs]);
  return {
    ...current, temporary: saved.temporary,
    notices: current.rules.filter(r => r.enabled && r.action !== 'record' && active[r.condition]?.fired).map(r => ({
      id: 'watch:' + r.condition + ':' + active[r.condition]?.since,
      title: describe(r), body: r.action === 'advise' ? advice(r, data) : 'Alert rule matched on this device.',
      href: r.condition === 'disk' ? '#storage' : r.condition === 'memory' ? '#health'
        : r.condition === 'backup' ? '#recovery' : '#servers',
    })),
    set(rule: Rule, remove = false) {
      const others = current.rules.filter(r => r.condition !== rule.condition);
      setActive(prev => { const next = { ...prev }; delete next[rule.condition]; return next; });
      write({ ...current, rules: remove ? others : [...others, rule] });
    },
    clear() { write({ rules: current.rules, events: [] }); },
  };
}

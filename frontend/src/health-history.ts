import { useEffect, useRef, useState } from 'preact/hooks';
import type { HostInventory, MountInfo } from './control-api';
import type { DashboardData } from './dashboard-model';
import type { SystemOverview } from './types';

export const INTERVAL = 15 * 60_000;
export const DAY = 86_400_000;
const RETENTION = 7 * DAY;
const LIMIT = RETENTION / INTERVAL;
export const MAX_MOUNTS = 16;
const MAX_STORAGE = 512 * 1024;

export interface HealthPoint {
  at: number;
  uptime: number;
  cpu: number | null;
  memory: number;
  network: number | null;
  free: [number, number][];
}

export interface HealthHistory {
  points: readonly HealthPoint[];
  paused: boolean;
  transient: boolean;
  changeRecording: () => void;
}

export function healthStorageKey(userId: string) {
  return 'helix.health.v1.' + encodeURIComponent(userId);
}

// Numeric correlation key only. Keep paths, labels, hardware identifiers and
// addresses out of browser storage. Never combine colliding mounts.
export function mountKey(mount: MountInfo) {
  const label = [mount.source, mount.target, mount.sizeBytes, mount.fileSystem].join('\0');
  let key = 0;
  for (let i = 0; i < label.length; i++) key = (Math.imul(31, key) + label.charCodeAt(i)) >>> 0;
  return key;
}

export function trackedMounts(mounts: MountInfo[]) {
  return mounts.filter(mount => mount.sizeBytes > 0 && !mount.readOnly &&
    !/^(?:devtmpfs|tmpfs|overlay|squashfs|ramfs|proc|sysfs|cgroup2?)$/u.test(mount.fileSystem) &&
    !mount.target.startsWith('/var/lib/docker/')).sort((a, b) => a.target.localeCompare(b.target));
}

type NetworkSample = Pick<HostInventory, 'interfaces' | 'collectedAtUnixMs'>;

function networkCounters(inventory: NetworkSample) {
  return inventory.interfaces.filter(item => item.state.toLowerCase() === 'up' &&
    !/^(?:lo$|br-|docker|veth|virbr)/u.test(item.name));
}

export function networkRate(inventory: NetworkSample, previous: NetworkSample | null) {
  if (!previous) return null;
  const elapsed = inventory.collectedAtUnixMs - previous.collectedAtUnixMs;
  if (elapsed < 1000 || elapsed > INTERVAL * 2) return null;
  const current = networkCounters(inventory);
  const before = new Map(networkCounters(previous).map(item => [item.name, item]));
  if (!current.length || current.length !== before.size) return null;
  let delta = 0;
  for (const item of current) {
    const older = before.get(item.name);
    if (!older || item.receivedBytes < older.receivedBytes || item.transmittedBytes < older.transmittedBytes) return null;
    delta += (item.receivedBytes - older.receivedBytes) + (item.transmittedBytes - older.transmittedBytes);
  }
  return Math.round(delta * 1000 / elapsed);
}

export function takePoint(overview: SystemOverview, inventory: HostInventory, previous: NetworkSample | null): HealthPoint {
  const mounts = trackedMounts(inventory.mounts);
  const keys = mounts.map(mountKey);
  const free: HealthPoint['free'] = [];
  for (const mount of mounts.slice(0, MAX_MOUNTS)) {
    const key = mountKey(mount);
    if (keys.indexOf(key) === keys.lastIndexOf(key)) free.push([key, mount.availableBytes]);
  }
  return {
    at: inventory.collectedAtUnixMs,
    uptime: overview.uptimeSeconds,
    cpu: overview.cpu.usagePercent,
    memory: 100 * overview.memory.usedBytes / overview.memory.totalBytes,
    network: networkRate(inventory, previous),
    free,
  };
}

function nonnegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}

function valid(point: HealthPoint) {
  return point && Number.isSafeInteger(point.at) && point.at > 0 && point.at < 8.64e15 &&
    nonnegative(point.uptime) && nonnegative(point.memory) && point.memory <= 100 &&
    (point.cpu === null || (nonnegative(point.cpu) && point.cpu <= 100)) &&
    (point.network === null || nonnegative(point.network)) &&
    Array.isArray(point.free) && point.free.length <= MAX_MOUNTS &&
    point.free.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(nonnegative));
}

export function readHistory(raw: string | null, now: number): HealthPoint[] {
  if (!raw || raw.length > MAX_STORAGE) return [];
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data) || data.length > LIMIT) return [];
    const result: HealthPoint[] = [];
    let last = -INTERVAL;
    for (const item of data as HealthPoint[]) {
      if (!valid(item) || item.at - last < INTERVAL) return [];
      last = item.at;
      if (item.at > now - RETENTION && item.at <= now) {
        const { at, uptime, cpu, memory, network, free } = item;
        result.push({ at, uptime, cpu, memory, network, free });
      }
    }
    return result;
  } catch {
    return [];
  }
}

interface RecordState {
  account: string;
  paused: boolean;
  transient: boolean;
  points: HealthPoint[];
}

function initial(account: string, now: number): RecordState {
  try {
    const raw = localStorage.getItem(account);
    return { account, paused: raw === 'paused', transient: false, points: readHistory(raw, now) };
  } catch {
    return { account, paused: false, transient: true, points: [] };
  }
}

function save(state: RecordState) {
  try {
    const text = state.paused ? 'paused' : JSON.stringify(state.points);
    if (text.length > MAX_STORAGE) return { ...state, transient: true };
    localStorage.setItem(state.account, text);
    return { ...state, transient: false };
  } catch {
    return { ...state, transient: true };
  }
}

// Consume only already-fetched samples. Keep trends out of the polling path
// until both resources are available and the next observation is due.
export function useHealthHistory(userId: string, data: DashboardData): HealthHistory {
  const account = healthStorageKey(userId);
  const [history, setHistory] = useState<RecordState | null>(null);
  const previous = useRef<NetworkSample | null>(null);
  const active = history?.account === account ? history : null;
  const { overview, inventory } = data;

  useEffect(() => {
    previous.current = null;
    const update = () => setHistory(initial(account, Date.now()));
    update();
    function onStorage(event: StorageEvent) {
      if (event.key === account || event.key === null) update();
    }
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [account]);

  useEffect(() => {
    if (!active || active.paused || !inventory.data || !overview.data ||
      inventory.phase !== 'ready' || overview.phase !== 'ready') return;
    const now = inventory.data.collectedAtUnixMs;
    const last = active.points.at(-1);
    if (last && now - last.at < INTERVAL) return;
    if (Math.abs(overview.data.collectedAtUnixMs - now) > 120_000) return;
    const point = takePoint(overview.data, inventory.data,
      last && overview.data.uptimeSeconds >= last.uptime ? previous.current : null);
    if (!valid(point)) return;
    previous.current = { interfaces: inventory.data.interfaces, collectedAtUnixMs: now };
    const points = active.points.filter(item => item.at > now - RETENTION);
    setHistory(save({ ...active, points: [...points, point].slice(-LIMIT) }));
  }, [active, inventory, overview]);

  return {
    paused: active?.paused ?? false,
    transient: active?.transient ?? false,
    points: active?.points ?? [],
    changeRecording() {
      if (!active) return;
      previous.current = null;
      setHistory(save({ ...active, points: [], paused: !active.paused }));
    },
  };
}

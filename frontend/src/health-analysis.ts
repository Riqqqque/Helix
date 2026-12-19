import type { MountInfo } from './control-api';
import type { DashboardData } from './dashboard-model';
import { formatBytes, formatPercent } from './format';
import { DAY, INTERVAL, MAX_MOUNTS, mountKey, trackedMounts, type HealthPoint } from './health-history';

export type Forecast =
  | { state: 'collecting' | 'stable' | 'variable' | 'full' }
  | { state: 'growing'; daily: number; daysLeft: number };

// One observation per three hours avoids overweighting a single burst. Pairwise
// slopes across the window tolerate occasional deletes and outlier readings.
export function forecast(mount: MountInfo, points: readonly HealthPoint[], now: number): Forecast {
  if (mount.availableBytes === 0) return { state: 'full' };
  const key = mountKey(mount);
  const samples: { at: number; free: number }[] = [];
  for (const point of points) {
    if (point.at < now - DAY * 7 || point.at > now) continue;
    const previous = samples.at(-1);
    if (previous && point.at - previous.at < INTERVAL * 12) continue;
    const free = point.free.find(entry => entry[0] === key)?.[1];
    if (free === undefined || free > mount.sizeBytes) continue;
    samples.push({ at: point.at, free });
  }
  const first = samples[0];
  const latest = samples.at(-1);
  if (!first || !latest || samples.length < 8 || latest.at - first.at < DAY || now - latest.at > DAY) {
    return { state: 'collecting' };
  }
  const slopes: number[] = [];
  for (const [index, item] of samples.entries()) {
    for (let j = index + 1; j < samples.length; j++) {
      const next = samples[j]!;
      if (next.at - item.at >= 6 * 60 * 60_000) slopes.push((item.free - next.free) / (next.at - item.at) * DAY);
    }
  }
  slopes.sort((a, b) => a - b);
  const daily = slopes[Math.floor(slopes.length / 2)];
  if (daily === undefined || slopes.length < 10) return { state: 'collecting' };
  if (daily <= 0) return { state: 'stable' };
  const lower = slopes[Math.floor(slopes.length / 4)]!;
  const upper = slopes[Math.floor(slopes.length * 3 / 4)]!;
  if (lower <= 0 || upper > lower * 4 || mount.availableBytes >= first.free) return { state: 'variable' };
  return { state: 'growing', daily, daysLeft: mount.availableBytes / daily };
}

export function capacityRows(data: DashboardData, points: readonly HealthPoint[]) {
  const inventory = data.inventory;
  if (!inventory.data || inventory.phase === 'error' || inventory.phase === 'stale') return [];
  const now = inventory.data.collectedAtUnixMs;
  return trackedMounts(inventory.data.mounts).map((mount, i) => ({
    mount,
    growth: i < MAX_MOUNTS ? forecast(mount, points, now) : null,
  })).sort((left, right) => right.mount.usePercent - left.mount.usePercent);
}

export function memoryGrowing(points: readonly HealthPoint[], now: number) {
  const recent = points.slice(-8);
  const first = recent[0];
  const last = recent.at(-1);
  if (!first || !last || recent.length < 8 || now - last.at > INTERVAL * 2 ||
    last.memory < 85 || last.memory - first.memory < 10) return false;
  return recent.slice(1).every((item, index) => {
    const previous = recent[index]!;
    return item.memory >= previous.memory && item.uptime > previous.uptime &&
      item.at - previous.at <= INTERVAL * 2;
  });
}

interface Concern {
  title: string;
  explanation: string;
  link: '#host' | '#storage' | '#servers' | '#network';
}

export function concerns(data: DashboardData, points: readonly HealthPoint[], rows: ReturnType<typeof capacityRows>): Concern[] {
  const result: Concern[] = [];
  for (const { mount, growth } of rows) {
    if (mount.usePercent >= 90 || mount.availableBytes === 0 || (growth?.state === 'growing' && growth.daysLeft < 30)) {
      result.push({
        title: mount.target + ' · ' + formatBytes(mount.availableBytes) + ' free',
        explanation: (mount.usePercent >= 90 || !mount.availableBytes ? formatPercent(mount.usePercent) + ' used. ' : 'Capacity may run out within 30 days. ') +
          'Check large folders and preserve a verified backup before cleanup.',
        link: '#storage',
      });
    }
  }
  const overview = data.overview.phase === 'ready' || data.overview.phase === 'refreshing' ? data.overview.data : null;
  if (overview) {
    const growing = memoryGrowing(points, overview.collectedAtUnixMs);
    if (growing || overview.memory.availableBytes < overview.memory.totalBytes * 0.1) {
      result.push({ title: growing ? 'Memory use is climbing' : 'Little memory available',
        explanation: formatBytes(overview.memory.availableBytes) + ' available. Check the largest processes and compare with active player counts. A trend cannot prove a leak.',
        link: '#host' });
    }
    if (overview.cpu.usagePercent !== null && overview.cpu.usagePercent >= 95) {
      result.push({ title: 'CPU utilization is high', explanation: 'Check the busiest processes. Compare against recent activity before changing resource limits.', link: '#host' });
    }
  }
  const inventory = data.inventory.phase === 'ready' || data.inventory.phase === 'refreshing' ? data.inventory.data : null;
  if (inventory) {
    for (const service of inventory.services) {
      if (service.active === 'failed' || service.state === 'failed') {
        result.push({ title: service.unit + ' failed', explanation: 'Check the service state and logs before attempting a restart.', link: '#host' });
      }
    }
    if (inventory.routes.some(route => route.destination === 'default' && route.linkDown)) {
      result.push({ title: 'A default route is down', explanation: 'Check which interface carries the active route. An alternate route may still be available.', link: '#network' });
    }
  }
  if (data.servers.phase === 'ready' || data.servers.phase === 'refreshing') {
    for (const server of data.servers.data ?? []) {
      if (server.status === 'failed') {
        result.push({ title: server.name + ' failed', explanation: 'Check recent console output and the last change to this server.', link: '#servers' });
      }
    }
  }
  const integration = data.integration.phase === 'ready' || data.integration.phase === 'refreshing' ? data.integration.data : null;
  if (integration) {
    for (const container of Object.values(integration.containers)) {
      if (container && (container.health === 'unhealthy' || container.oomKilled || !container.running || container.stateError)) {
        result.push({ title: container.name + ' needs attention',
          explanation: container.oomKilled ? 'The host recorded a memory kill. Check memory pressure before increasing limits.' : 'Inspect this Helix container and its health checks.',
          link: '#host' });
      } else if (container && container.restartCount >= 3) {
        result.push({ title: container.name + ' has restarted repeatedly',
          explanation: 'Docker recorded ' + container.restartCount + ' restarts over this container’s lifetime. Check log times for a recent restart loop.',
          link: '#host' });
      }
    }
    if (integration.availability === 'degraded') {
      result.push({ title: 'Partial host integration', explanation: 'Some host readings or controls may be unavailable. Check Helix services.', link: '#host' });
    }
  }
  return result;
}

export function growthSummary(growth: Forecast | null) {
  if (growth === null) return 'Live values only';
  switch (growth.state) {
    case 'collecting': return 'Gathering history';
    case 'full': return 'No free space';
    case 'stable': return 'No sustained growth';
    case 'variable': return 'Variable usage';
    case 'growing': {
      const { daysLeft } = growth;
      const horizon = daysLeft < 1 ? 'under a day' : daysLeft > 365 ? 'over a year' :
        daysLeft < 1.5 ? 'about one day' : 'about ' + Math.round(daysLeft) + ' days';
      return formatBytes(Math.max(1, Math.round(growth.daily))) + '/day · ' + horizon + ' left';
    }
  }
}

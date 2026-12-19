import render from 'preact-render-to-string';
import { describe, expect, it } from 'vitest';
import type { HostInventory, InterfaceInfo, ManagedServer, MountInfo } from './control-api';
import type { HostIntegration } from './host-api';
import type { SystemOverview } from './types';
import type { DashboardData } from './dashboard-model';
import { capacityRows, concerns, forecast, growthSummary, memoryGrowing } from './health-analysis';
import { HealthCenter, Trend } from './health-center';
import {
  DAY, INTERVAL, healthStorageKey, mountKey, networkRate, readHistory, takePoint, trackedMounts, type HealthPoint,
} from './health-history';

const GiB = 1024 ** 3;
const now = 1720000000000;
const drive: MountInfo = {
  target: '/fixture', source: '/dev/private-sample', fileSystem: 'ext4', sizeBytes: 200 * GiB,
  usedBytes: 180 * GiB, availableBytes: 20 * GiB, usePercent: 90, readOnly: false,
};

function history(count: number, interval: number, growth: number): HealthPoint[] {
  return Array.from({ length: count }, (_, index) => {
    const age = interval * (count - 1 - index);
    return { at: now - age, uptime: (now - age) / 1000, cpu: 50, memory: 75 + index * 2,
      network: null, free: [[mountKey(drive), drive.availableBytes + growth * age / DAY]] };
  });
}

const inventory = { collectedAtUnixMs: now, services: [{ unit: 'inactive', active: 'inactive', state: 'dead' }],
  routes: [], interfaces: [], mounts: [drive] } as unknown as HostInventory;
const overview = { collectedAtUnixMs: now, cpu: { usagePercent: 60 },
  memory: { totalBytes: 100, usedBytes: 60, availableBytes: 40 }, uptimeSeconds: 1234 } as SystemOverview;
const data: DashboardData = {
  inventory: { phase: 'ready', data: inventory, error: null },
  overview: { phase: 'ready', data: overview, error: null },
  servers: { phase: 'ready', data: [], error: null },
  integration: { phase: 'ready', data: { availability: 'ready', containers: {} } as HostIntegration, error: null },
  refresh: async () => {}, isRefreshing: false, refreshIntervalMs: 1000,
};

describe('Health history', () => {
  it('isolates users and stores numerical observations without source, path or host names', () => {
    expect(healthStorageKey('a/b')).not.toBe(healthStorageKey('a%2Fb'));
    const observation = takePoint(overview, inventory, null);
    const raw = JSON.stringify([observation]);
    expect(raw).not.toContain(drive.target);
    expect(raw).not.toContain(drive.source);
    expect(readHistory(raw, now)).toEqual([observation]);
    expect(readHistory(raw, now + 7 * DAY)).toEqual([]);
    expect(readHistory(raw, now - 1)).toEqual([]);
  });

  it('rejects malformed, oversized, unsorted or implausible stored observations', () => {
    const point = takePoint(overview, inventory, null);
    expect(readHistory('bad', now)).toEqual([]);
    expect(readHistory(' '.repeat(513 * 1024), now)).toEqual([]);
    expect(readHistory(JSON.stringify([{ ...point, memory: 150 }]), now)).toEqual([]);
    expect(readHistory(JSON.stringify([{ ...point, free: [[123, -1]] }]), now)).toEqual([]);
    expect(readHistory(JSON.stringify([point, point]), now)).toEqual([]);
    expect(readHistory(JSON.stringify(Array(673).fill(point)), now)).toEqual([]);
  });

  it('skips virtual disks, read-only media and ambiguous history keys', () => {
    expect(trackedMounts([drive, { ...drive, readOnly: true }, { ...drive, fileSystem: 'tmpfs' }])).toEqual([drive]);
    expect(takePoint(overview, { ...inventory, mounts: [drive, drive] }, null).free).toEqual([]);
  });

  it('calculates network throughput without loopback, offline gaps or reset counters', () => {
    function network(receivedBytes: number, at: number, name = 'eth0') {
      const item = { name, receivedBytes, transmittedBytes: 10, state: 'UP' } as InterfaceInfo;
      return { collectedAtUnixMs: at, interfaces: [item, { ...item, name: 'lo' }] };
    }
    const original = network(20, now);
    expect(networkRate(network(100, now + 2000), original)).toBe(40);
    expect(networkRate(network(19, now + 2000), original)).toBeNull();
    expect(networkRate(network(90, now + 2000, 'eth1'), original)).toBeNull();
    expect(networkRate(network(90, now + DAY), original)).toBeNull();
    expect(networkRate(network(90, now + INTERVAL), null)).toBeNull();
  });
});

describe('Health findings', () => {
  it('requires a full day, distinguishes stable drives and tolerates individual outliers', () => {
    const samples = history(9, DAY / 8, GiB);
    expect(forecast(drive, samples.slice(1), now)).toEqual({ state: 'collecting' });
    expect(forecast(drive, samples, now)).toEqual({ state: 'growing', daily: GiB, daysLeft: 20 });
    samples[4]!.free[0]![1] += 15 * GiB;
    expect(growthSummary(forecast(drive, samples, now))).toContain('20 days');
    expect(forecast({ ...drive, sizeBytes: 400 * GiB }, samples, now)).toEqual({ state: 'collecting' });
    expect(forecast(drive, history(9, DAY / 8, 0), now)).toEqual({ state: 'stable' });
    expect(forecast(drive, history(9, DAY / 8, -GiB), now)).toEqual({ state: 'stable' });
    expect(forecast({ ...drive, availableBytes: 0 }, [], now)).toEqual({ state: 'full' });
  });

  it('requires sustained memory growth and drops the warning across a reboot or long gap', () => {
    const samples = history(8, INTERVAL, 0);
    expect(memoryGrowing(samples, now)).toBe(true);
    expect(memoryGrowing(samples, now + DAY)).toBe(false);
    samples[6]!.uptime = 0;
    expect(memoryGrowing(samples, now)).toBe(false);
    expect(memoryGrowing(history(8, DAY / 8, 0), now)).toBe(false);
  });

  it('does not flag intentionally stopped workloads, and withholds stale findings', () => {
    const state: DashboardData = {
      ...data,
      servers: { ...data.servers, data: [
        { name: 'Retired', status: 'manager_stopped' } as ManagedServer,
        { name: 'Missed startup', status: 'failed' } as ManagedServer,
      ] },
    };
    const issues = concerns(state, [], capacityRows(state, []));
    expect(issues.map(item => item.title)).toEqual(['/fixture · 20 GiB free', 'Missed startup failed']);
    state.servers.phase = 'stale';
    state.inventory = { ...state.inventory, phase: 'stale' };
    expect(concerns(state, [], capacityRows(state, []))).toEqual([]);
  });

  it('shows failed services, disrupted routes, unhealthy containers and high resource pressure', () => {
    const state: DashboardData = {
      ...data,
      inventory: { ...data.inventory, data: { ...inventory, routes: [{ destination: 'default', linkDown: true }],
        services: [{ active: 'failed', unit: 'site.service' }] } as HostInventory },
      integration: { ...data.integration, data: { availability: 'degraded', containers: {
        dashboard: { name: 'Dashboard', running: true, health: 'unhealthy' },
        gateway: { name: 'Gateway', running: true, health: 'healthy', restartCount: 4 },
      } } as unknown as HostIntegration },
      overview: { ...data.overview, data: { ...overview, cpu: { usagePercent: 98, logicalCores: 2 } } },
    };
    const titles = concerns(state, [], []).map(item => item.title);
    expect(titles).toContain('site.service failed');
    expect(titles).toContain('A default route is down');
    expect(titles).toContain('Dashboard needs attention');
    expect(titles).toContain('Gateway has restarted repeatedly');
    expect(titles).toContain('CPU utilization is high');
  });

  it('labels stale data, shows observation gaps and reports paused recording', () => {
    const html = render(<HealthCenter data={{ ...data, inventory: { ...data.inventory, phase: 'error' } }}
      history={{ paused: true, points: [], transient: false, changeRecording: () => {} }} />);
    expect(html).toContain('Partial');
    expect(html).toContain('Resume history');
    expect(html).not.toContain('No issues detected');
    const chart = render(<Trend points={history(3, INTERVAL * 4, 0)} channel="memory" />);
    expect(chart.match(/h0\.1/gu)).toHaveLength(3);
  });
});

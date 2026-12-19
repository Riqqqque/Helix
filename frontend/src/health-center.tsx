import { memo } from 'preact/compat';
import { useMemo, useState } from 'preact/hooks';
import type { DashboardData } from './dashboard-model';
import { PageHead, ProgressBar, toneForPercent } from './dashboard-ui';
import { formatBytes, formatPercent, formatTimestamp } from './format';
import { capacityRows, concerns, growthSummary } from './health-analysis';
import { DAY, INTERVAL, MAX_MOUNTS, type HealthHistory, type HealthPoint } from './health-history';
import { Icon } from './icons';
import { DriveReadings } from './health-drives';
import './health-center.css';

type Channel = 'cpu' | 'memory' | 'network';
const channels = { cpu: 'CPU', memory: 'Memory', network: 'Network traffic' } as const;
const destinations = { '#host': 'Host', '#servers': 'Servers', '#network': 'Network', '#storage': 'Storage' };

function metric(key: Channel, value: number) {
  return key === 'network' ? formatBytes(value) + '/s' : formatPercent(value);
}

export function Trend({ points, channel }: { points: readonly HealthPoint[]; channel: Channel }) {
  const first = points[0]?.at ?? 0;
  const last = points.at(-1)?.at ?? first;
  const values = points.flatMap(p => p[channel] === null ? [] : [p[channel]]);
  const max = values.length ? Math.max(...values) : 0;
  const scale = channel === 'network' ? Math.max(1, max) : 100;
  let previous = 0;
  const path = points.map(point => {
    const value = point[channel];
    if (value === null) {
      previous = 0;
      return '';
    }
    const x = 3 + 294 * (point.at - first) / Math.max(1, last - first);
    const y = 67 - 64 * value / scale;
    const start = !previous || point.at - previous > INTERVAL * 2;
    previous = point.at;
    return (start ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1) + (start ? 'h0.1' : '');
  }).join(' ');
  const name = channels[channel];
  const latest = points.at(-1)?.[channel];
  return <article class={'health-trend health-trend--' + channel}>
    <header><h3>{name}</h3><strong>{latest == null ? '—' : metric(channel, latest)}</strong></header>
    {values.length > 1
      ? <svg viewBox="0 0 300 70" role="img" aria-label={name + ' history, peak ' + metric(channel, max)}>
        <path d="M0 3H300 M0 35H300 M0 67H300" stroke="var(--line)" fill="none" />
        <path d={path} stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none" />
      </svg>
      : <span>Waiting for two readings</span>}
    <small>{values.length ? 'Peak ' + metric(channel, max) + ' · ' + values.length + ' samples' : 'No measurements yet'}</small>
  </article>;
}

const HistoryCharts = memo(function HistoryCharts({ points }: { points: readonly HealthPoint[] }) {
  const [days, setDays] = useState(1);
  const latest = points.at(-1);
  const shown = useMemo(() => points.filter(point => point.at >= (latest?.at ?? 0) - days * DAY), [days, latest, points]);
  return <section class="surface health-panel">
    <header><h2>Host trends</h2><div class="health-period">
      {[1, 7].map(value => <button type="button" key={value} aria-pressed={days === value}
        class="button button--quiet" onClick={() => setDays(value)}>{value === 1 ? '24 hours' : '7 days'}</button>)}
    </div></header>
    <p>Latest recorded samples. Network combines incoming and outgoing traffic on active interfaces. Gaps indicate missing readings.</p>
    <div class="health-charts">
      {(['cpu', 'memory', 'network'] as const).map(channel => <Trend key={channel} channel={channel} points={shown} />)}
    </div>
    {latest && <small>{formatTimestamp(shown[0]!.at)} – {formatTimestamp(latest.at)}</small>}
  </section>;
});

export function HealthCenter({ data, history, csrfToken }: { data: DashboardData; history: HealthHistory; csrfToken?: string }) {
  const [clear, setClear] = useState(false);
  const rows = useMemo(() => capacityRows(data, history.points), [data.inventory, history.points]);
  const findings = concerns(data, history.points, rows);
  const resources = { Overview: data.overview, Inventory: data.inventory, Servers: data.servers, Integration: data.integration };
  const missing = Object.entries(resources).filter(([, value]) => !value.data || value.phase === 'error' || value.phase === 'stale')
    .map(([label]) => label);
  const needsData = missing.length > 0;
  const total = findings.length;
  return <div class="page page--health">
    <PageHead title="Health" detail="Host resources, capacity forecasts and service failures."
      actions={<button type="button" class="button button--quiet" disabled={data.isRefreshing}
        onClick={() => void data.refresh()}><Icon name="refresh" size={15} />Refresh</button>} />
    {needsData && <div class="health-missing" role="status">Waiting for current readings from {missing.join(', ')}. Only available sources are checked.</div>}
    <section class="surface health-panel">
      <header>
        <h2>{total ? 'Needs attention' : needsData ? 'Checking available sources' : 'No issues detected in current checks'}</h2>
        <span class={'health-count' + (total || needsData ? ' is-warning' : '')}>
          <Icon size={15} name={total || needsData ? 'warning' : 'check'} />{total ? total + (total === 1 ? ' finding' : ' findings') : needsData ? 'Partial' : 'Clear'}
        </span>
      </header>
      <p>Checks CPU and memory pressure, writable storage, failed services and game servers, Helix containers and default routes.</p>
      {total > 0 && <div class="health-issues">
        {findings.map(({ title, explanation, link }, i) => <article key={link + i}>
          <div><strong>{title}</strong><p>{explanation}</p></div>
          <a href={link}>{destinations[link]} <Icon name="chevron" size={14} /></a>
        </article>)}
      </div>}
    </section>
    <HistoryCharts points={history.points} />
    <section class="surface health-panel">
      <header><h2>Storage outlook</h2><a href="#storage">Open Storage <Icon name="chevron" size={14} /></a></header>
      <p>Estimates need at least a day of readings across multiple hours. They assume recent growth continues. Variable usage and cleanup can change the forecast.</p>
      {rows.length === 0 && <p>No current writable mount readings.</p>}
      <div class="health-disks">
        {rows.map(({ mount, growth }) => <article key={mount.target}>
          <div><strong>{mount.target}</strong><small>{formatBytes(mount.availableBytes)} free of {formatBytes(mount.sizeBytes)}</small></div>
          <div class="health-bar"><span>{formatPercent(mount.usePercent)} used</span>
            <ProgressBar value={mount.usePercent} tone={toneForPercent(mount.usePercent)} /></div>
          <span>{history.paused && growth?.state !== 'full' ? 'History paused' : growthSummary(growth)}</span>
        </article>)}
      </div>
      {rows.length > MAX_MOUNTS && <small>Forecasts cover up to {MAX_MOUNTS} writable mounts by path.</small>}
    </section>
    {csrfToken && <DriveReadings csrfToken={csrfToken} />}
    <section class="surface health-panel">
      <header><h2>History on this device</h2>
        {history.paused
          ? <button type="button" class="button button--quiet" onClick={history.changeRecording}>Resume history</button>
          : !clear ? <button type="button" class="button button--quiet" onClick={() => setClear(true)}>Pause and clear…</button>
            : <div class="health-period">
              <button type="button" class="button button--quiet" onClick={() => setClear(false)}>Cancel</button>
              <button type="button" class="button button--danger" onClick={() => {
                setClear(false);
                history.changeRecording();
              }}>Clear history and pause</button>
            </div>}
      </header>
      <p>{history.paused ? 'Recording is paused. Current health checks still run.' :
        'Helix keeps up to seven days of numerical readings in this browser for your account. Samples come from the dashboard about every 15 minutes while it is open and refreshing.'}</p>
      {clear && !history.paused && <p role="alert">This clears the chart and forecast history for this account on this device.</p>}
      {history.transient && <p role="alert">Browser storage is unavailable. History changes may only last in this tab.</p>}
    </section>
  </div>;
}

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { InlineError } from './dashboard-ui';
import { formatDuration, formatTimestamp } from './format';
import { Icon } from './icons';
import {
  PLAYER_RANGES,
  PLAYER_RANGE_LABELS,
  axisLabelIndexes,
  busiestCell,
  changeLabel,
  chartMaximum,
  chartStep,
  foldHeatmap,
  getPlayerAnalytics,
  stepArea,
  stepSegments,
  type HeatCell,
  type PlayerAnalytics,
  type PlayerRange,
  type PlayerSeriesPoint,
} from './player-analytics-api';
import './player-analytics.css';

const REFRESH_MS = 60_000;
const CHART_HEIGHT = 260;
const MARGIN = { top: 12, right: 12, bottom: 26, left: 34 };

function wholeNumber(value: number): string {
  return Math.round(value).toLocaleString();
}

function oneDecimal(value: number): string {
  return value.toLocaleString(undefined, { maximumFractionDigits: 1 });
}

function axisLabel(unixMs: number, range: PlayerRange): string {
  const date = new Date(unixMs);
  if (range === '24h') return date.toLocaleTimeString(undefined, { hour: 'numeric' });
  if (range === '1y') return date.toLocaleDateString(undefined, { month: 'short', year: '2-digit' });
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function bucketLabel(seconds: number): string {
  if (seconds >= 86_400) return 'day';
  if (seconds >= 3_600) return `${seconds / 3_600} hours`;
  return `${seconds / 60} minutes`;
}

function dayName(weekday: number): string {
  return new Date(2023, 0, 1 + weekday).toLocaleDateString(undefined, { weekday: 'long' });
}

function hourName(hour: number): string {
  return new Date(2023, 0, 1, hour).toLocaleTimeString(undefined, { hour: 'numeric' });
}

function Stat({ label, value, detail, change }: { label: string; value: string; detail: string; change?: string | null }) {
  return (
    <div class="player-stat">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
      {change !== null && change !== undefined && <small class="player-stat__change">{change}</small>}
    </div>
  );
}

function PlayerTimeline({ data }: { data: PlayerAnalytics }) {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const [active, setActive] = useState<number | null>(null);
  useEffect(() => {
    const element = frame.current;
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined) setWidth(Math.max(280, entry.contentRect.width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const points = data.series;
  const plotWidth = width - MARGIN.left - MARGIN.right;
  const plotHeight = CHART_HEIGHT - MARGIN.top - MARGIN.bottom;
  const maximum = chartMaximum(points.map((point) => point.peak));
  const step = chartStep(maximum);
  const slot = plotWidth / Math.max(1, points.length);
  const x = (index: number): number => MARGIN.left + index * slot;
  const y = (value: number): number => MARGIN.top + plotHeight - (value / maximum) * plotHeight;
  const lines = stepSegments(points.map((point, index) => ({ x: x(index), y: point.peak === null ? null : y(point.peak) })), slot);
  const baseline = y(0);
  const ticks: number[] = [];
  for (let tick = 0; tick <= maximum; tick += step) ticks.push(tick);
  const labels = points.map((point) => axisLabel(point.unixMs, data.range));
  const labelIndexes = axisLabelIndexes(labels, Math.floor(plotWidth / 90));
  const hovered: PlayerSeriesPoint | undefined = active === null ? undefined : points[active];
  const pointAt = (clientX: number, left: number): number =>
    Math.max(0, Math.min(points.length - 1, Math.floor((clientX - left - MARGIN.left) / slot)));
  return (
    <div class="player-timeline" ref={frame}>
      <svg
        width={width}
        height={CHART_HEIGHT}
        role="img"
        tabIndex={0}
        aria-label={`Players online, ${PLAYER_RANGE_LABELS[data.range].toLowerCase()}. Peak ${data.summary.peak ?? 0}. Use the left and right arrow keys to read each point, or open the table below.`}
        onPointerMove={(event) => setActive(pointAt(event.clientX, event.currentTarget.getBoundingClientRect().left))}
        onPointerLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          const move = event.key === 'ArrowLeft' ? -1 : 1;
          setActive((current) => Math.max(0, Math.min(points.length - 1, (current ?? points.length - 1) + (current === null ? 0 : move))));
        }}
      >
        <defs>
          <pattern id="player-offline" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="2" height="6" class="player-timeline__hatch" />
          </pattern>
        </defs>
        {ticks.map((tick) => (
          <g key={tick}>
            <line class="player-timeline__grid" x1={MARGIN.left} x2={width - MARGIN.right} y1={y(tick)} y2={y(tick)} />
            <text class="player-timeline__axis" x={MARGIN.left - 8} y={y(tick) + 4} text-anchor="end">{tick}</text>
          </g>
        ))}
        {points.map((point, index) => (
          point.peak === null && point.downMinutes > 0
            ? <rect key={point.unixMs} x={x(index)} y={MARGIN.top} width={Math.ceil(slot)} height={plotHeight} fill="url(#player-offline)" />
            : null
        ))}
        {lines.map((path) => <path key={`area-${path}`} class="player-timeline__area" d={stepArea(path, baseline)} />)}
        {lines.map((path) => <path key={path} class="player-timeline__line" d={path} />)}
        {labelIndexes.map((index) => (
          <text key={index} class="player-timeline__axis" x={x(index)} y={CHART_HEIGHT - 6}>{labels[index]}</text>
        ))}
        {hovered !== undefined && active !== null && (
          <line class="player-timeline__cursor" x1={x(active) + slot / 2} x2={x(active) + slot / 2} y1={MARGIN.top} y2={baseline} />
        )}
      </svg>
      {hovered !== undefined && active !== null && (
        <div
          class="player-timeline__tip"
          role="status"
          style={{ left: `${Math.min(width - 190, Math.max(0, x(active) + 12))}px` }}
        >
          <small>{formatTimestamp(hovered.unixMs)}</small>
          {hovered.peak === null
            ? <strong>{hovered.downMinutes > 0 ? 'Server offline' : 'Not measured'}</strong>
            : (
              <>
                <strong>{hovered.peak} {hovered.peak === 1 ? 'player' : 'players'}</strong>
                <small>Average {oneDecimal(hovered.average ?? 0)}</small>
                {hovered.downMinutes > 0 && <small>Offline for {hovered.downMinutes} min</small>}
              </>
            )}
        </div>
      )}
    </div>
  );
}

function BusyTimes({ cells }: { cells: HeatCell[] }) {
  const [active, setActive] = useState<HeatCell | null>(null);
  const lookup = useMemo(() => new Map(cells.map((cell) => [cell.weekday * 24 + cell.hour, cell])), [cells]);
  const strongest = Math.max(0, ...cells.map((cell) => cell.average));
  const level = (cell: HeatCell | undefined): number => {
    if (cell === undefined || cell.average <= 0 || strongest <= 0) return 0;
    return Math.max(1, Math.ceil((cell.average / strongest) * 4));
  };
  const days = [1, 2, 3, 4, 5, 6, 0];
  const hours = Array.from({ length: 24 }, (_, hour) => hour);
  return (
    <section class="player-card">
      <header>
        <h3>When players are on</h3>
        <p>Average players by day and hour over the last 4 weeks, in your local time.</p>
      </header>
      <div class="player-heatmap" onPointerLeave={() => setActive(null)}>
        <span />
        {hours.map((hour) => <span key={hour} class="player-heatmap__hour">{hour % 6 === 0 ? hourName(hour) : ''}</span>)}
        {days.map((day) => [
          <span key={`label-${day}`} class="player-heatmap__day">{dayName(day).slice(0, 3)}</span>,
          ...hours.map((hour) => {
            const cell = lookup.get(day * 24 + hour);
            return (
              <span
                key={`${day}-${hour}`}
                class={`player-heatmap__cell player-heatmap__cell--${level(cell)}`}
                onPointerEnter={() => setActive(cell ?? null)}
                title={`${dayName(day)} ${hourName(hour)}: ${cell === undefined ? 'no data' : `about ${oneDecimal(cell.average)} players, up to ${cell.peak}`}`}
              />
            );
          }),
        ])}
      </div>
      <footer class="player-heatmap__footer">
        <span class="player-heatmap__readout" role="status">
          {active === null
            ? 'Point at a square for details.'
            : `${dayName(active.weekday)} ${hourName(active.hour)}: about ${oneDecimal(active.average)} players, up to ${active.peak}`}
        </span>
        <span class="player-heatmap__legend" aria-hidden="true">
          Quiet
          {[1, 2, 3, 4].map((step) => <i key={step} class={`player-heatmap__cell player-heatmap__cell--${step}`} />)}
          Busy
        </span>
      </footer>
    </section>
  );
}

function PlayerTable({ data }: { data: PlayerAnalytics }) {
  const longest = Math.max(1, ...data.players.map((player) => player.playtimeSeconds));
  return (
    <section class="player-card">
      <header>
        <h3>Who played</h3>
        <p>Ranked by time played in this period. Times come from join and leave messages in the console.</p>
      </header>
      {data.players.length === 0
        ? <p class="player-card__empty">Nobody has joined in this period yet.</p>
        : (
          <div class="player-table-frame">
            <table class="player-table">
              <thead>
                <tr><th scope="col">Player</th><th scope="col">Time played</th><th scope="col">Sessions</th><th scope="col">Last seen</th><th scope="col">First seen</th></tr>
              </thead>
              <tbody>
                {data.players.map((player) => (
                  <tr key={player.name}>
                    <th scope="row">
                      {player.name}
                      {player.online && <span class="player-table__online">Online</span>}
                    </th>
                    <td>
                      <span class="player-table__time">{formatDuration(player.playtimeSeconds)}</span>
                      <span class="player-table__meter" aria-hidden="true"><i style={{ width: `${(player.playtimeSeconds / longest) * 100}%` }} /></span>
                    </td>
                    <td>{player.sessions}</td>
                    <td>{player.online ? 'Now' : formatTimestamp(player.lastSeenUnixMs)}</td>
                    <td>{player.firstSeenUnixMs === null ? 'Unknown' : formatTimestamp(player.firstSeenUnixMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </section>
  );
}

function TimelineTable({ data }: { data: PlayerAnalytics }) {
  const rows = data.series.filter((point) => point.peak !== null || point.downMinutes > 0);
  return (
    <details class="player-data-table">
      <summary>Show these numbers as a table</summary>
      <div class="player-table-frame">
        <table class="player-table">
          <thead><tr><th scope="col">Time</th><th scope="col">Peak</th><th scope="col">Average</th><th scope="col">Offline</th></tr></thead>
          <tbody>
            {rows.map((point) => (
              <tr key={point.unixMs}>
                <th scope="row">{formatTimestamp(point.unixMs)}</th>
                <td>{point.peak ?? '-'}</td>
                <td>{point.average === null ? '-' : oneDecimal(point.average)}</td>
                <td>{point.downMinutes > 0 ? `${point.downMinutes} min` : '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function PlayerAnalyticsPanel({
  serverId,
  csrfToken,
  onSessionError,
}: {
  serverId: string;
  csrfToken: string;
  onSessionError: (error: unknown) => boolean;
}) {
  const [range, setRange] = useState<PlayerRange>('7d');
  const [data, setData] = useState<PlayerAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    const controller = new AbortController();
    const load = async (): Promise<void> => {
      setLoading(true);
      try {
        const next = await getPlayerAnalytics(serverId, range, csrfToken, controller.signal);
        if (controller.signal.aborted) return;
        setData(next);
        setError(null);
      } catch (requestError) {
        if (controller.signal.aborted) return;
        if (!onSessionError(requestError)) {
          setError(requestError instanceof Error ? requestError.message : 'Player analytics could not be loaded.');
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          timer = window.setTimeout(() => void load(), REFRESH_MS);
        }
      }
    };
    void load();
    return () => {
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [csrfToken, onSessionError, range, serverId]);

  const cells = useMemo(() => foldHeatmap(data?.heatmap ?? []), [data?.heatmap]);
  const busiest = cells.length >= 24 ? busiestCell(cells) : null;
  const summary = data?.summary;
  const previous = data?.previous;
  const started = data?.trackingSinceUnixMs ?? null;
  const rangeStart = data?.series[0]?.unixMs ?? 0;
  const partial = started !== null && started > rangeStart;

  return (
    <section class="server-tool player-analytics" aria-busy={loading}>
      <div class="tool-head">
        <div>
          <h2>Players</h2>
          <p>Helix counts players every minute, even when this page is closed.</p>
        </div>
        <div class="player-ranges" role="group" aria-label="Time range">
          {PLAYER_RANGES.map((option) => (
            <button
              key={option}
              type="button"
              class={option === range ? 'is-active' : ''}
              aria-pressed={option === range}
              title={PLAYER_RANGE_LABELS[option]}
              onClick={() => setRange(option)}
            >
              {option}
            </button>
          ))}
        </div>
      </div>
      <InlineError message={error} />
      {data === null || summary === undefined
        ? <div class="detail-loading">{error === null && <span>Loading player numbers…</span>}</div>
        : !data.supported
          ? <p class="player-card__empty">Player analytics are available for Minecraft servers.</p>
          : (
            <div class={loading ? 'player-analytics__body is-refreshing' : 'player-analytics__body'}>
              <div class="player-stats">
                <Stat
                  label="Online now"
                  value={data.now.online ? wholeNumber(data.now.players ?? 0) : 'Offline'}
                  detail={data.now.online
                    ? data.now.names.length > 0 ? data.now.names.slice(0, 4).join(', ') + (data.now.names.length > 4 ? ` +${data.now.names.length - 4} more` : '') : `of ${wholeNumber(data.now.maxPlayers ?? 0)} slots`
                    : 'The server is not answering'}
                />
                <Stat
                  label="Most at once"
                  value={summary.peak === null ? '-' : wholeNumber(summary.peak)}
                  detail={summary.peakAtUnixMs === null || summary.peak === 0 ? 'No players yet' : formatTimestamp(summary.peakAtUnixMs)}
                  change={changeLabel(summary.peak, previous?.peak)}
                />
                <Stat
                  label="Average online"
                  value={summary.average === null ? '-' : oneDecimal(summary.average)}
                  detail="While the server was up"
                  change={changeLabel(summary.average, previous?.average)}
                />
                <Stat
                  label="Different players"
                  value={wholeNumber(summary.uniquePlayers)}
                  detail={`${wholeNumber(data.newPlayers)} new · ${wholeNumber(summary.sessions)} ${summary.sessions === 1 ? 'session' : 'sessions'}`}
                  change={changeLabel(summary.uniquePlayers, previous?.uniquePlayers)}
                />
                <Stat
                  label="Hours played"
                  value={oneDecimal(summary.playerHours)}
                  detail={summary.averageSessionSeconds === null ? 'All players combined' : `About ${formatDuration(summary.averageSessionSeconds)} per session`}
                  change={changeLabel(summary.playerHours, previous?.playerHours)}
                />
                <Stat
                  label="Uptime"
                  value={summary.uptimePercent === null ? '-' : `${oneDecimal(summary.uptimePercent)}%`}
                  detail="Share of measured time online"
                />
              </div>
              {busiest !== null && (
                <p class="player-insight">
                  <Icon name="activity" size={15} />
                  <span>Usually busiest on <strong>{dayName(busiest.weekday)}s around {hourName(busiest.hour)}</strong>, with about {oneDecimal(busiest.average)} players on.</span>
                </p>
              )}
              {started === null
                ? <p class="player-note"><Icon name="clock" size={14} /><span>Counting starts within a minute. The first numbers will appear here soon.</span></p>
                : partial && <p class="player-note"><Icon name="clock" size={14} /><span>Helix started counting on {formatTimestamp(started)}, so this period is only partly measured.</span></p>}
              <section class="player-card">
                <header>
                  <h3>Players online</h3>
                  <p>The most players on at once in each {bucketLabel(data.bucketSeconds)}. Striped areas mean the server was offline; blank areas were not measured.</p>
                </header>
                <PlayerTimeline data={data} />
                <TimelineTable data={data} />
              </section>
              <BusyTimes cells={cells} />
              <PlayerTable data={data} />
            </div>
          )}
    </section>
  );
}

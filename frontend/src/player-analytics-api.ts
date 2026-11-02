import { ApiError, expectArray, expectBoolean, expectNumber, expectRecord, expectString, requestJson } from './api';

export const PLAYER_RANGES = ['24h', '7d', '30d', '90d', '1y'] as const;
export type PlayerRange = (typeof PLAYER_RANGES)[number];

export const PLAYER_RANGE_LABELS: Record<PlayerRange, string> = {
  '24h': 'Last 24 hours',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  '1y': 'Last year',
};

export interface PlayerSummary {
  peak: number | null;
  peakAtUnixMs: number | null;
  average: number | null;
  playerHours: number;
  uniquePlayers: number;
  sessions: number;
  averageSessionSeconds: number | null;
  uptimePercent: number | null;
}

export interface PlayerSeriesPoint {
  unixMs: number;
  peak: number | null;
  average: number | null;
  onlineMinutes: number;
  downMinutes: number;
}

export interface PlayerHeatPoint {
  unixMs: number;
  average: number;
  peak: number;
}

export interface PlayerRow {
  name: string;
  online: boolean;
  sessions: number;
  playtimeSeconds: number;
  lastSeenUnixMs: number;
  firstSeenUnixMs: number | null;
}

export interface PlayerAnalytics {
  supported: boolean;
  range: PlayerRange;
  bucketSeconds: number;
  generatedAtUnixMs: number;
  trackingSinceUnixMs: number | null;
  coveragePercent: number;
  now: { online: boolean; players: number | null; maxPlayers: number | null; names: string[] };
  summary: PlayerSummary;
  newPlayers: number;
  previous: PlayerSummary | null;
  series: PlayerSeriesPoint[];
  heatmap: PlayerHeatPoint[];
  players: PlayerRow[];
}

const CONTEXT = 'Player analytics';

function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function count(record: Record<string, unknown>, key: string): number {
  return expectNumber(record, key, CONTEXT, { minimum: 0 });
}

function parseSummary(value: unknown): PlayerSummary {
  const root = expectRecord(value, CONTEXT);
  return {
    peak: optionalNumber(root.peak),
    peakAtUnixMs: optionalNumber(root.peak_at_unix_ms),
    average: optionalNumber(root.average),
    playerHours: count(root, 'player_hours'),
    uniquePlayers: count(root, 'unique_players'),
    sessions: count(root, 'sessions'),
    averageSessionSeconds: optionalNumber(root.average_session_seconds),
    uptimePercent: optionalNumber(root.uptime_percent),
  };
}

export function parsePlayerAnalytics(value: unknown): PlayerAnalytics {
  const root = expectRecord(value, CONTEXT);
  const range = expectString(root, 'range', CONTEXT);
  if (!PLAYER_RANGES.includes(range as PlayerRange)) throw new ApiError('Player analytics returned an unknown range.');
  const empty: PlayerAnalytics = {
    supported: false,
    range: range as PlayerRange,
    bucketSeconds: 0,
    generatedAtUnixMs: 0,
    trackingSinceUnixMs: null,
    coveragePercent: 0,
    now: { online: false, players: null, maxPlayers: null, names: [] },
    summary: { peak: null, peakAtUnixMs: null, average: null, playerHours: 0, uniquePlayers: 0, sessions: 0, averageSessionSeconds: null, uptimePercent: null },
    newPlayers: 0,
    previous: null,
    series: [],
    heatmap: [],
    players: [],
  };
  if (!expectBoolean(root, 'supported', CONTEXT)) return empty;
  const now = expectRecord(root.now, CONTEXT);
  const summary = expectRecord(root.summary, CONTEXT);
  return {
    ...empty,
    supported: true,
    bucketSeconds: count(root, 'bucket_seconds'),
    generatedAtUnixMs: count(root, 'generated_at_unix_ms'),
    trackingSinceUnixMs: optionalNumber(root.tracking_since_unix_ms),
    coveragePercent: count(root, 'coverage_percent'),
    now: {
      online: expectBoolean(now, 'online', CONTEXT),
      players: optionalNumber(now.players),
      maxPlayers: optionalNumber(now.max_players),
      names: expectArray(now, 'names', CONTEXT, 1_000).filter((name): name is string => typeof name === 'string'),
    },
    summary: parseSummary(summary),
    newPlayers: count(summary, 'new_players'),
    previous: root.previous === null || root.previous === undefined ? null : parseSummary(root.previous),
    series: expectArray(root, 'series', CONTEXT, 1_000).map((entry) => {
      const point = expectRecord(entry, CONTEXT);
      return {
        unixMs: count(point, 't'),
        peak: optionalNumber(point.peak),
        average: optionalNumber(point.average),
        onlineMinutes: count(point, 'online_minutes'),
        downMinutes: count(point, 'down_minutes'),
      };
    }),
    heatmap: expectArray(root, 'heatmap', CONTEXT, 1_000).map((entry) => {
      const point = expectRecord(entry, CONTEXT);
      return { unixMs: count(point, 't'), average: count(point, 'average'), peak: count(point, 'peak') };
    }),
    players: expectArray(root, 'players', CONTEXT, 200).map((entry) => {
      const player = expectRecord(entry, CONTEXT);
      return {
        name: expectString(player, 'name', CONTEXT),
        online: expectBoolean(player, 'online', CONTEXT),
        sessions: count(player, 'sessions'),
        playtimeSeconds: count(player, 'playtime_seconds'),
        lastSeenUnixMs: count(player, 'last_seen_unix_ms'),
        firstSeenUnixMs: optionalNumber(player.first_seen_unix_ms),
      };
    }),
  };
}

export function getPlayerAnalytics(
  id: string,
  range: PlayerRange,
  csrfToken: string,
  signal?: AbortSignal,
): Promise<PlayerAnalytics> {
  return requestJson(
    `/api/v1/servers/${encodeURIComponent(id)}/player-analytics?range=${range}`,
    parsePlayerAnalytics,
    { csrfToken, ...(signal === undefined ? {} : { signal }), timeoutMs: 20_000 },
  );
}

export interface HeatCell {
  weekday: number;
  hour: number;
  average: number;
  peak: number;
  hours: number;
}

/**
 * Folds hourly points into a week of day-by-hour cells in the viewer's local time.
 * A cell's average is across every matching hour seen, so one busy Saturday does
 * not stand in for all of them.
 */
export function foldHeatmap(points: readonly PlayerHeatPoint[]): HeatCell[] {
  const cells = new Map<number, HeatCell>();
  for (const point of points) {
    const date = new Date(point.unixMs);
    const weekday = date.getDay();
    const hour = date.getHours();
    const key = weekday * 24 + hour;
    const cell = cells.get(key) ?? { weekday, hour, average: 0, peak: 0, hours: 0 };
    cell.average += point.average;
    cell.peak = Math.max(cell.peak, point.peak);
    cell.hours += 1;
    cells.set(key, cell);
  }
  return [...cells.values()].map((cell) => ({ ...cell, average: cell.average / cell.hours }));
}

/** The busiest day and hour, once there is enough to call it a pattern. */
export function busiestCell(cells: readonly HeatCell[]): HeatCell | null {
  let best: HeatCell | null = null;
  for (const cell of cells) {
    if (cell.average > 0 && (best === null || cell.average > best.average)) best = cell;
  }
  return best;
}

/** A plain comparison such as `+12% vs previous period`, or null when not meaningful. */
export function changeLabel(current: number | null, previous: number | null | undefined): string | null {
  if (current === null || previous === null || previous === undefined) return null;
  if (previous === 0) return current === 0 ? 'No change' : null;
  const percent = Math.round(((current - previous) / previous) * 100);
  if (percent === 0) return 'No change';
  return `${percent > 0 ? '+' : ''}${percent}% vs previous period`;
}

/** Top of the chart's scale, with room for whole-number gridlines. */
export function chartMaximum(values: readonly (number | null)[]): number {
  const peak = Math.max(0, ...values.map((value) => value ?? 0));
  if (peak < 4) return 4;
  const step = chartStep(peak);
  return Math.ceil(peak / step) * step;
}

export function chartStep(maximum: number): number {
  for (const step of [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1_000]) {
    if (maximum / step <= 5) return step;
  }
  return Math.ceil(maximum / 5);
}

/**
 * SVG path segments for a step line: the count holds until the next reading, and
 * gaps stay gaps instead of being drawn as zero or bridged by a slope.
 */
export function stepSegments(
  points: readonly { x: number; y: number | null }[],
  width: number,
): string[] {
  const segments: string[] = [];
  let path = '';
  points.forEach((point, index) => {
    if (point.y === null) {
      if (path !== '') segments.push(path);
      path = '';
      return;
    }
    const nextX = points[index + 1]?.x ?? point.x + width;
    path += `${path === '' ? 'M' : 'L'}${point.x.toFixed(1)} ${point.y.toFixed(1)}L${nextX.toFixed(1)} ${point.y.toFixed(1)}`;
  });
  if (path !== '') segments.push(path);
  return segments;
}

/** Closes a step line down to the baseline so the fill is one shape with no seams. */
export function stepArea(segment: string, baseline: number): string {
  const xs = [...segment.matchAll(/[ML](-?[\d.]+) /gu)].map((match) => match[1] ?? '0');
  const first = xs[0] ?? '0';
  const last = xs[xs.length - 1] ?? first;
  return `${segment}L${last} ${baseline.toFixed(1)}L${first} ${baseline.toFixed(1)}Z`;
}

/** Indexes of the points to label: evenly spaced, and never the same text twice. */
export function axisLabelIndexes(labels: readonly string[], maximumLabels: number): number[] {
  const every = Math.max(1, Math.ceil(labels.length / Math.max(2, maximumLabels)));
  const indexes: number[] = [];
  let lastLabel: string | null = null;
  let lastIndex = -every;
  labels.forEach((label, index) => {
    if (label !== lastLabel && index - lastIndex >= every) {
      indexes.push(index);
      lastIndex = index;
    }
    lastLabel = label;
  });
  return indexes;
}

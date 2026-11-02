import render from 'preact-render-to-string';
import { describe, expect, it } from 'vitest';
import {
  axisLabelIndexes,
  busiestCell,
  changeLabel,
  chartMaximum,
  chartStep,
  foldHeatmap,
  parsePlayerAnalytics,
  stepArea,
  stepSegments,
} from './player-analytics-api';
import { PlayerAnalyticsPanel } from './player-analytics';

const summary = {
  peak: 12,
  peak_at_unix_ms: 1_790_000_000_000,
  average: 3.5,
  player_hours: 42.5,
  unique_players: 9,
  sessions: 30,
  average_session_seconds: 2_400,
  uptime_percent: 99.5,
  new_players: 2,
};

const response = {
  supported: true,
  range: '7d',
  bucket_seconds: 1_800,
  generated_at_unix_ms: 1_790_000_000_000,
  tracking_since_unix_ms: 1_789_000_000_000,
  coverage_percent: 100,
  now: { online: true, players: 2, max_players: 20, names: ['Alex', 'Steve'] },
  summary,
  previous: { ...summary, peak: 6 },
  series: [{ t: 1_790_000_000_000, peak: 4, average: 2.5, online_minutes: 30, down_minutes: 0 }],
  heatmap: [{ t: 1_790_000_000_000, average: 3, peak: 5 }],
  players: [{ name: 'Alex', online: true, sessions: 3, playtime_seconds: 3_600, last_seen_unix_ms: 1_790_000_000_000, first_seen_unix_ms: null }],
};

describe('player analytics', () => {
  it('parses a full response', () => {
    const parsed = parsePlayerAnalytics(response);
    expect(parsed.summary.peak).toBe(12);
    expect(parsed.newPlayers).toBe(2);
    expect(parsed.previous?.peak).toBe(6);
    expect(parsed.now.names).toEqual(['Alex', 'Steve']);
    expect(parsed.series[0]?.average).toBe(2.5);
    expect(parsed.players[0]?.firstSeenUnixMs).toBeNull();
  });

  it('accepts servers without analytics and rejects unknown ranges', () => {
    expect(parsePlayerAnalytics({ supported: false, range: '24h' }).supported).toBe(false);
    expect(() => parsePlayerAnalytics({ supported: false, range: '2d' })).toThrow();
  });

  it('averages each day and hour across weeks in local time', () => {
    const at = (day: number, hour: number): number => new Date(2026, 9, day, hour).getTime();
    const cells = foldHeatmap([
      { unixMs: at(3, 20), average: 10, peak: 12 },
      { unixMs: at(10, 20), average: 2, peak: 3 },
      { unixMs: at(4, 9), average: 1, peak: 1 },
    ]);
    expect(cells).toHaveLength(2);
    const saturday = cells.find((cell) => cell.weekday === 6);
    expect(saturday).toMatchObject({ hour: 20, average: 6, peak: 12, hours: 2 });
    expect(busiestCell(cells)).toBe(saturday);
    expect(busiestCell([])).toBeNull();
  });

  it('only compares when there is something to compare with', () => {
    expect(changeLabel(12, 6)).toBe('+100% vs previous period');
    expect(changeLabel(3, 6)).toBe('-50% vs previous period');
    expect(changeLabel(6, 6)).toBe('No change');
    expect(changeLabel(6, null)).toBeNull();
    expect(changeLabel(6, undefined)).toBeNull();
    expect(changeLabel(null, 6)).toBeNull();
    expect(changeLabel(5, 0)).toBeNull();
  });

  it('scales the chart in whole players', () => {
    expect(chartMaximum([])).toBe(4);
    expect(chartMaximum([1, null, 2])).toBe(4);
    expect(chartMaximum([7])).toBe(8);
    expect(chartMaximum([123])).toBe(125);
    expect(Number.isInteger(chartStep(4))).toBe(true);
  });

  it('keeps gaps as gaps instead of drawing them as zero', () => {
    const segments = stepSegments([
      { x: 0, y: 10 },
      { x: 10, y: 20 },
      { x: 20, y: null },
      { x: 30, y: 5 },
    ], 10);
    expect(segments).toHaveLength(2);
    expect(segments[0]).toBe('M0.0 10.0L10.0 10.0L10.0 20.0L20.0 20.0');
    expect(segments[1]).toBe('M30.0 5.0L40.0 5.0');
  });

  it('closes the fill to the baseline and never repeats an axis label', () => {
    expect(stepArea('M10.0 5.0L20.0 5.0L20.0 8.0L30.0 8.0', 50)).toBe('M10.0 5.0L20.0 5.0L20.0 8.0L30.0 8.0L30.0 50.0L10.0 50.0Z');
    expect(axisLabelIndexes(['a', 'a', 'a', 'b', 'b', 'b', 'c', 'c'], 4)).toEqual([0, 3, 6]);
  });

  it('renders the panel while loading', () => {
    const html = render(<PlayerAnalyticsPanel serverId="helix:a" csrfToken="t" onSessionError={() => false} />);
    expect(html).toContain('Players');
    expect(html).toContain('24h');
  });
});

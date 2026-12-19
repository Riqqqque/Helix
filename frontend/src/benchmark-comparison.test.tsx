import render from 'preact-render-to-string';
import { describe, expect, it } from 'vitest';
import { ComparisonRows, difference, measuredRun, openReference, summarize } from './benchmark-comparison';

const setup = { software: 'Paper', minecraftVersion: '1.21.1', javaVersion: 21, cpuLimitMillis: 2000, memoryLimitMb: 4096 };
const load = { joined: 4, duration_seconds: 30, player_seconds: 120 };
function measurement(values: Array<number | null>) {
  return {
    load, baseline: { tps: 0, mspt: 999, source: 'tps' },
    samples: values.map((mspt, i) => ({
      mspt, tps: 19 + i / 10, source: 'tps + mspt', mspt_window_seconds: 5, tps_window_seconds: 60,
    })), sample_count: values.length,
  };
}

describe('Minecraft benchmark comparisons', () => {
  it('computes medians using measured samples only, including zero and excluding the baseline', () => {
    const current = measuredRun(measurement([0, null, 12, 5, 10]), setup);
    expect(summarize(current, 'mspt')).toMatchObject({ median: 7.5, count: 4 });
    expect(summarize(current, 'tps')).toMatchObject({ median: 19.2, count: 5 });
    expect(summarize(measuredRun(measurement([]), setup), 'mspt').median).toBeNull();
    expect(summarize(measuredRun(measurement([null]), setup), 'mspt').median).toBeNull();
  });

  it('displays signed changes with matched load conditions and both setups', () => {
    const current = measuredRun(measurement([12, 10, 9]), setup);
    const reference = measuredRun(measurement([20, 5, 12]), { ...setup, software: 'Purpur' });
    const html = render(<ComparisonRows current={current} reference={reference} />);
    expect(html).toContain('Paper');
    expect(html).toContain('Purpur');
    expect(html).toContain('-2.00 MSPT');
    expect(html).toContain('0.00 TPS');
  });

  it('withholds deltas across unlike sources, mixed windows, missing data or unmatched loads', () => {
    const current = measuredRun(measurement([12, 10, 9]), setup);
    const other = measuredRun(measurement([1, 2, 3]), setup);
    const sparse = measuredRun(measurement([null, null, 3]), setup);
    expect(difference(current, sparse, 'mspt')).toBeNull();
    other.samples[1]!.mspt_window_seconds = 30;
    expect(difference(current, other, 'mspt')).toBeNull();
    expect(difference(current, other, 'tps')).toBe(0);
    other.samples[1]!.mspt_window_seconds = 5;
    other.samples.forEach(sample => sample.source = 'forge tps');
    expect(difference(current, other, 'tps')).toBeNull();
    sparse.load.joined = 2;
    expect(difference(current, sparse, 'tps')).toBeNull();
    sparse.load.joined = 4;
    sparse.load.duration_seconds = 90;
    expect(difference(current, sparse, 'tps')).toBeNull();
  });

  it('round-trips public measurements without retaining server IDs, secrets or untrusted fields', () => {
    const secret = 'private-test-data';
    const info = { ...setup, seed: secret, name: secret };
    const current = measuredRun({ ...measurement([6, 8, 11]), instance_id: secret }, info);
    const text = JSON.stringify(current);
    expect(text).not.toContain(secret);
    expect(openReference(text)).toEqual(current);
    expect(() => openReference('x'.repeat(128 * 1024 + 1))).toThrow();
    expect(() => openReference(JSON.stringify({ ...current, schema: 'future' }))).toThrow();
    expect(() => openReference(JSON.stringify({ ...current, sample_count: 4 }))).toThrow();
    expect(() => openReference(JSON.stringify({ ...current, load: { ...load, player_seconds: 119 } }))).toThrow();
    expect(() => openReference(JSON.stringify({ ...current, setup: { ...setup, software: 'bad/filename' } }))).toThrow();
  });
});

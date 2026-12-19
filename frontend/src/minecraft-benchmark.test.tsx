import render from 'preact-render-to-string';
import { describe, expect, it } from 'vitest';
import { BenchmarkExpiry, LoadSummary, MinecraftBenchmark, loadProblem, parseTickMetrics } from './minecraft-benchmark';

const sample = {
  tps: 19.8, mspt: 0, source: 'tick query', tps_window_seconds: 60, mspt_window_seconds: 5, sampled_at_unix_ms: 1700000000000,
};

describe('Minecraft benchmarks', () => {
  it('keeps missing metrics distinct from zero and preserves both sampling windows', () => {
    expect(parseTickMetrics({ ...sample, tps: null })).toMatchObject({ tps: null, mspt: 0, tpsWindow: 60, msptWindow: 5 });
    expect(() => parseTickMetrics({ ...sample, tps: '20' })).toThrow();
    expect(() => parseTickMetrics({ ...sample, mspt: -1 })).toThrow();
  });

  it('enforces player slots, duration, and time for connection and cleanup', () => {
    expect(loadProblem(1, 10, 1, 120000)).toBeNull();
    expect(loadProblem(16, 300, 20, 410000)).toBeNull();
    expect(loadProblem(16, 300, 20, 409999)).toMatch(/expiry/);
    expect(loadProblem(17, 10, 20, 120000)).toMatch(/players/);
    expect(loadProblem(2, 10, 1, 120000)).toMatch(/players/);
    for (const seconds of [0, 9, 10.5, 301]) expect(loadProblem(1, seconds, 8, 1e6)).toMatch(/seconds/);
  });

  it('offers synthetic players only to managers of temporary loopback servers', () => {
    const expires = Date.now() + 600000;
    function panel(canManage: boolean, loopbackOnly: boolean, benchmarkExpiresAtUnixMs: number | null) {
      return render(<MinecraftBenchmark csrfToken="test" canManage={canManage} onSessionExpired={() => {}}
        detail={{ id: 'example', loopbackOnly, benchmarkExpiresAtUnixMs, maxPlayers: 3, minecraftVersion: '1.21.1', status: 'online', busyWith: null,
          software: 'Paper', javaVersion: 21, cpuLimitMillis: 1000, memoryLimitMb: 2048 }} />);
    }
    expect(panel(false, true, expires)).toContain('Sample now');
    expect(panel(false, true, expires)).not.toContain('Run player load');
    expect(panel(true, true, null)).not.toContain('Run player load');
    expect(panel(true, false, expires)).not.toContain('Run player load');
    expect(panel(true, true, expires)).toContain('Run player load');
    expect(render(<BenchmarkExpiry expires={expires} />)).toContain('Removed servers');
  });

  it('shows measured player time, the baseline and observations without filling gaps', () => {
    const result = { load: { joined: 2, duration_seconds: 20, player_seconds: 40 }, baseline: sample,
      samples: [{ ...sample, mspt: null }, sample], sample_count: 2 };
    const html = render(<LoadSummary result={result} />);
    expect(html).toContain('40 player-seconds');
    expect(html).toContain('Before load');
    expect(html).toContain('— MSPT');
    expect(html).toContain('0.00 MSPT');
    expect(html).toContain('tick query');
    expect(render(<LoadSummary result={{ ...result, samples: [] }} />)).toContain('could not be read');
  });
});

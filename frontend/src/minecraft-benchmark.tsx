import { useState } from 'preact/hooks';
import { ApiError, expectArray, expectNumber, expectRecord, expectString, requestJson } from './api';
import type { BrokerJob, NativeServerDetail } from './control-api';
import { formatTimestamp } from './format';
import { JobMeter } from './job-meter';
import { useJobPolling } from './job-polling';
import { serverTool } from './server-tool-route';
import type { BenchmarkRun, BenchmarkSetup } from './benchmark-comparison';

const Comparison = serverTool('benchmark comparison',
  () => import('./benchmark-comparison').then(module => module.BenchmarkComparison));

const context = 'Tick metrics';
export function parseTickMetrics(value: unknown) {
  const data = expectRecord(value, context);
  const metric = (key: string) => data[key] == null ? null : expectNumber(data, key, context, { minimum: 0 });
  return {
    tps: metric('tps'), mspt: metric('mspt'), source: expectString(data, 'source', context),
    tpsWindow: metric('tps_window_seconds'), msptWindow: metric('mspt_window_seconds'),
    at: metric('sampled_at_unix_ms'),
  };
}
type TickSample = ReturnType<typeof parseTickMetrics>;

function Sample({ value, label }: { value: TickSample; label: string }) {
  return <div class="benchmark-sample">
    <strong>{label}</strong>
    <span>{value.tps?.toFixed(2) ?? '—'} TPS{value.tpsWindow !== null && ' (' + value.tpsWindow + 's)'}</span>
    <span>{value.mspt?.toFixed(2) ?? '—'} MSPT{value.msptWindow !== null && ' (' + value.msptWindow + 's)'}</span>
    <small>{value.source}{value.at !== null && ' · ' + formatTimestamp(value.at)}</small>
  </div>;
}

export function LoadSummary({ result }: { result: unknown }) {
  try {
    const data = expectRecord(result, 'Player load');
    const load = expectRecord(data.load, 'Player load');
    const field = (key: string) => expectNumber(load, key, 'Player load', { minimum: 0 });
    const baseline = data.baseline == null ? null : parseTickMetrics(data.baseline);
    const samples = expectArray(data, 'samples', 'Player load', 300).map(parseTickMetrics);
    if (samples.length !== data.sample_count) throw new Error();
    return <div class="benchmark-summary">
      <strong>{field('joined')} joined · {field('duration_seconds')}s · {field('player_seconds')} player-seconds</strong>
      {baseline ? <Sample value={baseline} label="Before load" /> : <span>Baseline unavailable</span>}
      {samples.length === 0 ? <span>No tick samples were available.</span> : <>
        <Sample value={samples[samples.length - 1]!} label="Last under load" />
        {samples.length > 1 && <details><summary>All {samples.length} samples</summary>
          <div>{samples.map((value, i) => <Sample key={i} value={value} label={'Sample ' + (i + 1)} />)}</div>
        </details>}
      </>}
    </div>;
  } catch {
    return <small role="alert">The load finished, but the measurements could not be read.</small>;
  }
}

export function loadProblem(players: number, seconds: number, slots: number, remainingMs: number) {
  const limit = Math.min(16, slots);
  if (!Number.isInteger(players) || players < 1 || players > limit) return 'Choose 1–' + limit + ' players.';
  if (!Number.isInteger(seconds) || seconds < 10 || seconds > 300) return 'Choose 10–300 seconds.';
  if (remainingMs < (seconds + 110) * 1000) return 'Not enough time before expiry. Allow 110 seconds for connections and cleanup.';
  return null;
}

export function BenchmarkExpiry({ expires }: { expires: number }) {
  return <p class="server-busy-note" role="status">Temporary benchmark · Moves to Removed servers at {formatTimestamp(expires)}. Active tests stop at expiry.</p>;
}

export function MinecraftBenchmark({ detail, csrfToken, canManage, onSessionExpired }: {
  detail: Pick<NativeServerDetail, 'id' | 'loopbackOnly' | 'benchmarkExpiresAtUnixMs' | 'maxPlayers' | 'minecraftVersion' | 'status' | 'busyWith'> & BenchmarkSetup;
  csrfToken: string;
  canManage: boolean;
  onSessionExpired: () => void;
}) {
  const [sample, setSample] = useState<TickSample | null>(null);
  const [pending, setPending] = useState<'metrics' | 'load' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [job, setJob] = useState<BrokerJob | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [players, setPlayers] = useState(Math.min(4, detail.maxPlayers));
  const [seconds, setSeconds] = useState(60);
  const [setup, setSetup] = useState<BenchmarkSetup | null>(null);
  const [reference, setReference] = useState<{ run: BenchmarkRun; jobId: string | null } | null>(null);
  const expires = detail.benchmarkExpiresAtUnixMs;
  const root = '/api/v1/servers/' + encodeURIComponent(detail.id);
  const active = job?.status === 'queued' || job?.status === 'running';
  const busy = pending !== null || active || detail.busyWith !== null || detail.status !== 'online';
  const polling = useJobPolling({
    job, csrfToken, onSessionExpired, onComplete: () => {},
    onJob(next) { setJob(next); setCheckedAt(Date.now()); },
  });

  const supported = /^(?:1\.20(?:\.[1-6])?|1\.21(?:\.(?:[1-9]|1[01]))?|26\.1(?:\.[12])?)$/u.test(detail.minecraftVersion);
  const problem = () => supported
    ? loadProblem(players, seconds, detail.maxPlayers, (expires ?? 0) - Date.now())
    : 'Simulated players support Java 1.20 through 1.21.11 and 26.1 through 26.1.2.';
  async function request(kind: 'metrics' | 'load') {
    if (busy) return;
    if (kind === 'load' && (!canManage || !detail.loopbackOnly || !expires || problem())) {
      setError(problem() ?? 'Load testing is unavailable.');
      return;
    }
    setPending(kind);
    setError(null);
    try {
      if (kind === 'metrics') {
        setSample(null);
        setSample(await requestJson(root + '/tick-metrics', parseTickMetrics, { csrfToken, timeoutMs: 15_000 }));
      } else {
        const id = await requestJson(root + '/player-load', value => expectString(expectRecord(value, 'Load job'), 'job_id', 'Load job'),
          { method: 'POST', csrfToken, body: { players, duration_seconds: seconds }, timeoutMs: 20_000 });
        const now = Date.now();
        const { software, minecraftVersion, javaVersion, cpuLimitMillis, memoryLimitMb } = detail;
        setSetup({ software, minecraftVersion, javaVersion, cpuLimitMillis, memoryLimitMb });
        setCheckedAt(now);
        setJob({ id, kind: 'server_player_load', status: 'queued', stage: 'Queued', progressPercent: 0,
          createdAtUnixMs: now, updatedAtUnixMs: now, result: null, error: null });
      }
    } catch (cause) {
      if (cause instanceof ApiError && (cause.status === 401 || cause.code === 'csrf_rejected')) onSessionExpired();
      else setError(cause instanceof Error ? cause.message : 'Unable to request server measurements.');
    } finally {
      setPending(null);
    }
  }

  return <section class="surface minecraft-benchmark">
    <div class="section-title"><div><h2>Tick performance</h2>
      <p>Ticks per second and milliseconds per tick. A dash means unavailable.</p>
    </div><button type="button" class="button button--quiet" disabled={busy} onClick={() => void request('metrics')}>
      {pending === 'metrics' ? 'Sampling…' : 'Sample now'}
    </button></div>
    {sample && <Sample value={sample} label="Snapshot" />}
    {detail.loopbackOnly && expires != null && canManage && <>
      <div class="benchmark-controls">
        <label class="field"><span>Simulated players</span>
          <input type="number" min={1} max={Math.min(16, detail.maxPlayers)} value={players} disabled={busy} onInput={e => setPlayers(e.currentTarget.valueAsNumber)} />
        </label>
        <label class="field"><span>Duration (seconds)</span>
          <input type="number" min={10} max={300} value={seconds} disabled={busy} onInput={e => setSeconds(e.currentTarget.valueAsNumber)} />
        </label>
        <button type="button" class="button button--primary" disabled={busy || !!problem()} onClick={() => void request('load')}>Run player load</button>
      </div>
      {!active && <small>{problem() ?? 'Players walk, jump and idle. Setup can take several minutes on the first run. Packs that require modded clients may reject them.'}</small>}
    </>}
    {active && <><strong role="status">{job.stage}</strong>
      <JobMeter key={job.id} job={job} label="Player load" checkedAt={checkedAt} paused={polling.paused} retrying={!!polling.error} /></>}
    {polling.paused && <button type="button" class="button button--quiet" onClick={polling.resume}>Resume status checks</button>}
    {job?.status === 'complete' && <LoadSummary result={job.result} />}
    {canManage && setup && job?.status === 'complete' && (
      <Comparison key={job.id} result={job.result} setup={setup}
        reference={reference?.run ?? null} kept={reference?.jobId === job.id}
        onReference={(run, keep) => setReference(run && { run, jobId: keep ? job.id : null })} />
    )}
    {(error || polling.error || job?.error) && <small role="alert">{error ?? polling.error ?? job?.error}</small>}
  </section>;
}

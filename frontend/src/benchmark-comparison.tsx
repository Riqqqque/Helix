import { useRef, useState } from 'preact/hooks';
import { expectArray, expectNumber, expectRecord, expectString } from './api';
import type { NativeServerDetail } from './control-api';
import { parseTickMetrics } from './minecraft-benchmark';

export type BenchmarkSetup = Pick<NativeServerDetail, 'software' | 'minecraftVersion' | 'javaVersion' |
  'cpuLimitMillis' | 'memoryLimitMb'>;

const schema = 'helix-minecraft-load-v1';
const fileLimit = 128 * 1024;
const label = 'Benchmark comparison';

function parseRun(value: unknown) {
  const run = expectRecord(value, label);
  if (run.schema !== schema) throw new Error();
  const setup = expectRecord(run.setup, label);
  const load = expectRecord(run.load, label);
  const identifier = (key: string) => {
    const id = expectString(setup, key, label);
    if (!/^[a-z0-9][a-z0-9._+ -]{0,47}$/iu.test(id)) throw new Error();
    return id;
  };
  const setting = (key: string) => expectNumber(setup, key, label, { minimum: 0, maximum: 1e9, integer: true });
  const players = expectNumber(load, 'joined', label, { minimum: 1, maximum: 16, integer: true });
  const duration = expectNumber(load, 'duration_seconds', label, { minimum: 10, maximum: 300, integer: true });
  if (load.player_seconds !== players * duration) throw new Error();
  const samples = expectArray(run, 'samples', label, 60).map(raw => {
    const sample = parseTickMetrics(raw);
    if (!/^[a-z +]{1,64}$/u.test(sample.source)) throw new Error();
    const { tps, mspt, source, tpsWindow, msptWindow } = sample;
    if ([tps, mspt, tpsWindow, msptWindow].some(n => n !== null && n > 1e6)) throw new Error();
    return { tps, mspt, source, tps_window_seconds: tpsWindow, mspt_window_seconds: msptWindow };
  });
  if (run.sample_count !== samples.length || samples.length > Math.ceil(duration / 5)) throw new Error();
  // Only export measurements and test conditions. Exclude server identity,
  // account, console, connection settings and world seed.
  return {
    schema,
    setup: {
      software: identifier('software'), minecraftVersion: identifier('minecraftVersion'),
      javaVersion: setting('javaVersion'), cpuLimitMillis: setting('cpuLimitMillis'), memoryLimitMb: setting('memoryLimitMb'),
    },
    load: { joined: players, duration_seconds: duration, player_seconds: players * duration },
    samples,
    sample_count: samples.length,
  };
}

export type BenchmarkRun = ReturnType<typeof parseRun>;

export function measuredRun(result: unknown, setup: BenchmarkSetup) {
  const data = expectRecord(result, label);
  return parseRun({ schema, setup, load: data.load, samples: data.samples, sample_count: data.sample_count });
}

export function openReference(text: string) {
  if (text.length > fileLimit) throw new Error();
  return parseRun(JSON.parse(text));
}

type Metric = 'tps' | 'mspt';
export function summarize(run: BenchmarkRun, key: Metric) {
  const readings: number[] = [];
  const methods = new Set<string>();
  for (const sample of run.samples) {
    const value = sample[key];
    if (value === null) continue;
    readings.push(value);
    const window = key === 'tps' ? sample.tps_window_seconds : sample.mspt_window_seconds;
    methods.add(sample.source + (window === null ? '' : ' · ' + window + 's'));
  }
  readings.sort((a, b) => a - b);
  const mid = Math.floor(readings.length / 2);
  const median = !readings.length || methods.size !== 1 ? null
    : readings.length % 2 ? readings[mid]! : (readings[mid - 1]! + readings[mid]!) / 2;
  return { median, count: readings.length, method: methods.size > 1 ? 'Mixed sources or windows' : [...methods][0] };
}

export function difference(current: BenchmarkRun, reference: BenchmarkRun, key: Metric) {
  if (current.load.joined !== reference.load.joined || current.load.duration_seconds !== reference.load.duration_seconds) return null;
  const a = summarize(current, key);
  const b = summarize(reference, key);
  if (a.method !== b.method || a.median === null || b.median === null || a.count < 3 || b.count < 3) return null;
  return a.median - b.median;
}

function Conditions({ title, run }: { title: string; run: BenchmarkRun }) {
  const { setup, load } = run;
  return <div class="benchmark-sample">
    <strong>{title}</strong>
    <span>{setup.software} {setup.minecraftVersion} · Java {setup.javaVersion} · {setup.memoryLimitMb} MiB · {setup.cpuLimitMillis ? setup.cpuLimitMillis / 1000 + ' CPUs' : 'Shared CPU'}</span>
    <span>{load.joined} players · {load.duration_seconds}s</span>
  </div>;
}

function measurement(run: BenchmarkRun, key: Metric) {
  const { median, count, method } = summarize(run, key);
  return <span>{median === null ? '—' : median.toFixed(2)} <small>({count} readings{method && ' · ' + method})</small></span>;
}

export function ComparisonRows({ current, reference }: { current: BenchmarkRun; reference: BenchmarkRun | null }) {
  return <>
    <Conditions title="Current test" run={current} />
    {reference && <Conditions title="Reference" run={reference} />}
    {(['tps', 'mspt'] as const).map(key => {
      const delta = reference && difference(current, reference, key);
      return <div class="benchmark-sample" key={key}>
        <strong>Median {key.toUpperCase()}</strong>
        {measurement(current, key)}
        {reference && <>vs {measurement(reference, key)}
          <strong>{delta === null ? 'Not comparable' : (delta > 0 ? '+' : '') + delta.toFixed(2) + ' ' + key.toUpperCase()}</strong>
        </>}
      </div>;
    })}
    <small>Under-load samples only. Lower MSPT means shorter ticks. Differences require three readings per run,
      matching player counts, duration, source and sampling window. Match the world, settings and host load yourself.
      Rolling windows may include time before the test.</small>
  </>;
}

function exportRun(run: BenchmarkRun) {
  const href = URL.createObjectURL(new Blob([JSON.stringify(run)], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = 'helix-' + run.setup.software + '-' + run.setup.minecraftVersion + '-benchmark.json';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

export function BenchmarkComparison({ result, setup, reference, kept, onReference }: {
  result: unknown; setup: BenchmarkSetup; reference: BenchmarkRun | null; kept: boolean;
  onReference: (run: BenchmarkRun | null, keep?: boolean) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const [error, setError] = useState(false);
  const [reading, setReading] = useState(false);
  let current: BenchmarkRun;
  try {
    current = measuredRun(result, setup);
  } catch {
    return <small role="alert">This run has incomplete measurements and cannot be compared.</small>;
  }
  async function load(input: File) {
    setReading(true);
    try {
      if (input.size > fileLimit) throw new Error();
      const parsed = openReference(await input.text());
      if (!file.current) return;
      onReference(parsed);
      setError(false);
    } catch {
      setError(true);
    } finally {
      setReading(false);
    }
  }
  return <div class="benchmark-summary">
    <ComparisonRows current={current} reference={kept ? null : reference} />
    <div class="benchmark-controls">
      <button type="button" class="button button--quiet" disabled={reading || kept} onClick={() => {
        setError(false);
        onReference(current, true);
      }}>{kept ? 'Kept for next test' : 'Keep as reference'}</button>
      <button type="button" class="button button--quiet" onClick={() => exportRun(current)}>Export test</button>
      <input type="file" hidden ref={file} accept=".json" onChange={event => {
        const chosen = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (chosen) void load(chosen);
      }} />
      <button type="button" class="button button--quiet" disabled={reading} onClick={() => file.current?.click()}>
        {reading ? 'Reading…' : 'Compare with file'}
      </button>
      {reference && <button type="button" class="button button--quiet" disabled={reading} onClick={() => {
        setError(false);
        onReference(null);
      }}>Clear reference</button>}
    </div>
    <small>Keep a reference for the next test on this page. Export it to compare across servers. Files stay on this device.</small>
    {error && <small role="alert">Choose a valid Helix benchmark JSON file up to 128 KiB. The previous reference is unchanged.</small>}
  </div>;
}

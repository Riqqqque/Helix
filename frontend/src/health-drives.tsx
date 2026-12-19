import { useEffect, useRef, useState } from 'preact/hooks';
import { ApiError, expectArray, expectBoolean, expectNumber, expectRecord, expectString, requestJson } from './api';
import { formatTimestamp } from './format';

const context = 'Drive readings';
const badSnapshot = () => new ApiError('The drive readings are inconsistent.');

export function parseDriveReadings(value: unknown, temperatures: boolean) {
  const root = expectRecord(value, context);
  if (expectBoolean(root, 'temperatures_requested', context) !== temperatures) throw badSnapshot();
  const names = new Set<string>();
  const drives = expectArray(root, 'drives', context, 16).map(item => {
    const record = expectRecord(item, context);
    const name = expectString(record, 'name', context);
    if (names.has(name) || !/^[a-z0-9_-]{1,48}$/iu.test(name)) throw badSnapshot();
    names.add(name);
    const state = record.state === null ? null : expectString(record, 'state', context);
    if (state !== null && !/^[a-z_-]{1,32}$/u.test(state)) throw badSnapshot();
    const io = (key: string) => record[key] === null ? null :
      expectNumber(record, key, context, { integer: true, minimum: 0, maximum: 0xffffffff });
    const temperature = record.temperature_millicelsius === null ? null :
      expectNumber(record, 'temperature_millicelsius', context, { integer: true, minimum: -273150, maximum: 200000 }) / 1000;
    if (!temperatures && temperature !== null) throw badSnapshot();
    return {
      name, state, temperature,
      readOnly: record.read_only === null ? null : expectBoolean(record, 'read_only', context),
      reads: io('reads_in_flight'), writes: io('writes_in_flight'),
    };
  });
  return {
    drives, temperatures,
    time: expectNumber(root, 'collected_at_unix_ms', context, { integer: true, minimum: 0, maximum: 8.64e15 }),
    limited: expectBoolean(root, 'limited', context),
  };
}

export function loadDriveReadings(csrfToken: string, temperatures: boolean, signal?: AbortSignal) {
  return requestJson('/api/v1/host/inventory?section=' + (temperatures ? 'drive_temperatures' : 'drives'),
    data => parseDriveReadings(data, temperatures), { csrfToken, signal, timeoutMs: 15_000 });
}

type Snapshot = ReturnType<typeof parseDriveReadings>;

export function DriveRows({ snapshot }: { snapshot: Snapshot }) {
  return <>
    <p role="status">{snapshot.drives.length ? 'Snapshot' : 'No supported devices visible'} · {formatTimestamp(snapshot.time)}
      {snapshot.limited && ' · Partial device list'}</p>
    <div class="health-disks">
      {snapshot.drives.map(drive => <article key={drive.name}>
        <div><strong>{drive.name}</strong><small>{drive.state ?? 'State unavailable'} · {drive.readOnly === null ? 'Mode unavailable' : drive.readOnly ? 'Read-only' : 'Read/write'}</small></div>
        <div><strong>In flight</strong><small>Reads {drive.reads ?? '—'} · Writes {drive.writes ?? '—'}</small></div>
        <div><strong>Temperature</strong><small>{!snapshot.temperatures ? 'Not requested' : drive.temperature === null ? 'Unavailable' : drive.temperature.toFixed(1) + ' °C'}</small></div>
      </article>)}
    </div>
  </>;
}

export function DriveReadings({ csrfToken }: { csrfToken: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    setSnapshot(null);
    setError(null);
    setLoading(false);
    return () => pending.current?.abort();
  }, [csrfToken]);
  async function read(temperatures: boolean) {
    if (pending.current && !pending.current.signal.aborted) return;
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setError(null);
    try {
      const data = await loadDriveReadings(csrfToken, temperatures, controller.signal);
      if (!controller.signal.aborted) setSnapshot(data);
    } catch {
      if (!controller.signal.aborted) setError('Could not refresh drive readings. Wait at least 10 seconds before trying again.');
    } finally {
      if (!controller.signal.aborted) {
        pending.current = null;
        setLoading(false);
      }
    }
  }
  return (
    <section class="surface health-panel">
      <header>
        <h2>Drive readings</h2>
        <div class="health-period">
          <button class="button button--quiet" type="button" disabled={loading} onClick={() => void read(false)}>Read state</button>
          <button class="button button--quiet" type="button" disabled={loading} aria-describedby="temperature-warning"
            onClick={() => void read(true)}>Load temperatures</button>
        </div>
      </header>
      <p id="temperature-warning">Temperature reads may wake sleeping drives. Helix only checks sensors when you ask. Some drives expose no readings.</p>
      <small>Kernel state and current I/O describe activity. They cannot predict drive failure.</small>
      {loading && <p role="status">Reading drive data…</p>}
      {error && <p role="alert">{error}</p>}
      {snapshot && <DriveRows snapshot={snapshot} />}
    </section>
  );
}

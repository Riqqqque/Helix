import { useEffect, useRef, useState } from 'preact/hooks';
import { ApiError } from './api';
import type { NativeServerDetail } from './control-api';
import type { CrashScan } from './crash-analysis';
import { CrashAdvisor } from './crash-advisor';
import { readCrashInput, ReportError, type CrashInput } from './crash-sources';
import { Icon } from './icons';
import './crash-doctor.css';

function diagnose(input: CrashInput, signal: AbortSignal) {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./crash-worker.ts', import.meta.url), { type: 'module' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: () => void;
  return new Promise<CrashScan>((resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => reject(new ReportError('The scan took too long. Try a shorter excerpt.')), 5000);
    worker.onmessage = (event: MessageEvent<CrashScan>) => resolve(event.data);
    worker.onerror = (event) => {
      event.preventDefault();
      reject(new ReportError('The scanner could not read this output. Try a different report.'));
    };
    worker.postMessage(input);
  }).finally(() => {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    worker.terminate();
  });
}

interface ScanResult {
  label: string;
  scan: CrashScan;
}

export function CrashFindings({ label, scan }: ScanResult) {
  const count = scan.findings.length;
  return <section class="crash-results">
    <div class="crash-summary" role="status">
      <strong>{count ? count + (count === 1 ? ' finding' : ' findings') :
        scan.lines ? 'No matching signatures' : 'No recent server output'}</strong>
      <span>{label} · {scan.lines.toLocaleString()} {scan.lines === 1 ? 'line' : 'lines'}</span>
    </div>
    {scan.limited && <p>Partial scan. Older output, unusually long lines or additional findings may be missing.</p>}
    {!count && <p>Some failures leave no recognizable log entry. Check the server crash report or open a local log from the failed launch.</p>}
    {scan.findings.map(item => (
      <article class={'crash-finding crash-finding--' + item.kind.toLowerCase()} key={item.code + item.mods.join(':')}>
        <header><span>{item.kind}</span>
          <small>{item.line === null ? 'Container state' : 'Line ' + item.line}
            {item.occurrences > 1 && ' · ' + item.occurrences + ' matches'}</small>
        </header>
        <h3>{item.title}</h3>
        {item.mods.length > 0 && <div class="crash-mods">
          {item.mods.length === 1 ? 'Loader named ' : null}<code>{item.mods[0]}</code>
          {item.mods.length > 1 && <>{item.code === 'incompatible' ? ' conflicts with ' : ' requires '}<code>{item.mods[1]}</code></>}
        </div>}
        <div class="crash-evidence">{item.versions ?? item.evidence}</div>
        <p>{item.advice}</p>
      </article>
    ))}
    {count > 0 && <p>Confirm the first error in the original output and verify a backup before changing files. One failure can cause several matches.</p>}
  </section>;
}

type Source = 'console' | 'report' | File;

export function CrashDoctor({ detail, csrfToken, onSessionExpired }: {
  detail: NativeServerDetail;
  csrfToken: string;
  onSessionExpired: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>('Reading recent console output…');
  const [result, setResult] = useState<ScanResult | null>(null);
  const [dragging, setDragging] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const file = useRef<HTMLInputElement>(null);
  async function scan(source: Source) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setResult(null);
    setError(null);
    setBusy(source === 'console' ? 'Reading recent console output…' : 'Reading report…');
    try {
      const input = await readCrashInput(source, detail, csrfToken, signal);
      signal.throwIfAborted();
      setBusy('Checking for known failures…');
      const findings = await diagnose(input, signal);
      if (!signal.aborted) setResult({
        label: input.label, scan: { ...findings, limited: findings.limited || input.limited },
      });
    } catch (err) {
      if (signal.aborted) return;
      if (err instanceof ApiError && (err.status === 401 || err.code === 'csrf_rejected')) {
        onSessionExpired();
      } else if (err instanceof ReportError) setError(err.message);
      else if (err instanceof ApiError && err.status === 403) setError('This account cannot read that source. Choose a local file instead.');
      else setError(source === 'console' ? 'Console unavailable. Try again or open a report.' :
        source === 'report' ? 'No readable report in crash-reports. Try a local file or the console.' :
          'Could not read that file. Try a UTF-8 .txt or .log report.');
    } finally {
      if (!signal.aborted) setBusy(null);
    }
  }
  useEffect(() => {
    void scan('console');
    return () => pending.current?.abort();
  }, [detail.id, csrfToken]);

  function select(files: FileList | null) {
    const first = files?.[0];
    if (!first) return;
    if (files?.length !== 1) {
      pending.current?.abort();
      setResult(null);
      setBusy(null);
      setError('Choose one report at a time.');
      return;
    }
    void scan(first);
  }

  return <div class="crash-doctor">
    <div class="crash-context">
      <div><strong>{detail.name}</strong>
        <span>{detail.software} {detail.minecraftVersion}
          {detail.javaVersion > 0 && ' · Java ' + detail.javaVersion} · {detail.memoryLimitMb.toLocaleString()} MiB limit</span>
      </div>
      <Icon name="activity" size={22} />
    </div>
    <p>Scan up to 500 recent console entries from the latest boot, or choose a report. Analysis stays in this tab. No files or settings are changed.</p>
    <div class="crash-sources">
      <button type="button" class="button button--quiet" onClick={() => void scan('console')}>
        <Icon name="console" size={15} />Scan console
      </button>
      <button type="button" class="button button--quiet" onClick={() => void scan('report')}>
        <Icon name="file" size={15} />Latest server report
      </button>
      <input ref={file} type="file" hidden accept=".txt,.log" onChange={event => {
        select(event.currentTarget.files);
        event.currentTarget.value = '';
      }} />
      <button type="button" class={'crash-file' + (dragging ? ' is-dragging' : '')}
        onClick={() => file.current?.click()}
        onDragOver={event => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={event => {
          event.preventDefault();
          event.stopPropagation();
          setDragging(false);
          select(event.dataTransfer?.files ?? null);
        }}>
        <strong>Choose or drop a local report</strong>
        <span>.txt or .log · up to 1 MiB · stays on this device</span>
      </button>
    </div>
    {busy && <div class="crash-status" role="status"><Icon name="refresh" class="is-spinning" />{busy}</div>}
    {error && <p role="alert">{error}</p>}
    <CrashAdvisor detail={detail} scan={result?.scan ?? null} />
    {result && <CrashFindings {...result} />}
  </div>;
}

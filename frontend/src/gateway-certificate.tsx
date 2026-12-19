import { useEffect, useState } from 'preact/hooks';

export function certificateTime(value: string | null, now: number) {
  if (!value || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\dZ$/u.test(value)) return null;
  const iso = value.replace(' ', 'T');
  const expires = Date.parse(iso);
  if (!Number.isFinite(expires) || new Date(expires).toISOString() !== iso.replace('Z', '.000Z')) return null;
  const days = Math.ceil((expires - now) / 86_400_000);
  return { expires, days, soon: days <= 30 };
}

export function GatewayCertificate() {
  const [result, setResult] = useState<ReturnType<typeof certificateTime> | undefined>(undefined);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    let active = true;
    void fetch('/gateway-healthz', { credentials: 'omit', mode: 'same-origin', cache: 'no-store',
      redirect: 'error', signal: controller.signal })
      .then(response => response.status === 204 ? certificateTime(response.headers.get('X-Helix-TLS-Expires'), Date.now()) : null)
      .catch(() => null)
      .then(value => { if (active) setResult(value); })
      .finally(() => clearTimeout(timeout));
    return () => { active = false; controller.abort(); clearTimeout(timeout); };
  }, [revision]);
  return <section class="security-tips">
    <h2>Gateway certificate</h2>
    <div><article><strong role="status">{result === undefined ? 'Checking expiry…'
      : result === null ? 'Expiry unavailable' : result.days <= 0 ? 'Expired'
      : result.days + (result.days === 1 ? ' day left' : ' days left')}</strong>
      {result && <p>Helix gateway expiry · {new Date(result.expires).toLocaleString()}</p>}
      {result?.soon && <p role="alert">Plan certificate rotation now. Verify the new fingerprint over SSH before trusting it on each device.</p>}
      <p>External proxies can have their own certificate. Check the browser certificate separately.</p>
      <a href="https://github.com/Riqqqque/Helix/blob/main/docs/CONTAINER-DEPLOYMENT.md#upgrading-and-renewing" target="_blank" rel="noreferrer">Renewal guide</a>
      {' '}<button class="button button--quiet" type="button" disabled={result === undefined}
        onClick={() => { setResult(undefined); refresh(n => n + 1); }}>Check expiry</button>
    </article></div>
  </section>;
}

import { useEffect, useState } from 'preact/hooks';
import { InlineError } from './dashboard-ui';
import { formatTimestamp } from './format';
import { Icon } from './icons';
import { Dialog } from './modal';
import { getSessionActivity, revokeOtherSessions, type SessionActivity } from './session-activity-api';
import './session-activity.css';

export function SessionList({ activity }: { activity: SessionActivity }) {
  return (
    <ol class="login-history" aria-label="Active sessions">
      {activity.sessions.map(({ current, started, seen, expires }, index) => (
        <li key={index}>
          <strong class={current ? 'login-here' : ''}>{current ? 'This session' : 'Other session'}</strong>
          <div>Signed in<time>{formatTimestamp(started)}</time></div>
          <div>Last seen<time>{formatTimestamp(seen)}</time></div>
          <div>Expires if idle<time>{formatTimestamp(expires)}</time></div>
        </li>
      ))}
    </ol>
  );
}

export function SecurityEvents({ activity }: { activity: SessionActivity }) {
  return (
    <>
      <h3>Recent security events</h3>
      {activity.events.length === 0 ? <p>No recent events for this account.</p> : (
        <ol class="login-history" aria-label="Recent security events">
          {activity.events.map(({ time, action, outcome }, index) => (
            <li key={index}>
              <strong>{action}</strong>
              <span class={'login-outcome login-outcome--' + outcome}>{outcome}</span>
              <time>{formatTimestamp(time)}</time>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

function ActivityDialog({ csrfToken, close }: { csrfToken: string; close: () => void }) {
  const [activity, setActivity] = useState<SessionActivity | null>(null);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [action, setAction] = useState<'idle' | 'confirm' | 'pending'>('idle');
  useEffect(() => {
    const controller = new AbortController();
    setActivity(null);
    setError(null);
    setAction('idle');
    void getSessionActivity(csrfToken, controller.signal)
      .then((data) => { if (!controller.signal.aborted) setActivity(data); })
      .catch(() => {
        if (!controller.signal.aborted) setError('Could not load current sessions. Check your connection and refresh.');
      });
    return () => controller.abort();
  }, [csrfToken, revision]);

  const refresh = () => {
    setNotice('');
    setRevision((value) => value + 1);
  };
  const revoke = async () => {
    if (action !== 'confirm') return;
    setAction('pending');
    setNotice('');
    try {
      const count = await revokeOtherSessions(csrfToken);
      setNotice(count === 0 ? 'No other active sessions remained.' :
        count === 1 ? 'Signed out one other session.' : 'Signed out ' + count + ' other sessions.');
      setActivity(null);
      setRevision((value) => value + 1);
    } catch {
      setActivity(null);
      setError('Sign-out could not be confirmed. Refresh to check which sessions are still active.');
    } finally {
      setAction('idle');
    }
  };
  const loading = activity === null && error === null;
  return (
    <Dialog title="Sessions and security" onClose={close} wide>
      <div class="login-actions">
        <h3>{activity ? 'Active sessions (' + activity.sessions.length + ')' : 'Active sessions'}</h3>
        <button class="button button--quiet" type="button" disabled={loading || action !== 'idle'} onClick={refresh}><Icon name="refresh" size={14} />Refresh</button>
      </div>
      {error && <InlineError message={error} />}
      {notice && <p role="status">{notice}</p>}
      {loading && <p role="status">Checking sign-ins…</p>}
      {activity && <>
        <p>Times are local. Tabs can share a session. Background requests may update the last seen time. Helix does not track device names.</p>
        <SessionList activity={activity} />
        {activity.sessions.length > 1 && (action === 'idle' ? (
          <div class="login-actions">
            <button type="button" class="button button--danger-quiet" onClick={() => setAction('confirm')}>Sign out other sessions</button>
          </div>
        ) : (
          <>
            <p role="alert">Sign out every other dashboard login for this account, including new ones since the last refresh? This session and your API tokens will stay active.</p>
            <div class="login-actions">
              <button type="button" class="button button--quiet" disabled={action === 'pending'} onClick={() => setAction('idle')}>Cancel</button>
              <button type="button" class="button button--danger" disabled={action === 'pending'} onClick={() => void revoke()}>{action === 'pending' ? 'Signing out…' : 'Confirm sign-out'}</button>
            </div>
          </>
        ))}
        <SecurityEvents activity={activity} />
      </>}
    </Dialog>
  );
}

export function SessionActivityControl({ csrfToken }: { csrfToken: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div class="settings-card__foot">
        <span>Account activity</span>
        <button class="button button--quiet" type="button" onClick={() => setOpen(true)}><Icon name="activity" size={14} />Review sign-ins</button>
      </div>
      {open && <ActivityDialog csrfToken={csrfToken} close={() => setOpen(false)} />}
    </>
  );
}

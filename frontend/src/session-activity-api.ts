import { ApiError, expectArray, expectBoolean, expectNumber, expectRecord, expectString, requestJson, type JsonRecord } from './api';

const context = 'Session activity';
const path = '/api/v1/auth/sessions';
const descriptions = new Map([
  ['owner.claimed', 'Owner account created'],
  ['authentication.succeeded', 'Signed in'],
  ['authentication.failed', 'Sign-in rejected'],
  ['authentication.session_rejected', 'Session creation rejected'],
  ['account.owner_updated', 'Account updated'],
  ['account.owner_update_password_rejected', 'Account change rejected'],
  ['session.revoked', 'Signed out'],
  ['session.others_revoked', 'Other sessions signed out'],
  ['session.expiry.enabled', 'Timed sessions enabled'],
  ['session.expiry.disabled', 'Stay signed in enabled'],
  ['terminal.password_rejected', 'Terminal password rejected'],
  ['terminal.session_opened', 'Terminal opened'],
  ['terminal.session_closed', 'Terminal closed'],
  ['terminal.session_failed', 'Terminal session failed'],
  ['api_token.created', 'API token created'],
  ['api_token.rotated', 'API token rotated'],
  ['api_token.revoked', 'API token revoked'],
  ['api_token.revealed', 'API token viewed'],
]);

function time(row: JsonRecord, key: string) {
  return expectNumber(row, key, context, { integer: true, minimum: 0, maximum: 8_640_000_000_000_000 });
}

export function parseSessionActivity(value: unknown) {
  const data = expectRecord(value, context);
  const sessions = expectArray(data, 'sessions', context, 64).map((item, index) => {
    const row = expectRecord(item, context);
    const current = expectBoolean(row, 'current', context);
    const started = time(row, 'createdAtUnixMs');
    const seen = time(row, 'lastSeenAtUnixMs');
    const expires = time(row, 'expiresAtUnixMs');
    if (started > seen || seen >= expires || current !== (index === 0)) {
      throw new ApiError('The active session list is inconsistent. Refresh to check again.');
    }
    return { current, started, seen, expires };
  });
  if (sessions.length === 0) throw new ApiError('Your current session was missing. Refresh to check again.');
  const events = expectArray(data, 'events', context, 30).map((item) => {
    const row = expectRecord(item, context);
    const action = descriptions.get(expectString(row, 'action', context)) ?? 'Account activity';
    const outcome = expectString(row, 'outcome', context);
    if (outcome !== 'success' && outcome !== 'denied' && outcome !== 'error') {
      throw new ApiError('An event has an unknown status. Refresh to check again.');
    }
    return { time: time(row, 'occurredAtUnixMs'), action, outcome };
  });
  return { sessions, events };
}

export type SessionActivity = ReturnType<typeof parseSessionActivity>;

export function getSessionActivity(csrfToken: string, signal?: AbortSignal) {
  return requestJson(path, parseSessionActivity, { csrfToken, signal });
}

export function revokeOtherSessions(csrfToken: string) {
  return requestJson(path + '/revoke', (value) => expectNumber(expectRecord(value, context), 'revoked', context, {
    integer: true, minimum: 0,
  }), { method: 'POST', body: { confirm: true }, csrfToken });
}

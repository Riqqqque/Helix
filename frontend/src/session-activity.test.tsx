import render from 'preact-render-to-string';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SecurityEvents, SessionActivityControl, SessionList } from './session-activity';
import { getSessionActivity, parseSessionActivity, revokeOtherSessions } from './session-activity-api';

const current = { current: true, createdAtUnixMs: 20, lastSeenAtUnixMs: 22, expiresAtUnixMs: 40 };
const other = { ...current, current: false };
const event = { action: 'authentication.failed', occurredAtUnixMs: 21, outcome: 'denied' };
const snapshot = { sessions: [current, other], events: [event] };

afterEach(() => vi.unstubAllGlobals());

describe('Session management', () => {
  it('waits for the account owner to request a snapshot and sends only the required proofs', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(snapshot)).mockResolvedValueOnce(Response.json({ revoked: 1 }));
    vi.stubGlobal('fetch', fetch);
    expect(render(<SessionActivityControl csrfToken="test-proof" />)).toContain('Review sign-ins');
    expect(fetch).not.toHaveBeenCalled();
    const activity = await getSessionActivity('test-proof');
    expect(render(<SessionList activity={activity} />)).toContain('Other session');
    expect(render(<SecurityEvents activity={activity} />)).toContain('Sign-in rejected');
    await expect(revokeOtherSessions('test-proof')).resolves.toBe(1);
    const options = { cache: 'no-store', credentials: 'same-origin', headers: expect.objectContaining({ 'X-Helix-CSRF': 'test-proof' }) };
    expect(fetch).toHaveBeenNthCalledWith(1, '/api/v1/auth/sessions', expect.objectContaining({ method: 'GET', ...options }));
    expect(fetch).toHaveBeenNthCalledWith(2, '/api/v1/auth/sessions/revoke', expect.objectContaining({
      method: 'POST', body: '{"confirm":true}', ...options,
    }));
  });

  it('discards unknown fields, unrecognized action text and credentials', () => {
    const activity = parseSessionActivity({ sessions: [{ ...current, token: 'private-token' }],
      events: [{ ...event, target: 'private-target', action: 'private-action' }] });
    expect(JSON.stringify(activity)).not.toContain('private-');
    expect(render(<SecurityEvents activity={activity} />)).toContain('Account activity');
    expect(render(<SessionList activity={activity} />)).toContain('This session');
    expect(render(<SecurityEvents activity={{ ...activity, events: [] }} />)).toContain('No recent events');
  });

  it.each([
    { sessions: [] }, { sessions: [other] }, { sessions: [current, current] },
    { sessions: [current, ...Array.from({ length: 64 }, () => other)] },
    { sessions: [{ ...current, lastSeenAtUnixMs: 50 }] },
    { sessions: [{ ...current, expiresAtUnixMs: Number.MAX_SAFE_INTEGER }] },
    { events: Array.from({ length: 31 }, () => event) }, { events: [{ ...event, outcome: 'invalid' }] },
  ])('rejects inconsistent session lists and events', (invalid) => {
    expect(() => parseSessionActivity({ ...snapshot, ...invalid })).toThrow();
  });

  it('does not retry or infer success after a broken sign-out response', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ revoked: -1 }));
    vi.stubGlobal('fetch', fetch);
    await expect(revokeOtherSessions('proof')).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

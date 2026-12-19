import { expect, it } from 'vitest';
import { certificateTime } from './gateway-certificate';

it('handles expiry boundaries in UTC and rejects invalid gateway data', () => {
  const now = Date.UTC(2026, 0, 1);
  expect(certificateTime('2026-01-31 00:00:00Z', now)).toMatchObject({ days: 30, soon: true });
  expect(certificateTime('2026-01-31 00:00:01Z', now)).toMatchObject({ days: 31, soon: false });
  expect(certificateTime('2026-01-01 00:00:00Z', now)?.days).toBe(0);
  expect(certificateTime('2026-02-30 00:00:00Z', now)).toBeNull();
  expect(certificateTime(null, now)).toBeNull();
});

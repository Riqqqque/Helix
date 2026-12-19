import render from 'preact-render-to-string';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DriveReadings, DriveRows, loadDriveReadings, parseDriveReadings } from './health-drives';

const disk = {
  name: 'nvme0n1', state: 'live', read_only: false, reads_in_flight: 2, writes_in_flight: 0,
  temperature_millicelsius: null,
};
const base = { drives: [disk], limited: false, temperatures_requested: false, collected_at_unix_ms: 123456789 };
const thermal = {
  ...base, temperatures_requested: true, limited: true,
  drives: [{ ...disk, temperature_millicelsius: 42200 }, { ...disk, name: 'sda', state: null, read_only: true }],
};

afterEach(() => vi.unstubAllGlobals());

describe('On-demand drive readings', () => {
  it('keeps passive state and explicit sensor requests separate', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(base)).mockResolvedValueOnce(Response.json(thermal));
    vi.stubGlobal('fetch', fetch);
    const controls = render(<DriveReadings csrfToken="test-only" />);
    expect(controls).toContain('may wake sleeping drives');
    expect(controls).not.toContain('test-only');
    expect(fetch).not.toHaveBeenCalled();
    const state = await loadDriveReadings('proof', false);
    expect(render(<DriveRows snapshot={state} />)).toContain('Not requested');
    const sensors = await loadDriveReadings('proof', true);
    const html = render(<DriveRows snapshot={sensors} />);
    for (const value of ['42.2 °C', 'Reads 2', 'Writes 0', 'Partial device list', 'State unavailable', 'Read-only', 'Unavailable']) {
      expect(html).toContain(value);
    }
    const options = expect.objectContaining({ method: 'GET', cache: 'no-store', headers: expect.objectContaining({ 'X-Helix-CSRF': 'proof' }) });
    expect(fetch).toHaveBeenNthCalledWith(1, '/api/v1/host/inventory?section=drives', options);
    expect(fetch).toHaveBeenNthCalledWith(2, '/api/v1/host/inventory?section=drive_temperatures', options);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('rejects an old host inventory response or unexpected temperatures', () => {
    expect(() => parseDriveReadings({ disks: [], mounts: [] }, true)).toThrow();
    expect(() => parseDriveReadings(thermal, false)).toThrow();
    expect(() => parseDriveReadings({ ...thermal, temperatures_requested: false }, false)).toThrow();
    expect(() => parseDriveReadings({ ...base, drives: [disk, disk] }, false)).toThrow();
    expect(() => parseDriveReadings({ ...base, drives: [{ ...disk, name: '../file' }] }, false)).toThrow();
    expect(() => parseDriveReadings({ ...base, drives: [{ ...disk, reads_in_flight: -1 }] }, false)).toThrow();
    expect(() => parseDriveReadings({ ...thermal, drives: [{ ...disk, temperature_millicelsius: -274000 }] }, true)).toThrow();
    expect(render(<DriveRows snapshot={parseDriveReadings({ ...base, drives: [] }, false)} />)).toContain('No supported devices visible');
  });
});

import render from 'preact-render-to-string';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JobMeter } from './job-meter';

const now = 1_000_000;
const job = {
  id: 'test', stage: 'Installing the loader', progressPercent: 41,
  createdAtUnixMs: now - 125_000, updatedAtUnixMs: now - 60_000,
};

describe('live job meter', () => {
  beforeEach(() => { vi.spyOn(Date, 'now').mockReturnValue(now); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('separates a slow phase from a missing response and shows the actual value', () => {
    const html = render(<JobMeter job={job} label="Update modpack" modpack checkedAt={now - 1_000} />);
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="41"');
    expect(html).toContain('41%');
    expect(html).toContain('2m 5s elapsed');
    expect(html).toContain('Last progress 1m 0s ago');
    expect(html).toContain('Last reply just now');
    expect(html).not.toContain('Status delayed');
  });

  it.each([[10, 'Prepare'], [50, 'Check'], [60, 'Backup'], [70, 'Apply'], [80, 'Startup'], [95, 'Finish']] as const)(
    'highlights the correct modpack step at %i percent', (progressPercent, name) => {
      const html = render(<JobMeter job={{ ...job, progressPercent }} label="Update modpack" modpack />);
      expect(html).toMatch(new RegExp(`aria-current="step"[^>]*>${name}</li>`));
      expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    },
  );

  it('does not present rollback as finishing the new install', () => {
    const recovery = { ...job, progressPercent: 97, stage: 'Recovery · Restoring files' };
    const html = render(<JobMeter job={recovery} label="Update modpack" modpack checkedAt={now} />);
    expect(html).toContain('progress--warning');
    expect(html).not.toContain('Finish');
  });

  it('shows a real zero while queued and never guesses a phase for unrelated jobs', () => {
    const queued = { ...job, progressPercent: 0 };
    const html = render(<JobMeter job={queued} label="Server backup" checkedAt={null} />);
    expect(html).toContain('aria-valuenow="0"');
    expect(html).toContain('Checking status');
    expect(html).not.toContain('Modpack update steps');
  });

  it('distinguishes a slow response, retry and paused checks without claiming the job failed', () => {
    const delayed = render(<JobMeter job={job} label="Server update" checkedAt={now - 12_000} />);
    expect(delayed).toContain('Status delayed');
    expect(delayed).toContain('Last reply 12s ago');
    expect(delayed).not.toContain('failed');
    expect(render(<JobMeter job={job} label="Server update" checkedAt={now} retrying />)).toContain('Status delayed');
    expect(render(<JobMeter job={job} label="Server update" checkedAt={null} paused />)).toContain('Checks paused');
  });
});

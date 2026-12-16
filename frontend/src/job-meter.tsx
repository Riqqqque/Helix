import { useEffect, useState } from 'preact/hooks';
import type { BrokerJob } from './control-api';
import { ProgressBar } from './dashboard-ui';
import { formatDuration } from './format';
import { lastOperationResponse } from './operation-continuity';

type JobSample = Pick<BrokerJob, 'id' | 'stage' | 'progressPercent' | 'createdAtUnixMs' | 'updatedAtUnixMs'>;

interface MeterProps {
  job: JobSample;
  label: string;
  modpack?: boolean;
  checkedAt?: number | null;
  paused?: boolean;
  retrying?: boolean;
  danger?: boolean;
}

// Match the milestones in native/modpacks.rs. During recovery the percentage
// belongs to the whole job, not to the remaining steps of a successful update.
const phases = [
  [0, 'Prepare'], [50, 'Check'], [60, 'Backup'],
  [70, 'Apply'], [80, 'Startup'], [95, 'Finish'],
] as const;

function age(now: number, since: number) {
  const seconds = Math.max(0, Math.floor((now - since) / 1_000));
  return seconds < 2 ? 'just now' : `${formatDuration(seconds)} ago`;
}

export function JobMeter({ job, label, modpack, checkedAt, paused, retrying, danger }: MeterProps) {
  const [mounted] = useState(() => Date.now());
  const [now, setNow] = useState(mounted);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  const response = checkedAt === undefined ? lastOperationResponse(job.id) : checkedAt;
  const delayed = paused || retrying || now - (response ?? mounted) >= 12_000;
  const contact = paused ? 'Checks paused' : delayed ? 'Status delayed' : null;
  const percent = Math.min(100, Math.max(0, job.progressPercent));
  const recovery = modpack && job.stage.startsWith('Recovery');
  const phase = percent === 0 ? -1 : phases.findLastIndex(([start]) => percent >= start);
  const elapsed = formatDuration(Math.max(0, (now - job.createdAtUnixMs) / 1_000));
  return (
    <div class="job-meter" aria-live="off">
      <div class="job-meter__summary">
        <b>{percent}%</b>
        <small>{elapsed} elapsed</small>
      </div>
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <ProgressBar value={percent} tone={danger ? 'danger' : recovery || delayed ? 'warning' : 'normal'} />
      </div>
      {modpack && !recovery && (
        <ol class="job-meter__phases" aria-label="Modpack update steps">
          {phases.map(([, name], index) => (
            <li key={name} aria-current={index === phase ? 'step' : undefined} class={index < phase ? 'is-done' : ''}>
              {name}
            </li>
          ))}
        </ol>
      )}
      <div class="job-meter__timing">
        <small>Last progress {age(now, job.updatedAtUnixMs)}</small>
        <small class={delayed ? 'is-delayed' : ''}>
          {contact && <b role="status">{contact}</b>}
          {contact && response !== null && ' · '}
          {response !== null ? `Last reply ${age(now, response)}` : !contact && 'Checking status…'}
        </small>
      </div>
    </div>
  );
}

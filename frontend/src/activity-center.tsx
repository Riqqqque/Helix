import { useState } from 'preact/hooks';
import type { DashboardData } from './dashboard-model';
import { PageHead } from './dashboard-ui';
import { formatTimestamp } from './format';
import { JobMeter } from './job-meter';
import type { ResumableOperation } from './operation-continuity';
import { actions, advice, conditions, describe, matches, type Action, type Rule, type useWatches } from './watch-rules';
import './activity-center.css';

export function ActivityCenter({ data, jobs, watches }: {
  data: DashboardData; jobs: ResumableOperation[]; watches: ReturnType<typeof useWatches>;
}) {
  const [draft, set] = useState<Rule>({ condition: 'disk', percent: 90, enabled: true, minutes: 5 });
  const [filter, setFilter] = useState('all');
  const existing = watches.rules.find(rule => rule.condition === draft.condition);
  const threshold = draft.condition === 'disk' || draft.condition === 'memory';
  const selected = jobs.filter(j => filter === 'all' || (filter === 'active' ? j.status === 'queued' || j.status === 'running'
    : j.status === 'failed' || j.status === 'unavailable'));
  return <div class="page activity">
    <PageHead title="Activity" detail="Check recent jobs and set up alerts for this browser." />
    <section><header><h2>Recent jobs</h2><select aria-label="Filter jobs" value={filter} onChange={e => setFilter(e.currentTarget.value)}>
      <option value="all">All jobs</option><option value="active">In progress</option><option value="failed">Needs attention</option>
    </select></header>
    {!selected.length && <p>No matching jobs in the last seven days.</p>}
    {selected.map(job => <article key={job.id}>
      <header><strong>{job.label} · {job.status}</strong><small>{formatTimestamp(job.createdAtUnixMs)}</small></header>
      <p>{job.stage}</p>
      {(job.status === 'running' || job.status === 'queued') && <JobMeter job={job} label={job.label} />}
      {job.error && <p class="activity-error">{job.error}</p>}
    </article>)}</section>
    <section><h2>Alert rules</h2>
    <p>Rules use fresh readings while this tab is visible. They can notify you or log a match once per incident. They never run commands on the server.</p>
    {watches.temporary && <p role="alert">Browser storage is unavailable. Changes may be lost on reload.</p>}
    <form onSubmit={event => { event.preventDefault(); watches.set({ ...draft, enabled: true }); }}>
      <label>When<select value={draft.condition} onChange={event => {
        const condition = event.currentTarget.value as Rule['condition'];
        set(watches.rules.find(r => r.condition === condition) ?? { ...draft, condition, minutes: condition === 'backup' ? 0 : 5 });
      }}>{Object.entries(conditions).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
      {threshold && <label>Percent<input type="number" min={1} max={100} required value={draft.percent}
        onInput={e => set({ ...draft, percent: Number(e.currentTarget.value) })} /></label>}
      <label>For minutes<input type="number" min={0} max={180} required value={draft.minutes}
        onInput={e => set({ ...draft, minutes: Number(e.currentTarget.value) })} /></label>
      <label>If<select value={draft.quiet ? 'quiet' : 'any'} onChange={e => set({ ...draft, quiet: e.currentTarget.value === 'quiet' })}>
        <option value="any">Always</option><option value="quiet">No tracked job is active</option>
      </select></label>
      <label>Then<select value={draft.action ?? 'notify'} onChange={e => set({ ...draft, action: e.currentTarget.value as Action })}>
        {Object.entries(actions).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
      </select></label>
      <button type="submit" class="button button--primary">{existing ? 'Update and enable' : 'Add alert'}</button>
    </form>
    <p role="status">Preview · {describe(draft)} {draft.minutes > 0 ? 'for ' + draft.minutes + ' min' : ''} {draft.quiet ? 'while no tracked job is active' : ''} → {actions[draft.action ?? 'notify']}. {matches(draft, data, jobs) ? 'Matches current readings.' : 'No confirmed match.'}</p>
    {draft.action === 'advise' && <p>{advice(draft, data)}</p>}
    {watches.rules.map(r => <article key={r.condition}><header>
      <strong>{describe(r)} · {r.minutes ? r.minutes + ' min' : 'Immediate'} · {actions[r.action ?? 'notify']}{r.quiet ? ' · When free' : ''}</strong>
      <button class="button button--quiet" type="button" onClick={() => watches.set({ ...r, enabled: !r.enabled })}>{r.enabled ? 'Pause' : 'Enable'}</button>
      <button class="button button--quiet" type="button" onClick={() => watches.set(r, true)}>Remove</button>
    </header></article>)}
    </section>
    <section><header><h2>Alert history</h2>{watches.events.length > 0 && <button type="button" class="button button--quiet" onClick={watches.clear}>Clear history</button>}</header>
    {!watches.events.length && <p>No rule has triggered here yet.</p>}
    {watches.events.map((e, i) => <article key={i}>{conditions[e.condition]} · {actions[e.action ?? 'notify']} · {formatTimestamp(e.at)}</article>)}
    </section>
  </div>;
}

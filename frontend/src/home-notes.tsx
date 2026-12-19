import { useEffect, useMemo, useState } from 'preact/hooks';
import { parseNoteWidgetConfiguration, type HomeWidget } from './home-layout';
import { formatTimestamp } from './format';

const taskPattern = /^(\s*[-*] \[)([ xX])\] (.+)$/u;
const duePattern = / @due\((\d{4}-\d{2}-\d{2}T\d{2}:\d{2})\)$/u;

function dueTime(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16) === value ? date.getTime() : null;
}

export function toggleNoteTask(content: string, index: number): string {
  const lines = content.split('\n');
  const line = lines[index];
  const match = line?.match(taskPattern);
  if (!match || !line) return content;
  const position = match[1]!.length;
  lines[index] = line.slice(0, position) + (match[2] === ' ' ? 'x' : ' ') + line.slice(position + 1);
  return lines.join('\n');
}

// Only these inline spans are interpreted. All HTML, URLs and media remain
// plain text. Matching is bounded and never recurses into nested formatting.
function inline(text: string) {
  return text.split(/(\*\*[^*]{1,512}\*\*|\*[^*]{1,512}\*|`[^`]{1,512}`|~~[^~]{1,512}~~)/gu)
    .map((part, i) => {
      if (i % 2 === 0) return part;
      if (part.startsWith('**')) return <strong key={i}>{part.slice(2, -2)}</strong>;
      if (part.startsWith('~~')) return <s key={i}>{part.slice(2, -2)}</s>;
      if (part.startsWith('*')) return <em key={i}>{part.slice(1, -1)}</em>;
      return <code key={i}>{part.slice(1, -1)}</code>;
    });
}

export function NotePreview({ content, editable, change }: {
  content: string; editable: boolean; change: (content: string) => void;
}) {
  return <div class="home-note home-note-markdown">{content.split('\n').map((line, i) => {
    const task = line.match(taskPattern);
    if (task) {
      const checked = task[2] !== ' ';
      const text = task[3]!;
      const marker = text.match(duePattern);
      const due = marker ? dueTime(marker[1]!) : null;
      return <label key={i}>
        <input type="checkbox" checked={checked} disabled={!editable}
          onChange={() => change(toggleNoteTask(content, i))} />
        <span>{inline(due === null ? text : text.replace(duePattern, ''))}
          {due !== null && <small>Due {formatTimestamp(due)}</small>}</span>
      </label>;
    }
    if (/^#{1,3} /u.test(line)) return <strong class="home-note-heading" key={i}>{inline(line.slice(line.indexOf(' ') + 1))}</strong>;
    return <div key={i}>{inline(line.replace(/^[-*] /u, '• '))}</div>;
  })}</div>;
}

export function NewReminder({ add, close }: { add: (line: string) => boolean; close: () => void }) {
  const [label, setLabel] = useState('');
  const [date, setDate] = useState('');
  const valid = label.trim() && dueTime(date) !== null;
  return <form class="home-note-reminder" onSubmit={(event) => {
    event.preventDefault();
    if (valid && add(`- [ ] ${label.trim()} @due(${date})`)) close();
  }}>
    <input aria-label="Reminder text" placeholder="Remember to…" required maxLength={160}
      value={label} onInput={(event) => setLabel(event.currentTarget.value)} />
    <input aria-label="Due in local time" required type="datetime-local" value={date}
      onInput={(event) => setDate(event.currentTarget.value)} />
    <small>Shown on this Home while open, in the device’s local time.</small>
    <div><button type="submit" class="button" disabled={!valid}>Add reminder</button>
      <button type="button" class="button button--quiet" onClick={close}>Cancel</button></div>
  </form>;
}

export function noteReminders(widgets: readonly HomeWidget[]) {
  const reminders: Array<{ widget: HomeWidget; pageId: string; title: string; due: number }> = [];
  for (const widget of widgets) {
    if (widget.kind !== 'note' || !widget.content.includes('@due(')) continue;
    for (const page of parseNoteWidgetConfiguration(widget.content).pages) {
      for (const line of page.content.split('\n')) {
        const task = line.match(taskPattern);
        if (!task || task[2] !== ' ') continue;
        const text = task[3]!;
        const marker = text.match(duePattern);
        const due = marker ? dueTime(marker[1]!) : null;
        if (due !== null) reminders.push({ widget, pageId: page.id, title: text.replace(duePattern, ''), due });
      }
    }
  }
  return reminders.sort((a, b) => a.due - b.due);
}

export function HomeReminders({ widgets, open }: {
  widgets: HomeWidget[]; open: (widget: HomeWidget, pageId: string) => void;
}) {
  const reminders = useMemo(() => noteReminders(widgets), [widgets]);
  const [now, setNow] = useState(Date.now);
  const next = reminders.find((item) => item.due > now);
  useEffect(() => {
    if (!next) return;
    const refresh = () => setNow(Date.now());
    const timer = window.setTimeout(refresh, Math.min(2_147_483_647, Math.max(0, next.due - Date.now())));
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [next, now]);
  const due = reminders.filter((item) => item.due <= now);
  if (!due.length) return null;
  return <section class="home-reminders" aria-label="Due reminders" aria-live="polite">
    <strong>{due.length} due</strong>
    {due.slice(0, 4).map((item, i) => <button type="button" key={i} class="button button--quiet"
      title={formatTimestamp(item.due)} onClick={() => open(item.widget, item.pageId)}>{item.title}</button>)}
  </section>;
}

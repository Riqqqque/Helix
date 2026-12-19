import { normalizeShortcutUrl, parseNoteWidgetConfiguration, type HomeTemplate } from './home-layout';

export function searchHomes(homes: HomeTemplate[], query: string) {
  const term = query.trim().toLowerCase();
  const matches: Array<{ id: string; label: string; home: string; url?: string; note?: string }> = [];
  if (!term) return matches;
  for (const home of homes) {
    for (const widget of home.widgets) {
      const id = home.id + '/' + widget.id;
      if (widget.kind === 'shortcut') {
        const url = normalizeShortcutUrl(widget.url);
        if (!url) continue;
        const parsed = new URL(url);
        if (parsed.username || parsed.password) continue;
        if ([widget.title, parsed.hostname, home.name, widget.folder ?? ''].some(s => s.toLowerCase().includes(term))) {
          matches.push({ id, home: home.name, label: widget.title, url });
        }
      } else if (widget.kind === 'note') {
        for (const page of parseNoteWidgetConfiguration(widget.content).pages) {
          if ([widget.title, page.title, page.content].some(s => s.toLowerCase().includes(term))) {
            matches.push({ id: id + '/' + page.id, label: widget.title + ' · ' + page.title, home: home.name, note: page.content });
          }
        }
      }
    }
  }
  return matches;
}

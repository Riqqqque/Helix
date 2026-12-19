import { describe, expect, it, vi } from 'vitest';
import render from 'preact-render-to-string';
import type { HostInventory } from './control-api';
import { noteReminders, NotePreview, toggleNoteTask } from './home-notes';
import { applyMobileOrder, inShortcutFolder, listeningLocally, mobileWidgets, shortcutFolders } from './home-organize';
import { defaultHomeWidgets, normalizeHomeWidgets, type HomeWidget, validShortcutFolder } from './home-layout';

const shortcut: HomeWidget = {
  ...defaultHomeWidgets[0]!, kind: 'shortcut', folder: 'Media/TV', id: 'link', url: 'https://example.com/',
  layout: { x: 0, y: 0, w: 2, h: 3 },
};
const note: HomeWidget = { ...defaultHomeWidgets.find((widget) => widget.kind === 'note')!, id: 'note' };

describe('Home organization', () => {
  it('preserves desktop positions while reordering narrow screens', () => {
    const desktop = [shortcut, note];
    const reordered = applyMobileOrder(desktop, ['note', 'link']);
    expect(reordered[0]?.layout).toEqual(shortcut.layout);
    expect(mobileWidgets(normalizeHomeWidgets(reordered)).map((entry) => entry.id)).toEqual(['note', 'link']);
    expect(applyMobileOrder(reordered, [])).toEqual(desktop);
    expect(shortcut.mobileOrder).toBeUndefined();
    expect(normalizeHomeWidgets([{ ...shortcut, mobileOrder: 32 }])[0]?.mobileOrder).toBeUndefined();
  });

  it('groups shortcuts by path segment and rejects ambiguous folders', () => {
    expect(shortcutFolders([shortcut, note])).toEqual(['Media', 'Media/TV']);
    expect(inShortcutFolder(shortcut, 'Media')).toBe(true);
    expect(inShortcutFolder(shortcut, 'Med')).toBe(false);
    expect(inShortcutFolder(note, 'Media')).toBe(false);
    expect(inShortcutFolder(note, '')).toBe(true);
    for (const path of ['Media//TV', 'A/B/C/D/E', 'a/'.repeat(48) + 'b', 'Media /TV', 'Media/\nTV']) {
      expect(validShortcutFolder(path)).toBe(false);
    }
    expect(normalizeHomeWidgets([{ ...note, folder: 'Private' }])[0]?.folder).toBeUndefined();
  });

  it('only identifies a matching local TCP listener', () => {
    const inventory = {
      interfaces: [{ addresses: [{ address: '192.0.2.10' }] }],
      listeners: [{ address: '0.0.0.0', port: 443, protocol: 'tcp' }, { address: '0.0.0.0', port: 80, protocol: 'udp' }],
    } as HostInventory;
    expect(listeningLocally(new URL('https://192.0.2.10'), inventory)).toBe(true);
    expect(listeningLocally(new URL('https://192.0.2.11'), inventory)).toBe(false);
    expect(listeningLocally(new URL('http://192.0.2.10'), inventory)).toBe(false);
    expect(listeningLocally(new URL('https://example.com'), inventory)).toBe(false);
  });
});

describe('Home note preview', () => {
  it('keeps HTML, links and media inert and respects locked notes', () => {
    const content = '# Header\n**bold** and *italic*\n<img src="x">\n[go](javascript:x)\n- [ ] Task';
    const html = render(<NotePreview content={content} editable={false} change={vi.fn()} />);
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em>italic</em>');
    expect(html).toContain('disabled');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('href=');
  });

  it('toggles exactly one task and skips completed and malformed reminders', () => {
    const content = '- [ ] First @due(2027-03-10T16:00)\n- [ ] Earlier @due(2027-03-10T09:00)\n- [ ] Invalid @due(2027-02-31T09:00)';
    const lines = toggleNoteTask(content, 1);
    expect(toggleNoteTask(lines, 1)).toBe(content);
    expect(toggleNoteTask(content, 3)).toBe(content);
    expect(noteReminders([{ ...note, content }]).map((task) => task.title)).toEqual(['Earlier', 'First']);
    expect(noteReminders([{ ...note, content: lines }]).map((task) => task.title)).toEqual(['First']);
  });
});

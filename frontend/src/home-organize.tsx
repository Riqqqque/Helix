import { useState } from 'preact/hooks';
import type { HostInventory } from './control-api';
import { validShortcutFolder, type HomeWidget } from './home-layout';
import { Dialog } from './modal';

export function shortcutFolders(widgets: HomeWidget[]) {
  const paths = new Set<string>();
  for (const widget of widgets) {
    if (widget.kind !== 'shortcut' || !widget.folder || !validShortcutFolder(widget.folder)) continue;
    const parts = widget.folder.split('/');
    for (let i = 1; i <= parts.length; i++) paths.add(parts.slice(0, i).join('/'));
  }
  return [...paths].sort((a, b) => a.localeCompare(b));
}

export function inShortcutFolder(widget: HomeWidget, folder: string) {
  return !folder || (widget.kind === 'shortcut' &&
    (widget.folder === folder || !!widget.folder?.startsWith(folder + '/')));
}

export function FolderInput({ path, setPath }: { path: string; setPath: (value: string) => void }) {
  return <label><span>Folder (optional)</span>
    <input value={path} maxLength={96} placeholder="Media/TV" onInput={(event) => setPath(event.currentTarget.value)} />
    {path && !validShortcutFolder(path) && <small role="alert">Use up to four folder names separated by / without spaces around the slash.</small>}
  </label>;
}

export function FolderSetting({ widget, change }: { widget: HomeWidget; change: (folder: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <FolderInput path={draft ?? widget.folder ?? ''} setPath={(value) => {
    if (value && !validShortcutFolder(value)) setDraft(value);
    else {
      setDraft(null);
      change(value);
    }
  }} />;
}

export function mobileWidgets(ordered: HomeWidget[]) {
  return [...ordered].sort((a, b) => (a.mobileOrder ?? 32) - (b.mobileOrder ?? 32));
}

export function applyMobileOrder(widgets: HomeWidget[], order: string[]) {
  return widgets.map((widget) => {
    const item = { ...widget };
    const index = order.indexOf(widget.id);
    if (index >= 0) item.mobileOrder = index;
    else delete item.mobileOrder;
    return item;
  });
}

export function MobileOrder({ desktop, save, close }: {
  desktop: HomeWidget[]; save: (ids: string[]) => void; close: () => void;
}) {
  const [order, setOrder] = useState(() => mobileWidgets(desktop));
  function move(index: number, change: number) {
    const copy = [...order];
    copy.splice(index + change, 0, ...copy.splice(index, 1));
    setOrder(copy);
  }
  return <Dialog title="Mobile widget order" onClose={close}>
    <p>Arrange the single-column layout for narrow screens. The desktop grid stays as it is.</p>
    <ol class="home-mobile-order">{order.map((widget, i) => <li key={widget.id}>
      <span>{i + 1}. {widget.title}</span>
      <button type="button" class="button" aria-label={`Move ${widget.title} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
      <button type="button" class="button" aria-label={`Move ${widget.title} down`} disabled={i === order.length - 1} onClick={() => move(i, 1)}>↓</button>
    </li>)}</ol>
    <div class="dialog-actions">
      <button type="button" class="button button--quiet" onClick={() => save([])}>Use desktop order</button>
      <button type="button" class="button button--primary" onClick={() => save(order.map((item) => item.id))}>Save order</button>
    </div>
  </Dialog>;
}

// A matching bound TCP socket is useful evidence for a local shortcut.
// It does not establish that a remote URL is reachable or the app is healthy.
export function listeningLocally(service: URL, inventory: HostInventory | null): boolean {
  const host = service.hostname.replace(/^\[|\]$/gu, '');
  if (!inventory || host === '::1' || host.startsWith('127.')
    || !inventory.interfaces.some((item) => item.addresses.some((entry) => entry.address === host))) return false;
  const port = Number(service.port || (service.protocol === 'https:' ? 443 : 80));
  return inventory.listeners.some((listener) => listener.protocol.startsWith('tcp')
    && listener.port === port && (listener.address === host
      || listener.address === (host.includes(':') ? '::' : '0.0.0.0')));
}

import { useEffect, useRef, useState } from 'preact/hooks';
import { droppedClientPack, hasClientPins, loaderNames, localImportAllowed, readClientPack, selectedClientFiles, type ClientPack } from './client-pack';
import { formatBytes } from './format';
import { matchingRelease, type ModpackSelection } from './modpack-api';
import { ApiError } from './api';

export function ClientPackPicker({ pack, onChange, onSelect, csrfToken, onSessionExpired, supported }: {
  pack: ClientPack | null;
  onChange: (pack: ClientPack | null) => void;
  onSelect: (selection: ModpackSelection) => void;
  csrfToken: string;
  supported: readonly string[];
  onSessionExpired: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const zip = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    setError(null);
    setBusy(true);
    try {
      await action(next.signal);
    } catch (cause) {
      if (next.signal.aborted) return;
      if (cause instanceof ApiError && (cause.status === 401 || cause.code === 'csrf_rejected')) onSessionExpired();
      else setError(cause instanceof Error ? cause.message : 'Could not read the pack.');
    } finally {
      if (!next.signal.aborted) setBusy(false);
    }
  }
  function pick(files: File[], isFolder: boolean) {
    if (!files.length || busy) return;
    onChange(null);
    void run(async signal => {
      const selected = await (isFolder ? readClientPack(files, true) : selectedClientFiles(files));
      if (!signal.aborted) onChange(selected);
    });
  }
  function matchRelease() {
    const release = pack?.release;
    if (!release || !pack) return;
    onChange({ ...pack, localOverride: false });
    void run(async signal => {
      const matched = await matchingRelease(release, csrfToken, signal);
      if (!signal.aborted) onSelect(matched);
    });
  }

  return <section class="client-pack" aria-busy={busy}>
    <div class="client-pack-source" onDragOver={event => event.preventDefault()}
      onDrop={event => {
        event.preventDefault();
        const data = event.dataTransfer;
        if (!data || busy) return;
        onChange(null);
        void run(async signal => {
          const selected = await droppedClientPack(data, signal);
          if (!signal.aborted) onChange(selected);
        });
      }}>
      <strong>{pack?.name ?? 'Drop an instance, mods, JARs and configs, or one ZIP'}</strong>
      <small>{pack ? (pack.zip ? 'Entire ZIP' : pack.files.length + ' selected files') + ' · ' + formatBytes(pack.bytes)
        : 'Folders include mod JARs and supported settings from config and defaultconfigs. ZIP files upload in full. Maximum 2 GiB.'}</small>
      <div>
        <button type="button" disabled={busy} class="button button--quiet" onClick={() => folder.current?.click()}>Choose folder</button>
        <button type="button" disabled={busy} class="button button--quiet" onClick={() => zip.current?.click()}>Choose files</button>
        <input hidden type="file" multiple {...{ webkitdirectory: true }} ref={folder}
          onChange={e => { pick(Array.from(e.currentTarget.files ?? []), true); e.currentTarget.value = ''; }} />
        <input hidden type="file" multiple ref={zip}
          onChange={e => { pick(Array.from(e.currentTarget.files ?? []), false); e.currentTarget.value = ''; }} />
      </div>
    </div>
    {pack?.release && <div class="client-pack-match">
      <strong>CurseForge release detected · recommended</strong>
      <small>Use the publisher’s files and keep update tracking. Only the project and release IDs go to Helix. Local changes stay on this device.</small>
      <button type="button" disabled={busy} class="button button--primary" onClick={matchRelease}>Use matching release</button>
      <label class="check-row">
        <input type="checkbox" class="toggle-input" disabled={busy} checked={pack.localOverride === true}
          onChange={event => onChange({ ...pack, localOverride: event.currentTarget.checked })} />
        <span><strong>Use local files instead</strong><small>Skip the publisher’s server pack and manage updates manually.</small></span>
      </label>
    </div>}
    {busy && <small role="status">Checking pack…</small>}
    {error && <small role="alert">{error}</small>}
    {pack && localImportAllowed(pack) && <>
      <div class="client-pack-pins">
        <label class="field"><span>Minecraft</span>
          <input required maxLength={64} placeholder="1.21.1" disabled={busy} value={pack.minecraft} onInput={e => onChange({ ...pack, minecraft: e.currentTarget.value.trim() })} />
        </label>
        <label class="field"><span>Loader</span>
          <select required disabled={busy} value={pack.loader} onChange={e => onChange({ ...pack, loader: e.currentTarget.value as ClientPack['loader'], version: '' })}>
            <option value="">Choose…</option>
            {Object.entries(loaderNames).map(([key, name]) => <option key={key} value={key} disabled={!supported.includes(key)}>{name}</option>)}
          </select>
        </label>
        <label class="field"><span>Loader version</span>
          <input required maxLength={64} placeholder="Exact version" disabled={busy} value={pack.version} onInput={e => onChange({ ...pack, version: e.currentTarget.value.trim() })} />
        </label>
      </div>
      <small>Check both versions against your launcher. Local packs use manual updates. Review configuration for passwords or API keys before uploading.</small>
      {pack.loader && pack.version && pack.minecraft && !hasClientPins(pack) && <small role="alert">Enter exact Minecraft and loader versions starting with a digit.</small>}
      {pack.loader && !supported.includes(pack.loader) && <small role="alert">This host does not support the selected loader.</small>}
      {!pack.zip && <details><summary>Review files to upload</summary>
        <pre>{pack.files.map(entry => entry.path).join('\n')}</pre>
      </details>}
    </>}
  </section>;
}

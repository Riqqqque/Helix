import { useEffect, useRef, useState } from 'preact/hooks';
import type { HomeTemplate } from './home-layout';
import { decryptHomes, encryptHomes } from './home-history-file';
import { Dialog } from './modal';

export function HomeTransfer({ exporting, homes, close, finish }: {
  exporting: boolean;
  homes: HomeTemplate[];
  close: () => void;
  finish: (preview?: HomeTemplate[]) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const passphrase = useRef<HTMLInputElement>(null);
  const confirmation = useRef<HTMLInputElement>(null);
  const active = useRef(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => { active.current = false; }, []);
  const submit = async () => {
    const password = passphrase.current?.value ?? '';
    if (busy || !active.current) return;
    if (password.trim().length < 14) {
      setError('Use at least 14 characters.');
      return;
    }
    if (exporting && password !== confirmation.current?.value) {
      setError('The passphrases must match.');
      return;
    }
    const source = file.current?.files?.[0];
    if (!exporting && !source) {
      setError('Choose an encrypted Home file.');
      return;
    }
    setBusy(true);
    setError('');
    if (passphrase.current) passphrase.current.value = '';
    if (confirmation.current) confirmation.current.value = '';
    try {
      if (!exporting && source) {
        const preview = await decryptHomes(source, password);
        if (active.current) finish(preview);
      } else {
        const blob = await encryptHomes(homes, password);
        if (!active.current) return;
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `helix-homes-${new Date().toISOString().replace(/[:.]/gu, '-')}.helix-home`;
        try {
          link.click();
        } finally {
          window.setTimeout(() => URL.revokeObjectURL(link.href), 1_000);
        }
        finish();
      }
    } catch {
      if (active.current) setError(exporting
        ? 'Could not create this file. Keep this tab open and check your Home limits.'
        : 'Could not open this file. Check the passphrase and use an intact Helix file up to 4 MiB.');
    } finally {
      if (active.current) setBusy(false);
    }
  };
  return <Dialog title={exporting ? 'Save encrypted Homes' : 'Open encrypted Homes'} onClose={close}>
    <form class="home-history__confirm" autoComplete="off" onSubmit={(event) => {
      event.preventDefault();
      void submit();
    }}>
      <p>{exporting
        ? 'Save all Homes in this tab, including unsynced edits. Use a unique passphrase and keep it safe. Helix cannot reset it.'
        : 'Open a file on this device to preview its contents. Restoring changes requires a separate confirmation.'}</p>
      {!exporting && <label>Encrypted Home file
        <input type="file" ref={file} accept=".helix-home" disabled={busy} required />
      </label>}
      <label>Passphrase
        <input type="password" ref={passphrase} minLength={14} maxLength={512} autoComplete="new-password" disabled={busy} required />
      </label>
      {exporting && <label>Confirm passphrase
        <input type="password" ref={confirmation} minLength={14} maxLength={512} autoComplete="new-password" disabled={busy} required />
      </label>}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" class="button button--quiet" onClick={close}>Cancel</button>
        <button type="submit" class="button button--primary" disabled={busy}>
          {busy ? 'Working…' : exporting ? 'Download file' : 'Preview file'}
        </button>
      </footer>
    </form>
  </Dialog>;
}

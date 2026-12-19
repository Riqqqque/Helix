import type { ComponentChild } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';

interface Session {
  csrfToken: string;
  onSessionExpired: () => void;
}

export interface Transfer {
  parent: string;
  running: boolean;
  cancel: () => void;
  toggle: () => void;
  view: () => ComponentChild;
}

let session: Session | null = null;
let transfer: Transfer | null = null;
const listeners = new Set<() => void>();

export function bindTransferSession(owner: Session): () => void {
  if (session) {
    const old = transfer;
    transfer = null;
    old?.cancel();
  }
  session = owner;
  return () => {
    if (session !== owner) return;
    session = null;
    const previous = transfer;
    transfer = null;
    previous?.cancel();
  };
}

export function beginTransfer(csrfToken: string, next: Transfer) {
  const owner = session;
  if (!owner || csrfToken !== owner.csrfToken) throw new Error('Sign in again before uploading.');
  if (transfer?.running) throw new Error('Finish or cancel your current upload first.');
  transfer = next;
  function notify(dismiss = false) {
    if (transfer !== next) return false;
    if (dismiss) transfer = null;
    for (const listener of listeners) listener();
    return true;
  }
  notify();
  return {
    notify,
    expired: () => {
      if (session === owner && transfer === next) owner.onSessionExpired();
    },
  };
}

export function useFileTransfer(csrfToken: string): Transfer | null {
  const [, redraw] = useState(0);
  useLayoutEffect(() => {
    const listener = () => redraw(count => count + 1);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, []);
  return currentTransfer(csrfToken);
}

export function currentTransfer(csrfToken: string): Transfer | null {
  return session?.csrfToken === csrfToken ? transfer : null;
}

// Mounted once in the authenticated shell. The uploader and controls stay in
// the lazy Files bundle. A session change invalidates all old callbacks.
export function FileTransferStatus({ csrfToken, onSessionExpired }: Session) {
  const current = useFileTransfer(csrfToken);
  const expire = useRef(onSessionExpired);
  expire.current = onSessionExpired;
  useLayoutEffect(() => bindTransferSession({ csrfToken, onSessionExpired: () => expire.current() }), [csrfToken]);
  return <>{current?.view()}</>;
}

import {
  normalizeHomeTemplates, normalizeShortcutUrl, widgetContentFits, type HomeTemplate,
} from './home-layout';

// v1 uses a fixed work factor and binary lengths. Never accept cryptographic
// parameters from an untrusted file, or put names or titles in the clear.
const prefix = new TextEncoder().encode('HELIX-HOME-1\n');
const saltBytes = 16;
const ivBytes = 12;
const bodyOffset = prefix.length + saltBytes + ivBytes;
export const MAX_HOME_FILE_BYTES = 4 * 1024 * 1024;

function unchanged(raw: unknown, parsed: unknown): boolean {
  if (raw === parsed) return true;
  if (!raw || !parsed || typeof raw !== 'object' || typeof parsed !== 'object'
      || Array.isArray(raw) !== Array.isArray(parsed)) return false;
  const input = raw as Record<string, unknown>;
  const normalized = parsed as Record<string, unknown>;
  return Object.keys(input).length === Object.keys(normalized).length
    && Object.entries(normalized).every(([key, value]) => Object.hasOwn(input, key) && unchanged(input[key], value));
}

// The normalizer is deliberately forgiving during ordinary startup. A recovery
// file must round-trip without dropping a page, an unknown widget or a layout.
export function checkedHomeFile(raw: unknown): HomeTemplate[] {
  const homes = normalizeHomeTemplates(raw);
  if (!unchanged(raw, homes) || homes.some((home) => home.widgets.some((widget) =>
    !widgetContentFits(widget.content)
      || (widget.kind === 'shortcut' && widget.url && !normalizeShortcutUrl(widget.url))))) {
    throw new Error('Invalid Home recovery data.');
  }
  return homes;
}

async function fileKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, usage: 'encrypt' | 'decrypt') {
  if (passphrase.trim().length < 14 || passphrase.length > 512) throw new Error('Invalid passphrase length.');
  const bytes = new TextEncoder().encode(passphrase);
  try {
    const material = await crypto.subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveKey']);
    return await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' }, material,
      { name: 'AES-GCM', length: 256 }, false, [usage],
    );
  } finally {
    bytes.fill(0);
  }
}

export async function encryptHomes(homes: HomeTemplate[], passphrase: string): Promise<Blob> {
  const plaintext = new TextEncoder().encode(JSON.stringify(checkedHomeFile(homes)));
  try {
    if (plaintext.length + bodyOffset + 16 > MAX_HOME_FILE_BYTES) throw new Error('Home file too large.');
    const salt = crypto.getRandomValues(new Uint8Array(saltBytes));
    const iv = crypto.getRandomValues(new Uint8Array(ivBytes));
    const key = await fileKey(passphrase, salt, 'encrypt');
    const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: prefix }, key, plaintext);
    return new Blob([prefix, salt, iv, sealed], { type: 'application/octet-stream' });
  } finally {
    plaintext.fill(0);
  }
}

export async function decryptHomes(file: Blob, passphrase: string): Promise<HomeTemplate[]> {
  if (file.size <= bodyOffset + 16 || file.size > MAX_HOME_FILE_BYTES) throw new Error('Invalid Home file size.');
  const data = new Uint8Array(await file.arrayBuffer());
  if (!prefix.every((byte, index) => byte === data[index])) throw new Error('Unknown Home file.');
  const key = await fileKey(passphrase, data.subarray(prefix.length, bodyOffset - ivBytes), 'decrypt');
  const iv = data.subarray(bodyOffset - ivBytes, bodyOffset);
  const plaintext = new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: prefix }, key, data.subarray(bodyOffset),
  ));
  try {
    const decoded: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
    return checkedHomeFile(decoded);
  } finally {
    plaintext.fill(0);
  }
}

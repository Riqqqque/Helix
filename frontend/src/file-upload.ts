import { ApiError, expectNumber, expectRecord, expectString, requestJson } from './api';

export const MAX_STORAGE_UPLOAD_BYTES = 256 * 1024 * 1024;
export const MAX_CUSTOM_JAR_UPLOAD_BYTES = 768 * 1024 * 1024;
export const MAX_CLIENT_PACK_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;
export const DEFAULT_UPLOAD_CHUNK_BYTES = 2 * 1024 * 1024;

export type FileUploadPurpose = 'storage' | 'custom_jar' | 'client_pack';

export interface FileUploadStart {
  uploadId: string;
  expectedSize: number;
  maxChunkBytes: number;
  purpose: FileUploadPurpose;
}

function ignoreResponse(value: unknown): void {
  void value;
}

export function uploadBaseName(name: string): string {
  const normalized = name.replaceAll('\\', '/');
  const parts = normalized.split('/');
  return (parts[parts.length - 1] ?? '').trim();
}

export function isSafeUploadName(name: string): boolean {
  const base = uploadBaseName(name);
  return (
    base === name &&
    base.length > 0 &&
    base.length <= 255 &&
    base !== '.' &&
    base !== '..' &&
    !base.startsWith('.') &&
    !base.includes('/') &&
    !base.includes('\\') &&
    !base.includes('\0')
  );
}

export function maxUploadBytes(purpose: FileUploadPurpose): number {
  if (purpose === 'client_pack') return MAX_CLIENT_PACK_UPLOAD_BYTES;
  return purpose === 'custom_jar' ? MAX_CUSTOM_JAR_UPLOAD_BYTES : MAX_STORAGE_UPLOAD_BYTES;
}

export function droppedTransferFiles(data: DataTransfer | null): File[] {
  if (data === null) return [];
  const items = [...data.items];
  for (const item of items) {
    const entry = item.webkitGetAsEntry?.() ?? null;
    if (entry?.isDirectory === true) {
      throw new Error('Folders cannot be dropped here.');
    }
  }
  return [...data.files];
}

const alphabet = new TextEncoder().encode('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/');
const ascii = new TextDecoder();

export function bytesToBase64(bytes: Uint8Array): string {
  const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64;
  if (typeof native === 'function') return native.call(bytes);

  // Older browsers lack toBase64. Write the ASCII output directly instead
  // of expanding every byte into a function argument and a binary string.
  const encoded = new Uint8Array(Math.ceil(bytes.length / 3) * 4);
  let out = 0;
  for (let i = 0; i < bytes.length; i += 3) {
    const word = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    encoded[out++] = alphabet[word >>> 18]!;
    encoded[out++] = alphabet[(word >>> 12) & 63]!;
    encoded[out++] = alphabet[(word >>> 6) & 63]!;
    encoded[out++] = alphabet[word & 63]!;
  }
  const padding = (3 - bytes.length % 3) % 3;
  if (padding) encoded.fill(61, out - padding); // '='
  return ascii.decode(encoded);
}

function parseUploadStart(value: unknown): FileUploadStart {
  const root = expectRecord(value, 'file upload');
  const purpose = expectString(root, 'purpose', 'file upload');
  if (purpose !== 'storage' && purpose !== 'custom_jar' && purpose !== 'client_pack') {
    throw new ApiError('File upload returned an invalid purpose.');
  }
  return {
    uploadId: expectString(root, 'upload_id', 'file upload'),
    expectedSize: expectNumber(root, 'expected_size', 'file upload', { integer: true, minimum: 1 }),
    maxChunkBytes: expectNumber(root, 'max_chunk_bytes', 'file upload', {
      integer: true,
      minimum: 1,
    }),
    purpose,
  };
}

function parseUploadedPath(value: unknown): { path: string } {
  const root = expectRecord(value, 'uploaded file');
  return { path: expectString(root, 'path', 'uploaded file') };
}

async function beginUpload(
  purpose: FileUploadPurpose,
  name: string,
  expectedSize: number,
  csrfToken: string,
  parent?: string,
): Promise<FileUploadStart> {
  return requestJson('/api/v1/files/upload/begin', parseUploadStart, {
    method: 'POST',
    body:
      purpose !== 'storage'
        ? { target: { kind: purpose }, name, expected_size: expectedSize }
        : {
            target: { kind: 'directory', parent },
            name,
            expected_size: expectedSize,
          },
    csrfToken,
    timeoutMs: 20_000,
  });
}

async function abortUpload(
  uploadId: string,
  purpose: FileUploadPurpose,
  csrfToken: string,
): Promise<void> {
  await requestJson('/api/v1/files/upload/abort', ignoreResponse, {
    method: 'POST',
    body: { upload_id: uploadId, purpose },
    csrfToken,
    timeoutMs: 20_000,
  });
}

export function temporaryUploadFailure(error: unknown): boolean {
  return error instanceof ApiError && (
    error.status === 408 || error.status === 502 || error.status === 503 || error.status === 504 ||
    (error.status === null && (error.message.startsWith('Could not reach ') || error.message.endsWith(' timed out.')))
  );
}

export async function uploadHostFile(input: {
  file: File;
  purpose: FileUploadPurpose;
  csrfToken: string;
  parent?: string;
  onProgress?: (percent: number) => void;
  /** Ordinary uploads can wait at an acknowledged offset or retry that exact chunk. */
  checkpoint?: (offset: number, failedAttempts: number) => Promise<void>;
  onFinish?: () => void;
  signal?: AbortSignal;
}): Promise<{ path: string }> {
  const name = uploadBaseName(input.file.name);
  if (!isSafeUploadName(name)) {
    throw new Error('That file name is not allowed.');
  }
  if (input.purpose === 'custom_jar' && !/\.jar$/iu.test(name)) {
    throw new Error('Drop a .jar file.');
  }
  if (input.purpose === 'client_pack' && (!/\.zip$/iu.test(name) || input.file.size < 22 || input.file.size > MAX_CLIENT_PACK_UPLOAD_BYTES)) {
    throw new Error('Choose a nonempty .zip file up to 2 GiB.');
  }
  const maximum = maxUploadBytes(input.purpose);
  if (input.file.size === 0 || input.file.size > maximum) {
    throw new Error(
      input.purpose === 'custom_jar'
        ? 'Custom server JARs must be between 16 KiB and 768 MiB.'
        : 'Uploaded files must be between 1 byte and 256 MiB.',
    );
  }
  if (input.purpose === 'custom_jar' && input.file.size < 16 * 1024) {
    throw new Error('Custom server JARs must be between 16 KiB and 768 MiB.');
  }
  if (input.purpose === 'storage' && (input.parent === undefined || input.parent.length === 0)) {
    throw new Error('Choose a folder before uploading.');
  }

  input.signal?.throwIfAborted();
  const started = await beginUpload(
    input.purpose,
    name,
    input.file.size,
    input.csrfToken,
    input.parent,
  );
  const chunkSize = Math.min(
    Math.max(1, started.maxChunkBytes),
    DEFAULT_UPLOAD_CHUNK_BYTES,
  );
  try {
    if (started.expectedSize !== input.file.size || started.purpose !== input.purpose) {
      throw new Error('The host returned a different upload size or destination.');
    }
    let offset = 0;
    while (offset < input.file.size) {
      input.signal?.throwIfAborted();
      const end = Math.min(offset + chunkSize, input.file.size);
      const bytes = new Uint8Array(await input.file.slice(offset, end).arrayBuffer());
      input.signal?.throwIfAborted();
      const body = { upload_id: started.uploadId, purpose: input.purpose, offset, data_base64: bytesToBase64(bytes) };
      for (let failed = 0; ; failed++) {
        await input.checkpoint?.(offset, failed);
        input.signal?.throwIfAborted();
        try {
          const ack = await requestJson('/api/v1/files/upload/chunk', value => expectRecord(value, 'upload progress'), {
            method: 'POST',
            body,
            csrfToken: input.csrfToken,
            timeoutMs: 45_000,
            signal: input.signal,
          });
          if (ack.upload_id !== started.uploadId || ack.expected_size !== input.file.size || ack.bytes_written !== end) {
            throw new Error('The host could not confirm the uploaded bytes. Please retry the upload.');
          }
          break;
        } catch (error) {
          if (!input.checkpoint || input.purpose !== 'storage' || !temporaryUploadFailure(error)) throw error;
        }
      }
      offset = end;
      input.onProgress?.(Math.round((offset / input.file.size) * 100));
    }
    await input.checkpoint?.(offset, 0);
    input.signal?.throwIfAborted();
    input.onFinish?.();
    return await requestJson('/api/v1/files/upload/finish', parseUploadedPath, {
      method: 'POST',
      body: { upload_id: started.uploadId, purpose: input.purpose },
      csrfToken: input.csrfToken,
      timeoutMs: 30_000,
      signal: input.signal,
    });
  } catch (error) {
    try {
      await abortUpload(started.uploadId, input.purpose, input.csrfToken);
    } catch {
      // The original upload error is the one to show.
    }
    throw error;
  }
}

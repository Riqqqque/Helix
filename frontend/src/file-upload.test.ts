import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  bytesToBase64,
  droppedTransferFiles,
  isSafeUploadName,
  MAX_CUSTOM_JAR_UPLOAD_BYTES,
  MAX_STORAGE_UPLOAD_BYTES,
  maxUploadBytes,
  uploadBaseName,
  uploadHostFile,
} from './file-upload';

afterEach(() => vi.unstubAllGlobals());

describe('file uploads', () => {
  it('keeps only the basename and rejects unsafe names', () => {
    expect(uploadBaseName('C:\\\\mods\\\\worldedit.jar')).toBe('worldedit.jar');
    expect(uploadBaseName('/plugins/foo.jar')).toBe('foo.jar');
    expect(isSafeUploadName('server.jar')).toBe(true);
    expect(isSafeUploadName('.hidden.jar')).toBe(false);
    expect(isSafeUploadName('../escape.jar')).toBe(false);
    expect(isSafeUploadName('')).toBe(false);
  });

  it('rejects dropped folders before any upload starts', () => {
    const data = {
      items: [{ webkitGetAsEntry: () => ({ isDirectory: true }) }],
      files: [],
    } as unknown as DataTransfer;
    expect(() => droppedTransferFiles(data)).toThrow(/folders/i);
    expect(droppedTransferFiles(null)).toEqual([]);
  });

  it('encodes chunks and keeps purpose-specific size caps', () => {
    expect(bytesToBase64(new Uint8Array([80, 75, 3, 4]))).toBe('UEsDBA==');
    expect(maxUploadBytes('storage')).toBe(MAX_STORAGE_UPLOAD_BYTES);
    expect(maxUploadBytes('custom_jar')).toBe(MAX_CUSTOM_JAR_UPLOAD_BYTES);
  });

  it('streams a custom JAR through begin, chunk, and finish', async () => {
    const bytes = new Uint8Array(16 * 1024);
    bytes.set([0x50, 0x4b, 0x03, 0x04]);
    const file = new File([bytes], 'paper.jar', { type: 'application/java-archive' });
    const fetchMock = vi.fn().mockImplementation(async (path: string) => {
      if (String(path).endsWith('/begin')) {
        return new Response(JSON.stringify({
          upload_id: 'upload-1',
          expected_size: file.size,
          max_chunk_bytes: 2 * 1024 * 1024,
          purpose: 'custom_jar',
        }), { status: 200 });
      }
      if (String(path).endsWith('/chunk')) {
        return new Response(JSON.stringify({
          upload_id: 'upload-1',
          bytes_written: file.size,
          expected_size: file.size,
        }), { status: 200 });
      }
      if (String(path).endsWith('/finish')) {
        return new Response(JSON.stringify({ path: '/var/lib/helix/imports/paper.jar' }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(uploadHostFile({
      file,
      purpose: 'custom_jar',
      csrfToken: 'csrf',
    })).resolves.toEqual({ path: '/var/lib/helix/imports/paper.jar' });

    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      '/api/v1/files/upload/begin',
      '/api/v1/files/upload/chunk',
      '/api/v1/files/upload/finish',
    ]);
    const [, beginRequest] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(beginRequest.body))).toEqual({
      target: { kind: 'custom_jar' },
      name: 'paper.jar',
      expected_size: file.size,
    });
  });

  it('encodes the exact visible byte range with and without browser support', () => {
    const sequence = String.fromCharCode(...Uint8Array.from({ length: 256 }, (_, i) => (i + 1) % 256));
    for (const length of [0, 1, 2, 3, 4, 255, 256, 32767, 32768, 32769, 2097152]) {
      const input = Uint8Array.from({ length: length + 2 }, (_, i) => i % 256).subarray(1, 1 + length);
      const expected = btoa(sequence.repeat(Math.ceil(length / 256)).slice(0, length));
      Object.defineProperty(input, 'toBase64', { value: undefined, configurable: true });
      expect(bytesToBase64(input)).toBe(expected);
      const native = vi.fn(function (this: Uint8Array) { expect(this).toBe(input); return expected; });
      Object.defineProperty(input, 'toBase64', { value: native });
      expect(bytesToBase64(input)).toBe(expected);
      expect(native).toHaveBeenCalledOnce();
    }
  });

  it.each([{ upload_id: 'other' }, { bytes_written: 2 }, { expected_size: 12 }, {}])(
    'never finishes an unconfirmed or cancelled upload %j', async mismatch => {
      const controller = new AbortController();
      const progress = vi.fn(() => controller.abort());
      const calls: string[] = [];
      vi.stubGlobal('fetch', async (path: string) => {
        calls.push(path.split('/').at(-1)!);
        const common = { upload_id: 'mine', expected_size: 3 };
        return Response.json(path.endsWith('/begin')
          ? { ...common, purpose: 'storage', max_chunk_bytes: 3 }
          : { ...common, bytes_written: 3, ...mismatch });
      });
      const options = {
        file: new File(['abc'], 'text.txt'), parent: 'dir', purpose: 'storage' as const,
        csrfToken: 'csrf', onProgress: progress, signal: controller.signal,
      };
      await expect(uploadHostFile(options)).rejects.toThrow();
      expect(progress).toHaveBeenCalledTimes(Object.keys(mismatch).length ? 0 : 1);
      expect(calls).toEqual(['begin', 'chunk', 'abort']);
      controller.abort();
      await expect(uploadHostFile(options)).rejects.toThrow();
      expect(calls).toHaveLength(3);
    },
  );

  it('does not start a custom JAR upload for a non-jar name', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(uploadHostFile({
      file: new File(['nope'], 'notes.txt'),
      purpose: 'custom_jar',
      csrfToken: 'csrf',
    })).rejects.toThrow(/\.jar/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

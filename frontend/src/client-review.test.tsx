import { afterEach, describe, expect, it, vi } from 'vitest';
import render from 'preact-render-to-string';
import { droppedClientPack, selectedClientFiles, smartDropCandidate } from './client-pack';
import { importJob, parseReview, ReviewReport, uploadForReview } from './client-review';
import { importBlock } from './server-files';

const file = (name: string) => new File(['example file for test only'], name);
const signal = new AbortController().signal;
const report = {
  review_id: 'review', can_apply: true,
  install: ['mods/server.jar'], replace: ['config/options.toml'], ignored: ['saves/ignored.txt'],
  disabled: ['mods/client.jar'], quarantined: ['mods/broken.jar'], warnings: ['missing metadata'],
};

afterEach(() => vi.unstubAllGlobals());

describe('Server Files smart drop', () => {
  it('intercepts imports in subfolders, protects mods and config from unexpected formats and leaves unrelated uploads alone', () => {
    for (const path of ['mods', 'config', 'config/example', 'defaultconfigs']) {
      expect(smartDropCandidate([file('unknown.bin')], path)).toBe(true);
    }
    expect(smartDropCandidate([file('a.jar')], 'other')).toBe(true);
    expect(smartDropCandidate([file('B.ZIP')], '')).toBe(true);
    expect(smartDropCandidate([file('options.toml')], '')).toBe(true);
    for (const name of ['eula.txt', 'server.properties', 'whitelist.json', 'image.png']) {
      expect(smartDropCandidate([file(name)], '')).toBe(false);
    }
    expect(smartDropCandidate([file('document.txt')], 'backups')).toBe(false);
  });

  it('routes loose JARs, preserves nested config destinations and ignores sensitive or unrelated files', async () => {
    const pack = await selectedClientFiles([
      file('a.jar'), file('b.JSON'), file('bad.exe'), file('token.toml'), file('server.properties'),
    ], 'defaultconfigs/test');
    expect(pack.files.map(item => item.path)).toEqual(['mods/a.jar', 'defaultconfigs/test/b.JSON']);
    expect(pack.ignored).toEqual(['defaultconfigs/test/bad.exe', 'defaultconfigs/test/token.toml', 'server.properties']);
    expect((await selectedClientFiles([file('config.json')], '')).files[0]?.path).toBe('config/config.json');
    expect((await selectedClientFiles([file('mod.jar')])).files[0]?.path).toBe('mods/mod.jar');
    await expect(selectedClientFiles([file('config.toml')])).rejects.toThrow(/mods/);
    await expect(selectedClientFiles([file('a.jar'), file('A.JAR')], '')).rejects.toThrow(/duplicate/);
    await expect(selectedClientFiles([file('a.zip'), file('a.jar')], '')).rejects.toThrow(/one ZIP/);
    await expect(selectedClientFiles([file('a.cfg')], 'config/../mods')).rejects.toThrow(/unsafe/);
    await expect(selectedClientFiles([file('a.exe')], 'mods')).rejects.toThrow(/supported/);
  });

  it('accepts config-only folders on existing servers and lists files skipped before upload', async () => {
    const pages = [[file('x.toml'), file('secret.json'), file('ignored.bat')].map(item => ({
      name: item.name, isFile: true, file: (ok: (file: File) => void) => ok(item),
    }))];
    const directory = {
      name: 'Config', isDirectory: true,
      createReader: () => ({ readEntries: (ok: (entries: unknown[]) => void) => ok(pages.shift() ?? []) }),
    };
    const transfer = { items: [{ webkitGetAsEntry: () => directory }] } as unknown as DataTransfer;
    expect(smartDropCandidate([], '', transfer)).toBe(true);
    const pack = await droppedClientPack(transfer, signal, 'mods');
    expect(pack.files.map(item => item.path)).toEqual(['config/x.toml']);
    expect(pack.ignored).toEqual(['Config/secret.json', 'Config/ignored.bat']);
  });

  it('refuses unsupported, unauthorized, busy, running and pending servers', () => {
    const server = { software: 'NeoForge', status: 'stopped' as const, busyWith: null, pendingChanges: 0 };
    expect(importBlock(server, true)).toBeNull();
    expect(importBlock(server, false)).toMatch(/Managing/);
    expect(importBlock({ ...server, status: 'online' }, true)).toMatch(/Stop/);
    expect(importBlock({ ...server, software: 'Paper' }, true)).toMatch(/Fabric/);
    expect(importBlock({ ...server, busyWith: 'backup' }, true)).toMatch(/Wait/);
    expect(importBlock({ ...server, pendingChanges: 1 }, true)).toMatch(/pending/);
  });
});

describe('Import preflight', () => {
  it('fails closed for incomplete reviews and shows every reported action, including blocked imports', () => {
    const release = { project: '12345', file: '67890' };
    expect(parseReview({ ...report, release }).release).toEqual(release);
    expect(() => parseReview({ ...report, release: { project: '../', file: '1' } })).toThrow();
    expect(() => parseReview({ ...report, review_id: '' })).toThrow();
    expect(() => parseReview({ ...report, warnings: [true] })).toThrow();
    expect(() => parseReview({ ...report, can_apply: 'false' })).toThrow();
    const html = render(<ReviewReport report={parseReview({ ...report, can_apply: false })} />);
    expect(html).toContain('Import blocked');
    for (const item of Object.values(report).filter(Array.isArray).flat()) expect(html).toContain(item);
  });

  it('separates review and apply, reuses the opaque upload and sends instance ID or exact pins exclusively', async () => {
    const requests: { path: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal('fetch', async (path: string, request: RequestInit) => {
      const body = JSON.parse(String(request.body));
      requests.push({ path, body });
      return new Response(JSON.stringify(path.endsWith('/begin')
        ? { upload_id: 'test', purpose: 'client_pack', expected_size: body.expected_size, max_chunk_bytes: 2048 }
        : path.endsWith('/chunk')
          ? { upload_id: 'test', expected_size: requests.at(-2)?.body.expected_size, bytes_written: atob(body.data_base64).length }
          : path.endsWith('/finish') ? { path: 'staged' } : { job_id: 'queued' }));
    });
    const pack = await selectedClientFiles([file('a.jar')]);
    await expect(uploadForReview(pack, undefined, 'csrf', signal, vi.fn())).rejects.toThrow();
    await expect(uploadForReview(pack, 'target', 'csrf', AbortSignal.abort(), vi.fn())).rejects.toThrow();
    await expect(uploadForReview({ ...pack, release: { project: '1', file: '2' } }, 'target', 'csrf', signal, vi.fn())).rejects.toThrow();
    expect(requests).toHaveLength(0);
    const { path } = await uploadForReview(pack, 'target', 'csrf', signal, vi.fn());
    expect(requests.at(-1)).toEqual({
      path: '/api/v1/servers/minecraft/modpacks/review', body: { instance_id: 'target', source_path: 'staged' },
    });
    expect(requests.some(item => item.path.endsWith('/apply'))).toBe(false);
    await importJob('apply', { instance_id: 'target', source_path: path, review_id: report.review_id }, 'csrf');
    expect(requests.at(-1)).toEqual({
      path: '/api/v1/servers/minecraft/modpacks/apply', body: { instance_id: 'target', source_path: 'staged', review_id: 'review' },
    });
    expect(requests.filter(item => item.path.endsWith('/begin'))).toHaveLength(1);
    await uploadForReview({ ...pack, loader: 'fabric', minecraft: '1.21.1', version: '0.16.14' }, undefined, 'csrf', signal, vi.fn());
    expect(requests.at(-1)?.body).toEqual({
      source_path: 'staged', minecraft_version: '1.21.1', loader: 'fabric', loader_version: '0.16.14',
    });
  });
});

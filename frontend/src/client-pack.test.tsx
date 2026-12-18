import { afterEach, describe, expect, it, vi } from 'vitest';
import render from 'preact-render-to-string';
import { clientArchive, droppedClientPack, hasClientPins, readClientPack } from './client-pack';
import { uploadHostFile } from './file-upload';
import { parseMinecraftModpackCreateResult } from './modpack-api';
import { ModpackReport } from './modpack-report';
import { ServerReadySummary } from './server-ready';
import { levelSeedError } from './servers';

function entry(path: string, body = '123456789'): File {
  const file = new File([body], path.split('/').pop()!);
  return Object.defineProperty(file, 'webkitRelativePath', { value: path });
}

afterEach(() => vi.unstubAllGlobals());

describe('Smart import', () => {
  it('reads the exact CurseForge release locally and packages only eligible files', async () => {
    const pack = await readClientPack([
      entry('instance/minecraftinstance.json', JSON.stringify({
        installedModpack: { addonID: 123, fileID: 456 },
        gameVersion: '1.21.1',
        baseModLoader: { name: 'neoforge-21.1.265' },
      })),
      entry('instance/mods/example.jar'),
      entry('instance/mods/nested/example.jar'),
      entry('instance/config/example.toml'),
      entry('instance/defaultconfigs/settings.json'),
      entry('instance/config/passwords.json'),
      entry('instance/config/.hidden/settings.json'),
      entry('instance/config/server.properties'),
      entry('instance/saves/test/world.dat'),
      entry('instance/accounts.json'),
    ], true);
    expect(pack).toMatchObject({
      release: { project: '123', file: '456' }, loader: 'neoforge', version: '21.1.265', minecraft: '1.21.1',
    });
    expect(hasClientPins(pack)).toBe(true);
    expect(pack.files.map(item => item.path)).toEqual(['mods/example.jar', 'config/example.toml', 'defaultconfigs/settings.json']);
    const progress = vi.fn();
    await expect(clientArchive(pack, progress, new AbortController().signal)).rejects.toThrow(/catalog release/);
    const zip = await clientArchive({ ...pack, localOverride: true }, progress, new AbortController().signal);
    expect(progress).toHaveBeenLastCalledWith(100);
    expect(zip.size).toBe(pack.bytes);
    const data = new DataView(await zip.arrayBuffer());
    expect(data.getUint32(0, true)).toBe(0x04034b50);
    expect(data.getUint32(14, true)).toBe(0xcbf43926);
    const end = zip.size - 22;
    expect(data.getUint32(end, true)).toBe(0x06054b50);
    expect(data.getUint16(end + 10, true)).toBe(3);
    let central = data.getUint32(end + 16, true);
    for (const item of pack.files) {
      expect(data.getUint32(central, true)).toBe(0x02014b50);
      const local = data.getUint32(central + 42, true);
      const length = data.getUint16(central + 28, true);
      expect(new TextDecoder().decode(new Uint8Array(data.buffer, local + 30, length))).toBe(item.path);
      central += 46 + length;
    }
    expect(central).toBe(end);
    expect(await zip.text()).not.toContain('addonID');
  });

  it('reads separately dropped folders through all browser directory batches', async () => {
    const directory = (name: string, children: string[]) => {
      const pages = children.map(child => [{ name: child, isFile: true, file: (ok: (file: File) => void) => ok(entry(child)) }]);
      return { webkitGetAsEntry: () => ({ name, isDirectory: true, createReader: () => ({
        readEntries: (ok: (entries: unknown[]) => void) => ok(pages.shift() ?? []),
      }) }) };
    };
    const data = { items: [directory('mods', ['a.jar', 'b.jar']), directory('config', ['settings.json', 'token.json'])] };
    const pack = await droppedClientPack(data as unknown as DataTransfer, new AbortController().signal);
    expect(pack.files.map(item => item.path)).toEqual(['mods/a.jar', 'mods/b.jar', 'config/settings.json']);
    const pages = [[directory('mods', ['x.jar']).webkitGetAsEntry()]];
    const root = { name: '.minecraft', isDirectory: true, createReader: () => ({
      readEntries: (ok: (entries: unknown[]) => void) => ok(pages.shift() ?? []),
    }) };
    const single = { items: [{ webkitGetAsEntry: () => root }] } as unknown as DataTransfer;
    expect((await droppedClientPack(single, new AbortController().signal)).files[0]?.path).toBe('mods/x.jar');
  });

  it('rejects unsafe and ambiguous client sources, and honors cancellation', async () => {
    await expect(readClientPack([entry('instance/saves/foo')], true)).rejects.toThrow(/mods/);
    await expect(readClientPack([entry('mods/x.jar'), entry('mods/X.jar')], true)).rejects.toThrow(/duplicate/);
    await expect(readClientPack([entry('mods/x.jar')], false)).rejects.toThrow(/ZIP/);
    const pack = await readClientPack([entry('mods/a.jar')], true);
    expect(hasClientPins(pack)).toBe(false);
    expect(hasClientPins({ ...pack, loader: 'fabric', version: '1..2', minecraft: '1.21.1' })).toBe(false);
    expect(hasClientPins({ ...pack, loader: 'fabric', version: 'latest', minecraft: '1.21.1' })).toBe(false);
    await expect(clientArchive(pack, vi.fn(), AbortSignal.abort())).rejects.toThrow();
  });

  it('streams a prebuilt ZIP only to the dedicated client pack target', async () => {
    const file = entry('pack.zip', 'x'.repeat(22));
    const pack = await readClientPack([file], false);
    expect(await clientArchive(pack, vi.fn(), new AbortController().signal)).toBe(file);
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (path: string, request: RequestInit) => {
      bodies.push(JSON.parse(String(request.body)));
      return new Response(JSON.stringify(path.endsWith('/begin')
        ? { upload_id: 'test', purpose: 'client_pack', expected_size: file.size, max_chunk_bytes: 11 }
        : path.endsWith('/chunk')
          ? { upload_id: 'test', expected_size: file.size, bytes_written: (bodies.length - 1) * 11 }
          : { path: 'client-pack-token' }));
    });
    await expect(uploadHostFile({ file, purpose: 'client_pack', csrfToken: 'csrf' })).resolves.toEqual({ path: 'client-pack-token' });
    expect(bodies[0]).toMatchObject({ target: { kind: 'client_pack' }, name: 'pack.zip' });
    expect(bodies[2]).toMatchObject({ purpose: 'client_pack', offset: 11 });
    expect(bodies[3]).toEqual({ purpose: 'client_pack', upload_id: 'test' });
  });

  it('distinguishes local files from verified catalog installs and reports exclusions and warnings', () => {
    const modpack = {
      provider: 'local', minecraft_version: '1.21.1', loader: 'fabric', loader_version: '0.16.14',
      installed_server_files: 6, excluded_client_only_files: 1, client_only_paths: ['mods/hud.jar'],
      compatibility_warnings: ['Unknown metadata'], scanned_mods: 5,
    };
    expect(parseMinecraftModpackCreateResult({ modpack })).toMatchObject({
      provider: 'local', catalogIntegrityVerified: false, excludedClientOnlyFiles: 1,
    });
    const html = render(<ModpackReport value={modpack} />);
    expect(html).toContain('disabled-mods/hud.jar');
    expect(html).toContain('Unknown metadata');
    expect(render(<ModpackReport value={{ excluded_client_only_files: ['mods/hud.jar'] }} />)).toContain('mods/hud.jar');
  });
});

describe('Minecraft test worlds', () => {
  it('accepts text and signed 64-bit seeds without rounding or properties injection', () => {
    for (const value of ['', '0', 'Test world', '-9223372036854775808', '9223372036854775807']) {
      expect(levelSeedError(value)).toBeNull();
    }
    for (const value of [' ', ' seed', 'end ', 'x\\', 'a\nop=true', 'é', 'a'.repeat(65), '9223372036854775808', '-9223372036854775809']) {
      expect(levelSeedError(value)).not.toBeNull();
    }
  });

  it('shows loopback instead of a LAN join address and router instructions', () => {
    const html = render(<ServerReadySummary name="Example" port={25565} host="192.0.2.1" runtime="Java" elapsed="10s"
      pack={null} hostRequested={false} firewallState={null} hostError={null} loopback />);
    expect(html).toContain('127.0.0.1:25565');
    expect(html).not.toContain('192.0.2.1');
    expect(html).not.toContain('port-forward');
  });
});

import render from 'preact-render-to-string';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyzeCrash, REPORT_LIMIT } from './crash-analysis';
import { CrashFindings } from './crash-doctor';
import { newestCrashReport, readCrashInput, reportInput, retainedOutput } from './crash-sources';
import type { DirectoryListing, FileEntry, NativeServerDetail } from './control-api';
import type { ConsoleHistoryEntry } from './server-history-api';
import { ConsolePanel } from './servers';

const entry = (text: string, kind: ConsoleHistoryEntry['kind'] = 'output'): ConsoleHistoryEntry => ({
  text, kind, timestamp: null, bootStartedAt: null, timestampUnixMs: null,
});
const server = { id: 'helix:test', dataPath: '/srv/world', containerState: {} };
const directory = server.dataPath + '/crash-reports';
const report = (day: number): FileEntry => {
  const name = 'crash-2026-08-' + day + '_18.02.09-server.txt';
  return { name, path: directory + '/' + name, kind: 'file', modifiedUnixMs: 25 - day, sizeBytes: 55,
    permissions: '644', ownerUid: 10, ownerGid: 10, writable: true, restricted: false, symlinkTarget: null };
};
function listing(...entries: FileEntry[]): DirectoryListing {
  return { path: directory, entries, hasMore: false, omittedEntries: 0, writable: false,
    parent: server.dataPath, totalEntries: entries.length, pageLimit: 200, nextCursor: null };
}

afterEach(() => vi.unstubAllGlobals());

describe('Crash Doctor evidence', () => {
  it('links a client class to the immediately preceding NeoForge failure only', () => {
    const line = 'java.lang.RuntimeException: Attempted to load class net/minecraft/client/multiplayer/ClientLevel for invalid dist DEDICATED_SERVER';
    const header = ' - Visual (visual) has failed to load correctly';
    expect(analyzeCrash(header + '\r\n' + line).findings[0]).toMatchObject({ mods: ['visual'], line: 2, code: 'client' });
    expect(analyzeCrash(header + '\nother message\n' + line).findings[0]?.mods).toEqual([]);
    expect(analyzeCrash(header).findings).toEqual([]);
  });

  it('prefers named Fabric dependency details over generic errors and groups repeats', () => {
    const line = "Mod 'Maps' (maps) 0.8 requires version 1.21.1 of 'Minecraft' (minecraft), but only the wrong version is present: 1.20.1!";
    const result = analyzeCrash('Incompatible mods found!\n' + line + '\n' + line);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ code: 'dependency', mods: ['maps', 'minecraft'], occurrences: 2,
      line: 2, versions: 'Requires version 1.21.1 · Installed 1.20.1' });
  });

  it('shows Forge ranges and Fabric conflicts in the right direction', () => {
    const forge = "Mod ID: 'library', Requested by: 'example', Expected range: '[1.0,2.0)', Actual version: '[MISSING]'";
    expect(analyzeCrash(forge).findings[0]).toMatchObject({ mods: ['example', 'library'], versions: 'Requires [1.0,2.0) · Missing' });
    const conflict = "Mod 'First' (first) 2.2 is incompatible with any version of 'Second' (second)";
    const html = render(<CrashFindings label="Report" scan={analyzeCrash(conflict)} />);
    expect(html).toContain('<code>first</code> conflicts with <code>second</code>');
  });

  it.each([
    ['Internal Exception: java.lang.OutOfMemoryError: Java heap space', 'heap'],
    ['java.lang.OutOfMemoryError: unable to create native thread', 'native'],
    ['Data: No space left on device', 'disk'],
    ['java.lang.UnsupportedClassVersionError: SomeClass', 'java'],
    ['java.util.zip.ZipException: zip END header not found', 'archive'],
    ['Failed to load datapacks, can’t proceed with server load', 'datapack'],
    ['Failed to bind to port!', 'port'],
    ['Duplicate mod ID: maps', 'duplicate'],
    ['Cannot load class net.minecraft.client.Main in environment type SERVER', 'client'],
    ['Mod example requires neoforge 21.1.0 or above', 'dependency'],
    ['A single server tick took 60.00 seconds', 'watchdog'],
    ['[Server thread/WARN] Can’t keep up! Is the server overloaded?', 'lag'],
    ['Critical injection failure from mod abc', 'mixin'],
    ['java.nio.file.AccessDeniedException', 'permissions'],
    ['java.net.UnknownHostException', 'network'],
    ['session.lock: already locked', 'lock'],
    ['You need to agree to the EULA in order to run the server', 'eula'],
  ])('recognizes %s', (line, code) => expect(analyzeCrash(line).findings[0]?.code).toBe(code));

  it('keeps container memory pressure separate and ranks failure ahead of performance', () => {
    const scan = analyzeCrash("Can't keep up! Is the server overloaded?\nOutOfMemoryError: Java heap space", true);
    expect(scan.findings.map(issue => issue.code)).toEqual(['host-memory', 'heap', 'lag']);
    expect(scan.findings[0]?.line).toBeNull();
    expect(reportInput('crash', 'Local file').oomKilled).toBe(false);
  });

  it('does not echo raw logs, chat, command output, file paths or credentials', () => {
    const privateText = 'privateFixture';
    const scan = analyzeCrash([
      '[INFO] <player> No space left on device',
      '... token=' + privateText + ' FAILED TO BIND TO PORT',
      '[helix 123] > say OutOfMemoryError',
      '\x1b[31mAccessDeniedException: /home/' + privateText + '/credentials\x1b[0m',
    ].join('\n'));
    expect(scan.findings.map(item => item.code)).toEqual(['permissions']);
    expect(JSON.stringify(scan)).not.toContain(privateText);
    expect(render(<CrashFindings scan={scan} label="Local file" />)).not.toContain(privateText);
  });

  it('keeps unknown output inconclusive and enforces input and result bounds', () => {
    expect(analyzeCrash('Server startup complete').findings).toEqual([]);
    expect(analyzeCrash('x'.repeat(2049)).limited).toBe(true);
    expect(analyzeCrash('\n'.repeat(10001)).lines).toBe(10000);
    expect(() => analyzeCrash('é'.repeat(REPORT_LIMIT / 2 + 1))).toThrow(/1 MiB/);
    expect(() => analyzeCrash('PK\0')).toThrow(/plain text/);
    const scan = analyzeCrash(Array.from({ length: 50 }, (_, i) => 'Mod fruit' + i + ' requires library 2.0').join('\n'));
    expect(scan.findings).toHaveLength(16);
    expect(scan.limited).toBe(true);
  });
});

describe('Crash Doctor inputs', () => {
  it('only offers the tool on Minecraft, including stopped servers and read-only consoles', () => {
    const screen = (kind: NativeServerDetail['kind']) => render(<ConsolePanel canManageServers={false}
      csrfToken="unused" onSessionExpired={() => {}} drafts={{ settings: new Map(), commands: new Map() }}
      detail={{ ...server, kind, status: 'stopped', consoleHistory: {
        persistent: true, retentionBytes: 512, retentionFiles: 1, scope: 'per_server',
      } } as NativeServerDetail} />);
    expect(screen('minecraft')).toContain('Crash Doctor');
    expect(screen('valheim')).not.toContain('Crash Doctor');
  });

  it('avoids prior starts and command channel data, retaining the newest bounded output', () => {
    const entries = [entry('old error'), entry('boot marker', 'boot'), entry('player list', 'command'),
      entry('password', 'command_response'), entry('current output')];
    expect(retainedOutput(entries, true, false)).toMatchObject({ text: 'current output', limited: false });
    expect(retainedOutput([entry('a'.repeat(REPORT_LIMIT)), entry('tail')], false, false))
      .toMatchObject({ text: 'tail', limited: true });
    expect(retainedOutput([entry('tail')], true, false).limited).toBe(true);
  });

  it('restricts file reads to complete, same-directory, regular server reports', () => {
    const selected = report(22);
    expect(newestCrashReport(listing(selected, report(20)), directory)).toEqual(selected);
    expect(() => newestCrashReport(listing({ ...selected, path: '/other/report.txt' }), directory)).toThrow();
    expect(() => newestCrashReport(listing({ ...selected, kind: 'symlink' }), directory)).toThrow();
    expect(() => newestCrashReport(listing({ ...selected, restricted: true }), directory)).toThrow();
    expect(() => newestCrashReport(listing({ ...selected, sizeBytes: REPORT_LIMIT + 1 }), directory)).toThrow();
    expect(() => newestCrashReport({ ...listing(selected), hasMore: true }, directory)).toThrow();
    expect(() => newestCrashReport({ ...listing(selected), omittedEntries: 1 }, directory)).toThrow();
  });

  it('reads only the expected report with CSRF and refuses replacements or cancelled scans', async () => {
    const selected = report(20);
    const file = { path: selected.path, size_bytes: selected.sizeBytes, modified_unix_ms: selected.modifiedUnixMs };
    const list = () => Response.json({
      path: directory, parent: server.dataPath, writable: false, omitted_entries: 0, total_entries: 1,
      next_cursor: null, has_more: false, page_limit: 200,
      entries: [{ ...file, name: selected.name, kind: 'file', permissions: '644',
        owner_uid: 10, owner_gid: 10, writable: false, restricted: false, symlink_target: null }],
    });
    const content = 'x'.repeat(selected.sizeBytes);
    const fetch = vi.fn().mockResolvedValueOnce(list()).mockResolvedValueOnce(Response.json({ ...file, content }))
      .mockResolvedValueOnce(list()).mockResolvedValueOnce(Response.json({ ...file, content, modified_unix_ms: 42 }));
    vi.stubGlobal('fetch', fetch);
    const controller = new AbortController();
    const scan = () => readCrashInput('report', server, 'test-csrf', controller.signal);
    await expect(scan()).resolves.toMatchObject({ label: selected.name, text: content });
    expect(fetch).toHaveBeenNthCalledWith(1, '/api/v1/files?path=%2Fsrv%2Fworld%2Fcrash-reports&limit=200',
      expect.objectContaining({ method: 'GET' }));
    expect(fetch).toHaveBeenNthCalledWith(2, '/api/v1/files/read', expect.objectContaining({
      body: JSON.stringify({ path: selected.path }), method: 'POST',
      headers: expect.objectContaining({ 'X-Helix-CSRF': 'test-csrf' }),
    }));
    await expect(scan()).rejects.toThrow(/changed/);
    controller.abort();
    await expect(scan()).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('binds the history request to the current server and never requests file access automatically', async () => {
    const page = {
      schema_version: 1, instance_id: server.id,
      entries: [{ kind: 'output', text: 'current', timestamp: null, timestamp_unix_ms: null, boot_started_at: null }],
      next_cursor: null, has_more: false, order: 'chronological_within_page', pagination_direction: 'newest_to_older',
      page_text_byte_limit: 4096, retention: { maximum_bytes: 512, files: 1, scope: 'per_server' }, collected_at_unix_ms: 100,
    };
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(page))
      .mockResolvedValueOnce(Response.json({ ...page, instance_id: 'other' }));
    vi.stubGlobal('fetch', fetch);
    const scan = () => readCrashInput('console', server, 'test-csrf', new AbortController().signal);
    await expect(scan()).resolves.toMatchObject({ text: 'current', oomKilled: false });
    await expect(scan()).rejects.toThrow(/different server/);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledWith('/api/v1/servers/helix%3Atest/logs/history?lines=500',
      expect.objectContaining({ method: 'GET' }));
  });

  it('never uploads a local report and rejects binary, unsupported and oversized files', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const read = (file: File) => readCrashInput(file, server, 'csrf', new AbortController().signal);
    await expect(read(new File(['OutOfMemoryError'], 'local.txt'))).resolves.toMatchObject({ text: 'OutOfMemoryError' });
    await expect(read(new File(['x'], 'server.jar'))).rejects.toThrow(/\.txt/);
    await expect(read(new File(['a'.repeat(REPORT_LIMIT + 1)], 'example.log'))).rejects.toThrow(/1 MiB/);
    await expect(read(new File(['\0'], 'binary.log'))).rejects.toThrow(/plain text/);
    await expect(read(new File([new Uint8Array([255])], 'binary.log'))).rejects.toThrow(/UTF-8/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import render from 'preact-render-to-string';
import { ChunkMap, RegionGrid } from './world-explorer';
import { parseRegionHeader, worldFiles } from './world-files';

afterEach(() => vi.unstubAllGlobals());
const reader = () => worldFiles('helix:test', 'csrf', new AbortController().signal);
const file = (name: string, size: number) => ({ name, size, kind: 'file', restricted: false });
const dir = (name: string) => ({ ...file(name, 0), kind: 'directory' });
const player = '12345678-1234-1234-1234-123456789abc.dat';

function mockTree(entries: Record<string, ReturnType<typeof file>[]>, more = false) {
  const fetchMock = vi.fn(async (_url: string, request: RequestInit) => {
    const body = JSON.parse(String(request.body)) as { action: string; path: string; cursor: string | null };
    expect(body.action).toBe('list');
    const path = body.path;
    if (!entries[path]) throw new Error('Unexpected directory');
    return Response.json({ path, next_cursor: more ? 'next' + (body.cursor ?? '') : null, omitted_entries: 0,
      entries: entries[path].map(item => ({ ...item, path: path + '/' + item.name })) });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('World explorer', () => {
  it('lists legacy and namespaced worlds without following restricted folders or opening player data', async () => {
    const tree = mockTree({
      world: [dir('region'), dir('DIM-1'), dir('players'), dir('dimensions'), { ...dir('DIM1'), restricted: true }],
      'world/players': [dir('data')],
      'world/players/data': [file(player, 550), file(player + '_old', 500), file('unrelated.dat', 99)],
      'world/region': [file('r.-2.3.mca', 100), file('r.0.0.mca', 125), file('r.1.1.mca.tmp', 10)],
      'world/DIM-1': [dir('region')],
      'world/DIM-1/region': [],
      'world/dimensions': [dir('minecraft')],
      'world/dimensions/minecraft': [dir('the_end')],
      'world/dimensions/minecraft/the_end': [dir('region')],
      'world/dimensions/minecraft/the_end/region': [file('r.0.2.mca', 1000)],
    });
    const data = await reader().inventory('world');
    expect(data.partial).toBe(false);
    expect(data.dimensions.map(d => d.size)).toEqual([225, 0, 1000]);
    expect(data.dimensions[0]?.regions.map(r => r.x)).toEqual([0, -2]);
    expect(data.players.map(p => p.size)).toEqual([550]);
    expect(tree).toHaveBeenCalledTimes(10);
  });

  it('bounds pagination and cancels before requesting another page', async () => {
    const requests = mockTree({ world: [] }, true);
    expect((await reader().inventory('world')).partial).toBe(true);
    expect(requests).toHaveBeenCalledTimes(2);
    await expect(worldFiles('server', 'csrf', AbortSignal.abort()).inventory('world')).rejects.toThrow();
    expect(requests).toHaveBeenCalledTimes(2);
  });

  it('validates both revision and size and reads only the selected header', async () => {
    const path = 'world/region/r.-1.-1.mca';
    const stat = { path, size: 16384, revision: '1234', kind: 'file' };
    const header = new Uint8Array(8192);
    const view = new DataView(header.buffer);
    view.setUint32(4092, 0x00000202);
    view.setUint32(8188, 1700000000);
    const download = { ...stat, offset: 0, next_offset: 8192, data_base64: btoa(String.fromCharCode(...header)) };
    const requests = vi.fn().mockResolvedValueOnce(Response.json(stat)).mockResolvedValueOnce(Response.json(download))
      .mockResolvedValueOnce(Response.json(stat)).mockResolvedValueOnce(Response.json({ ...download, revision: 'changed' }));
    vi.stubGlobal('fetch', requests);
    const chunks = await reader().chunks(path);
    expect(requests.mock.calls[1]?.[0]).toBe('/api/v1/servers/helix%3Atest/files');
    const request = requests.mock.calls[1]?.[1] as RequestInit;
    expect(JSON.parse(String(request.body))).toEqual({ action: 'download', path, offset: 0, length: 8192, expected_revision: '1234' });
    expect(chunks[1023]).toEqual({ sectors: 2, saved: 1700000000 });
    expect(chunks[0]).toBeNull();
    const map = render(<ChunkMap chunks={chunks} region={{ name: 'r.-1.-1.mca', path, size: stat.size, directory: false, x: -1, z: -1 }} />);
    expect(map).toContain('Chunk -1, -1');
    expect(map).toContain('M31 31');
    await expect(reader().chunks(path)).rejects.toThrow(/changed region/);
  });

  it('renders the selected region and its neighbors without allocating a grid for distant regions', () => {
    const region = { path: 'r.-1.0.mca', name: 'r.-1.0.mca', size: 1000, directory: false, x: -1, z: 0 };
    const dimension = { path: 'world', regions: [region, { ...region, path: 'r.0.0.mca', x: 0 }, { ...region, x: 50000 }], size: 3000 };
    const html = render(<RegionGrid dimension={dimension} region={region} select={vi.fn()} />);
    expect(html).toContain('Region -1, 0');
    expect(html).toContain('Region 0, 0');
    expect(html).not.toContain('50000');
    expect(html.match(/<button/g)).toHaveLength(2);
  });

  it('rejects truncated headers, zero-length chunks and sectors outside the file', () => {
    expect(() => parseRegionHeader(new Uint8Array(10), 8192)).toThrow(/Incomplete/);
    for (const location of [0x101, 0x200, 0x302, 0xffffffff]) {
      const header = new Uint8Array(8192);
      new DataView(header.buffer).setUint32(0, location);
      expect(() => parseRegionHeader(header, 12288)).toThrow(/outside/);
    }
  });
});

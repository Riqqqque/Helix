import { ApiError, expectArray, expectBoolean, expectNumber, expectRecord, expectString, requestJson } from './api';

const PAGE = 200;
const HEADER = 8192;
const regionName = /^r\.(-?\d{1,6})\.(-?\d{1,6})\.mca$/u;
const playerName = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.dat$/iu;
const context = 'World explorer';

interface Entry { name: string; path: string; size: number; directory: boolean }
export interface Region extends Entry { x: number; z: number }
export interface Dimension { path: string; regions: Region[]; size: number }
export interface Inventory { dimensions: Dimension[]; players: Entry[]; partial: boolean }
export interface Chunk { sectors: number; saved: number }

export function parseRegionHeader(bytes: Uint8Array, size: number): (Chunk | null)[] {
  if (bytes.byteLength !== HEADER || !Number.isSafeInteger(size) || size < HEADER) {
    throw new ApiError('Incomplete region header. Refresh after the next save.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, HEADER);
  return Array.from({ length: 1024 }, (_, index) => {
    const location = view.getUint32(index * 4);
    if (!location) return null;
    const offset = location >>> 8;
    const sectors = location & 255;
    if (offset < 2 || sectors === 0 || (offset + sectors) * 4096 > size) {
      throw new ApiError('A chunk points outside its region. Refresh before checking the world files.');
    }
    return { sectors, saved: view.getUint32(4096 + index * 4) };
  });
}

export function worldFiles(id: string, csrfToken: string, signal: AbortSignal) {
  const endpoint = '/api/v1/servers/' + encodeURIComponent(id) + '/files';
  function read<T>(body: Record<string, unknown>, parse: (value: unknown) => T) {
    signal.throwIfAborted();
    return requestJson(endpoint, parse, { method: 'POST', csrfToken, body, signal });
  }
  let pages = 32;
  let partial = false;

  // The broker enumerates the directory for each cursor. Bound work per directory
  // and across the whole scan, even if a mod has added thousands of dimensions.
  async function list(path: string, limit = 2) {
    const entries: Entry[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < limit && pages > 0; i++) {
      pages--;
      const page: string | null = await read({ action: 'list', path, limit: PAGE, cursor }, value => {
        const record = expectRecord(value, context);
        if (record.path !== path) throw new ApiError('The world folder changed. Refresh and try again.');
        const next = record.next_cursor === null ? null : expectString(record, 'next_cursor', context);
        if (expectNumber(record, 'omitted_entries', context)) partial = true;
        for (const item of expectArray(record, 'entries', context, PAGE)) {
          const file = expectRecord(item, context);
          if (expectBoolean(file, 'restricted', context)) continue;
          const name = expectString(file, 'name', context);
          const relative = path ? path + '/' + name : name;
          const size = expectNumber(file, 'size', context);
          if (name === '.' || name === '..' || /[/\\]/u.test(name) || relative !== file.path ||
              !Number.isSafeInteger(size) || size < 0 || !['directory', 'file'].includes(String(file.kind))) {
            throw new ApiError('Invalid world file metadata.');
          }
          entries.push({ name, path: relative, size, directory: file.kind === 'directory' });
        }
        return next;
      });
      if (page === null) return entries;
      if (page === cursor) break;
      cursor = page;
    }
    partial = true;
    return entries;
  }

  async function folders() {
    const names = (await list('')).filter(file => file.directory && !file.name.startsWith('.')).map(file => file.name);
    return { names, partial };
  }

  async function inventory(world: string): Promise<Inventory> {
    const root = await list(world);
    const dimensions: Dimension[] = [];
    const players: Entry[] = [];
    const has = (files: Entry[], name: string) => files.some(file => file.directory && file.name === name);
    async function playerData(path: string) {
      for (const entry of await list(path, 5)) {
        if (!entry.directory && playerName.test(entry.name)) players.push(entry);
      }
    }
    async function dimension(path: string, files: Entry[]) {
      if (!has(files, 'region')) return;
      const regions: Region[] = [];
      for (const entry of await list(path + '/region', 8)) {
        const match = !entry.directory && regionName.exec(entry.name);
        if (match) regions.push({ ...entry, x: Number(match[1]), z: Number(match[2]) });
      }
      regions.sort((a, b) => (a.x ** 2 + a.z ** 2) - (b.x ** 2 + b.z ** 2));
      dimensions.push({ path, regions, size: regions.reduce((sum, entry) => sum + entry.size, 0) });
    }
    if (has(root, 'players') && has(await list(world + '/players'), 'data')) await playerData(world + '/players/data');
    if (has(root, 'playerdata')) await playerData(world + '/playerdata');
    await dimension(world, root);
    for (const name of ['DIM-1', 'DIM1']) {
      if (has(root, name)) await dimension(world + '/' + name, await list(world + '/' + name));
    }
    if (has(root, 'dimensions')) {
      const namespaces = (await list(world + '/dimensions')).filter(file => file.directory);
      namespaces.sort((a, b) => Number(b.name === 'minecraft') - Number(a.name === 'minecraft'));
      for (const namespace of namespaces) {
        const dirs = (await list(namespace.path)).filter(file => file.directory);
        dirs.sort((a, b) => Number(b.name === 'overworld') - Number(a.name === 'overworld'));
        for (const dir of dirs) {
          if (!pages) { partial = true; break; }
          await dimension(dir.path, await list(dir.path));
        }
        if (!pages) { partial = true; break; }
      }
    }
    return { dimensions, players, partial };
  }

  async function chunks(path: string) {
    const { size, revision } = await read({ action: 'stat', path }, value => {
      const record = expectRecord(value, context);
      if (record.path !== path || record.kind !== 'file') throw new ApiError('Region file unavailable.');
      return { size: expectNumber(record, 'size', context), revision: expectString(record, 'revision', context) };
    });
    return read({ action: 'download', path, offset: 0, length: HEADER, expected_revision: revision }, value => {
      const record = expectRecord(value, context);
      const data = expectString(record, 'data_base64', context);
      if (record.path !== path || record.offset !== 0 || record.next_offset !== HEADER ||
          record.size !== size || record.revision !== revision || data.length !== 10924) {
        throw new ApiError('Incomplete or changed region. Refresh and try again.');
      }
      return parseRegionHeader(Uint8Array.from(atob(data), char => char.charCodeAt(0)), size);
    });
  }
  return { folders, inventory, chunks };
}

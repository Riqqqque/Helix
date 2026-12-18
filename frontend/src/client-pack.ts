import { DEFAULT_UPLOAD_CHUNK_BYTES, MAX_CLIENT_PACK_UPLOAD_BYTES } from './file-upload';
import type { MinecraftModpackCreateInput } from './modpack-api';

type Loader = NonNullable<MinecraftModpackCreateInput['client_import']>['loader'];
type PackFile = { file: File; path: string };
export type ClientPack = {
  zip: File | null;
  ignored: string[];
  files: PackFile[];
  bytes: number;
  name: string;
  loader: Loader | '';
  minecraft: string;
  version: string;
  release?: { project: string; file: string };
  localOverride?: boolean;
};

export const loaderNames = { fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt' };
const pin = /^(?!.*\.\.)[0-9][\w.+-]{0,63}$/u;
export function localImportAllowed(pack: ClientPack): boolean {
  return !pack.release || pack.localOverride === true;
}
export function hasClientPins(pack: ClientPack): pack is ClientPack & { loader: Loader } {
  return pack.loader !== '' && pin.test(pack.minecraft) && pin.test(pack.version);
}

function metadata(value: unknown): Partial<ClientPack> {
  const hints: Partial<ClientPack> = {};
  if (!value || typeof value !== 'object') return hints;
  const input = value as {
    installedModpack?: { addonID?: number; fileID?: number };
    gameVersion?: string;
    baseModLoader?: { name?: string };
    minecraft?: { version?: string; modLoaders?: { id?: string; primary?: boolean }[] };
  };
  const release = input.installedModpack;
  if (release && [release.addonID, release.fileID].every(id => id !== undefined && Number.isSafeInteger(id) && id > 0)) {
    hints.release = { project: String(release.addonID), file: String(release.fileID) };
  }
  const game = input.gameVersion ?? input.minecraft?.version;
  if (typeof game === 'string' && pin.test(game)) hints.minecraft = game;
  const loaders = input.minecraft?.modLoaders;
  const id = input.baseModLoader?.name ?? (Array.isArray(loaders) ? loaders.find(item => item?.primary)?.id : undefined);
  const match = typeof id === 'string' && /^(forge|fabric|neoforge|quilt)-(?:loader-)?(.+)$/u.exec(id.toLowerCase());
  if (match && match[1] && match[2] && pin.test(match[2])) {
    hints.loader = match[1] as Loader;
    hints.version = match[2];
  }
  return hints;
}

function allowed(path: string): boolean {
  if (/^mods\/[^/]+\.jar$/iu.test(path)) return true;
  return /^(config|defaultconfigs)\/.+\.(json[5c]?|toml|ya?ml|properties|cfg|conf|ini|txt|xml|snbt|hocon|lang|list)$/iu.test(path)
    && !/(secret|credential|token|account|password|api[_-]?key|session|auth|server\.properties)/iu.test(path);
}

const encoder = new TextEncoder();
const roots = new Set(['mods', 'config', 'defaultconfigs']);
const archiveName = /\.(jar|zip)$/iu;
const configName = /\.(json[5c]?|toml|ya?ml|properties|cfg|conf|ini|txt|xml|snbt|hocon|lang|list)$/iu;
const reserved = /^(server\.properties|ops\.json|whitelist\.json|usercache\.json|banned-(ips|players)\.json|eula\.txt|minecraftinstance\.json|manifest\.json)$/iu;

export function smartDropCandidate(files: File[], relative: string, data?: DataTransfer): boolean {
  if (data && Array.from(data.items).some(item => item.webkitGetAsEntry?.()?.isDirectory)) return true;
  if (/^(mods|config|defaultconfigs)(\/|$)/iu.test(relative)) return files.length > 0;
  return files.some(file => archiveName.test(file.name)
    || (relative === '' && configName.test(file.name) && !reserved.test(file.name) && !/\.txt$/iu.test(file.name)));
}

// The empty string means an existing server's root. Undefined means new server.
export function selectedClientFiles(files: File[], relative?: string): Promise<ClientPack> {
  if (files.some(file => /\.zip$/iu.test(file.name))) return readClientPack(files, false);
  const folder = relative && /^(config|defaultconfigs)(\/|$)/iu.test(relative) ? relative : 'config';
  const paths = new Map<File, string>();
  for (const file of files) {
    const prefix = /\.jar$/iu.test(file.name) ? 'mods' : folder;
    const path = reserved.test(file.name) ? file.name : prefix + '/' + file.name;
    paths.set(file, 'Client files/' + path);
  }
  return readClientPack(files, true, paths, relative !== undefined);
}

export async function droppedClientPack(data: DataTransfer, signal: AbortSignal, relative?: string): Promise<ClientPack> {
  // Browsers expose drop handles only during the event. Capture them before the first await.
  const entries = Array.from(data.items, item => item.webkitGetAsEntry?.() ?? null);
  if (!entries.some(entry => entry?.isDirectory)) return selectedClientFiles(Array.from(data.files), relative);
  const ignored: string[] = [];
  const files: File[] = [];
  const paths = new Map<File, string>();
  const standalone = entries.length === 1 && entries[0] && !roots.has(entries[0].name.toLowerCase());
  const name = standalone ? entries[0]!.name : 'Client pack';
  const error = 'Drop one instance folder, or mods together with config and defaultconfigs.';
  let visited = 0;
  async function visit(entry: FileSystemEntry, path: string, depth: number): Promise<void> {
    signal.throwIfAborted();
    if (++visited > 16384 || depth > 24) throw new Error('This folder contains too many files or nested folders.');
    const skip = () => { ignored.push((path || entry.name) + (entry.isDirectory ? '/' : '')); };
    if ((entry.name.startsWith('.') && !(depth === 0 && entry.name === '.minecraft')) || (path && /secret|credential|account|password|token/iu.test(entry.name) && !path.startsWith('mods/'))) return skip();
    if (entry.isDirectory) {
      if (depth === 1 && !roots.has(path.toLowerCase())) return skip();
      if (depth > 1 && /^mods\//iu.test(path)) return skip();
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      // Chromium may return only 100 entries at a time.
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail));
        if (!batch.length) return;
        for (const child of batch) await visit(child, path ? path + '/' + child.name : child.name, depth + 1);
      }
    }
    if (!entry.isFile || !(allowed(path) || path === 'minecraftinstance.json' || path === 'manifest.json')) return skip();
    const file = await new Promise<File>((ok, fail) => (entry as FileSystemFileEntry).file(ok, fail));
    files.push(file);
    paths.set(file, name + '/' + path);
  }
  for (const entry of entries) {
    if (entry?.isFile && !standalone) {
      if (/\.zip$/iu.test(entry.name)) throw new Error(error);
      const path = reserved.test(entry.name) ? entry.name
        : (/\.jar$/iu.test(entry.name) ? 'mods/' : 'config/') + entry.name;
      await visit(entry, path, 2);
      continue;
    }
    if (!entry?.isDirectory || (!standalone && !roots.has(entry.name.toLowerCase()))) throw new Error(error);
    await visit(entry, standalone ? '' : entry.name, standalone ? 0 : 1);
  }
  const pack = await readClientPack(files, true, paths, relative !== undefined);
  pack.ignored.push(...ignored);
  return pack;
}

export async function readClientPack(files: File[], folder: boolean, paths?: Map<File, string>, existing = false): Promise<ClientPack> {
  const first = files[0];
  if (!first) throw new Error('This folder is empty.');
  const pack: ClientPack = { zip: null, files: [], ignored: [], bytes: 0, loader: '', minecraft: '', version: '', name: first.name };
  if (!folder) {
    if (files.length !== 1 || !/\.zip$/iu.test(first.name) || first.size < 22 || first.size > MAX_CLIENT_PACK_UPLOAD_BYTES) {
      throw new Error('Choose one ZIP file up to 2 GiB.');
    }
    return { ...pack, zip: first, bytes: first.size };
  }
  if (files.length > 16384) throw new Error('Too many files. Select only mods and config.');
  const root = (paths?.get(first) ?? first.webkitRelativePath).split('/')[0] ?? '';
  pack.name = root;
  const seen = new Set<string>();
  let manifest: File | undefined;
  let jar = false;
  pack.bytes = 22; // ZIP end of central directory.
  for (const file of files) {
    const relative = paths?.get(file) ?? file.webkitRelativePath;
    if (!root || !relative.startsWith(root + '/')) throw new Error('Choose a single instance folder.');
    const original = !paths && roots.has(root.toLowerCase()) ? relative : relative.slice(root.length + 1);
    const path = original.replace(/^[^/]+/u, part => part.toLowerCase());
    if (path === 'minecraftinstance.json' || (path === 'manifest.json' && !manifest)) manifest = file;

    const segments = path.split('/');
    if (segments.some(item => item === '..' || item === '.')) throw new Error('A file has an unsafe path.');
    if (!allowed(path) || segments.some(item => item.startsWith('.'))) {
      pack.ignored.push(original);
      continue;
    }
    const length = encoder.encode(path).length;
    if (segments.length > 24 || length > 512 || /[\\:\p{Cc}]/u.test(path)
        || segments.some(item => !item || encoder.encode(item).length > 128) || seen.has(path.toLowerCase())) {
      throw new Error('A mod or config file has a duplicate, unsafe or oversized path.');
    }
    seen.add(path.toLowerCase());
    if (path.startsWith('mods/')) jar = true;
    pack.bytes += 76 + length * 2 + file.size;
    if (pack.bytes > MAX_CLIENT_PACK_UPLOAD_BYTES || file.size > 768 * 1024 * 1024 || seen.size > 8192) {
      throw new Error('Use up to 8192 files, 768 MiB per file and 2 GiB total including ZIP headers.');
    }
    pack.files.push({ path, file });
  }
  if (existing && !pack.files.length) throw new Error('Choose a mod JAR or supported configuration file.');
  if (!existing && !jar) throw new Error('Choose a folder with mods/*.jar, or select the mods folder itself.');
  if (manifest && manifest.size <= 8 * 1024 * 1024) {
    try {
      return { ...pack, ...metadata(JSON.parse(await manifest.text())) };
    } catch {
      // Launcher metadata is advisory. The user can always enter the pins manually.
    }
  }
  return pack;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let j = 0; j < 8; j++) i = (i >>> 1) ^ ((i & 1) ? 0xedb88320 : 0);
  return i;
});

// ZIP32 STORE keeps JARs compressed as-is. File references back the resulting Blob,
// so only one chunk and the small directory headers need to be in JS memory.
export async function clientArchive(pack: ClientPack, progress: (percent: number) => void, signal: AbortSignal): Promise<File> {
  if (!localImportAllowed(pack)) throw new Error('Choose the catalog release or explicitly select local files.');
  if (pack.zip) return pack.zip;
  const local: BlobPart[] = [];
  const directory: BlobPart[] = [];
  let offset = 0;
  let centralSize = 0;
  let previous = -1;
  for (const { path, file } of pack.files) {
    let crc = -1;
    for (let i = 0; i < file.size; i += DEFAULT_UPLOAD_CHUNK_BYTES) {
      signal.throwIfAborted();
      const chunk = new Uint8Array(await file.slice(i, i + DEFAULT_UPLOAD_CHUNK_BYTES).arrayBuffer());
      signal.throwIfAborted();
      for (let index = 0; index < chunk.length; index++) {
        crc = (crc >>> 8) ^ crcTable[(crc ^ chunk[index]!) & 255]!;
      }
      const percent = Math.floor(100 * (offset + i + chunk.byteLength) / pack.bytes);
      if (percent !== previous) progress(percent);
      previous = percent;
    }
    const name = encoder.encode(path);
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(6, 0x800, true); // UTF-8
    header.setUint16(12, 33, true); // 1980-01-01
    header.setUint32(14, ~crc, true);
    header.setUint32(18, file.size, true);
    header.setUint32(22, file.size, true);
    header.setUint16(26, name.length, true);
    local.push(header.buffer, name, file);
    const record = new DataView(new ArrayBuffer(46));
    record.setUint32(0, 0x02014b50, true);
    record.setUint16(4, 20, true);
    new Uint8Array(record.buffer, 6, 26).set(new Uint8Array(header.buffer, 4));
    record.setUint32(42, offset, true);
    directory.push(record.buffer, name);
    centralSize += 46 + name.length;
    offset += 30 + name.length + file.size;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, pack.files.length, true);
  end.setUint16(10, pack.files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  progress(100);
  return new File([...local, ...directory, end.buffer], 'client-pack.zip', { type: 'application/zip' });
}

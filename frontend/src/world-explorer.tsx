import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ApiError } from './api';
import { formatBytes, formatTimestamp } from './format';
import { worldFiles, type Chunk, type Dimension, type Region } from './world-files';
import './world-explorer.css';

interface Access { id: string; csrfToken: string; onSessionExpired: () => void }
type Reader = ReturnType<typeof worldFiles>;

function useWorldData<K extends keyof Reader>({ id, csrfToken, onSessionExpired }: Access, action: K, path: string) {
  type Data = Awaited<ReturnType<Reader[K]>>;
  const [state, setState] = useState<{ data?: Data; error?: string }>({});
  const expired = useRef(onSessionExpired);
  expired.current = onSessionExpired;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const reader = worldFiles(id, csrfToken, signal);
    void reader[action](path).then(data => {
      if (!signal.aborted) setState({ data: data as Data });
    }).catch((error: unknown) => {
      if (signal.aborted) return;
      if (error instanceof ApiError && (error.status === 401 || error.code === 'csrf_rejected')) expired.current();
      setState({ error: error instanceof ApiError ? error.message : 'Could not read world files.' });
    });
    return () => controller.abort();
  }, [id, csrfToken, action, path]);
  return state;
}

function Pending({ error, label }: { error: string | undefined; label: string }) {
  return error ? <p role="alert">{error} Use Refresh to try again.</p> : <p role="status">{label}…</p>;
}

function age(chunk: Chunk, now: number) {
  if (!chunk.saved || chunk.saved > now + 300) return 'unknown';
  const days = (now - chunk.saved) / 86400;
  return days < 1 ? 'today' : days < 7 ? 'week' : 'older';
}

export function ChunkMap({ chunks, region }: { chunks: (Chunk | null)[]; region: Region }) {
  const [selected, setSelected] = useState(() => Math.max(0, chunks.findIndex(Boolean)));
  const map = useMemo(() => {
    const now = Date.now() / 1000;
    const paths = { today: '', week: '', older: '', unknown: '' };
    let count = 0;
    chunks.forEach((chunk, i) => {
      if (!chunk) return;
      paths[age(chunk, now)] += 'M' + i % 32 + ' ' + Math.floor(i / 32) + 'h1v1h-1z';
      count++;
    });
    return { paths, count };
  }, [chunks]);
  const x = selected % 32;
  const z = Math.floor(selected / 32);
  const chunk = chunks[selected];
  const cx = region.x * 32 + x;
  const cz = region.z * 32 + z;
  return <div class="world-map">
    <svg role="img" aria-label="Chunk saves, north up. Select a square or use the coordinate sliders."
      viewBox="0 0 32 32" onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        const axis = (value: number) => Math.min(31, Math.max(0, Math.floor(value * 32)));
        setSelected(axis((event.clientX - rect.left) / rect.width) + axis((event.clientY - rect.top) / rect.height) * 32);
      }}>
      {Object.entries(map.paths).map(([key, path]) => path && <path key={key} d={path} class={'world-' + key} />)}
      <rect x={x} y={z} width="1" height="1" />
    </svg>
    <div>
      <strong>{map.count.toLocaleString()} / 1,024 chunks stored</strong>
      <div class="world-legend">
        <span class="world-today">Last 24 h</span><span class="world-week">1–7 days</span>
        <span class="world-older">Older</span><span class="world-unknown">No valid time</span>
      </div>
      <p>Last save per chunk, north up. Dark gaps are empty. Saving can happen without a player visit.</p>
      <label>X <input type="range" min="0" max="31" value={x} aria-valuetext={String(cx)}
        onInput={event => setSelected(event.currentTarget.valueAsNumber + z * 32)} /></label>
      <label>Z <input type="range" min="0" max="31" value={z} aria-valuetext={String(cz)}
        onInput={event => setSelected(x + event.currentTarget.valueAsNumber * 32)} /></label>
      <output aria-live="polite">Chunk {cx}, {cz} · Blocks X {cx * 16}…{cx * 16 + 15}, Z {cz * 16}…{cz * 16 + 15}<br />
        {chunk ? <>{formatBytes(chunk.sectors * 4096)} allocated · {chunk.saved ? formatTimestamp(chunk.saved * 1000) : 'No timestamp'}</> : 'No chunk stored'}
      </output>
    </div>
  </div>;
}

function RegionMap({ access, region }: { access: Access; region: Region }) {
  const { data, error } = useWorldData(access, 'chunks', region.path);
  return data ? <ChunkMap chunks={data} region={region} /> : <Pending error={error} label="Reading the 8 KiB region header" />;
}

export function RegionGrid({ dimension, region, select }: {
  dimension: Dimension; region: Region; select: (index: number) => void;
}) {
  const nearby = useMemo(() => new Map(dimension.regions.map((entry, index) => [
    entry.x + ',' + entry.z, { entry, index },
  ])), [dimension]);
  return <div class="world-map">
    <div class="world-regions" role="group" aria-label="Nearby regions, north up">
      {Array.from({ length: 49 }, (_, cell) => {
        const x = region.x + cell % 7 - 3;
        const z = region.z + Math.floor(cell / 7) - 3;
        const key = x + ',' + z;
        const item = nearby.get(key);
        if (!item) return <span key={key} />;
        const { entry, index } = item;
        const label = 'Region ' + x + ', ' + z + ' · ' + formatBytes(entry.size);
        const tone = entry.size >= 8_388_608 ? 'today' : entry.size >= 1_048_576 ? 'week' : 'older';
        return <button key={key} class={'world-' + tone} type="button" title={label}
          aria-label={label} aria-pressed={entry.path === region.path} onClick={() => select(index)} />;
      })}
    </div>
    <div>
      <strong>Region {region.x}, {region.z} · {formatBytes(region.size)}</strong>
      <p>Blocks X {region.x * 512}…{region.x * 512 + 511}, Z {region.z * 512}…{region.z * 512 + 511}</p>
      <div class="world-legend">
        <span class="world-older">Under 1 MiB</span><span class="world-week">1–8 MiB</span><span class="world-today">8 MiB+</span>
      </div>
      <p>Choose a nearby region to center it and show its chunks below. North is up. Dark squares have no listed region.</p>
    </div>
  </div>;
}

function Regions({ access, dimension }: { access: Access; dimension: Dimension }) {
  const [index, setIndex] = useState(0);
  const region = dimension.regions[index];
  if (!region) return <p>No Anvil regions in this dimension.</p>;
  return <>
    <label class="field"><span>Region · 512 × 512 blocks</span>
      <select value={index} onChange={event => setIndex(event.currentTarget.selectedIndex)}>
        {dimension.regions.map((item, i) => <option key={item.path} value={i}>{item.name} · {formatBytes(item.size)}</option>)}
      </select>
    </label>
    <RegionGrid dimension={dimension} region={region} select={setIndex} />
    <RegionMap key={region.path} access={access} region={region} />
  </>;
}

function World({ access, folder }: { access: Access; folder: string }) {
  const { data, error } = useWorldData(access, 'inventory', folder);
  const [index, setIndex] = useState(0);
  if (!data) return <Pending error={error} label="Listing dimensions and player saves" />;
  const dimension = data.dimensions[index];
  return <>
    {data.partial && <p role="status">Partial scan. Counts and sizes cover listed files only. Limits are 32 pages per world and 1,600 files per region folder.</p>}
    {dimension ? <>
      <label class="field"><span>Dimension · region files only</span>
        <select value={index} onChange={event => setIndex(event.currentTarget.selectedIndex)}>
          {data.dimensions.map((item, i) => <option key={item.path} value={i}>
            {item.path} · {item.regions.length} regions · {formatBytes(item.size)}
          </option>)}
        </select>
      </label>
      <Regions key={dimension.path} access={access} dimension={dimension} />
    </> : <p>No Anvil region folders found. Choose a Java world folder.</p>}
    {data.players.length > 0 && <details>
      <summary>{data.players.length} player saves · {formatBytes(data.players.reduce((sum, player) => sum + player.size, 0))}</summary>
      <ul>{data.players.map(item => <li key={item.path}>{item.path} · {formatBytes(item.size)}</li>)}</ul>
    </details>}
  </>;
}

function Folders({ access }: { access: Access }) {
  const { data, error } = useWorldData(access, 'folders', '');
  const [selection, setSelection] = useState<string | null>(null);
  if (!data) return <Pending error={error} label="Finding world folders" />;
  const folder = selection ?? (data.names.includes('world') ? 'world' : '');
  return <>
    <label class="field"><span>World folder</span>
      <select value={folder} onChange={event => setSelection(event.currentTarget.value)}>
        <option value="">Choose a server folder</option>
        {data.names.map(name => <option value={name} key={name}>{name}</option>)}
      </select>
    </label>
    {data.partial && <p role="status">Some folders were omitted. Only the first 400 entries are checked.</p>}
    {folder && <World key={folder} folder={folder} access={access} />}
  </>;
}

export function WorldExplorer(access: Access) {
  const [revision, setRevision] = useState(0);
  return <section class="world-explorer">
    <div class="section-title"><p>Read-only snapshot of Java world files. Running games may save while you browse.</p>
      <button type="button" class="button button--quiet" onClick={() => setRevision(value => value + 1)}>Refresh</button>
    </div>
    <Folders key={revision} access={access} />
  </section>;
}

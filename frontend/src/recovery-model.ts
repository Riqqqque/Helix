import { ApiError } from './api';
import { getServerBackups, type ServerBackup, type ServerBackupCatalog } from './control-api';

export type Catalogs = ReadonlyMap<string, ServerBackupCatalog | null>;
export interface Point { serverId: string; backup: ServerBackup }

export function buildTimeline(catalogs: Catalogs, selected: string) {
  const points: Point[] = [];
  let incomplete = false;
  let covered = 0;
  let unavailable = 0;
  let trash = 0;
  let bytes = 0;
  for (const [id, catalog] of catalogs) {
    if (!catalog) { unavailable++; continue; }
    if (catalog.backups.some(b => b.definitionPresent)) covered++;
    if (selected && id !== selected) continue;
    if (catalog.truncated) incomplete = true;
    trash += catalog.trash.filter(b => b.undoAvailable).length;
    for (const backup of catalog.backups) {
      points.push({ serverId: id, backup });
      bytes += backup.sizeBytes;
    }
  }
  points.sort((a, b) => b.backup.createdAtUnixMs - a.backup.createdAtUnixMs);
  return { points, covered, unavailable, incomplete, trash, bytes };
}

export async function loadCatalogs(ids: string[], token: string, signal: AbortSignal,
  accept: (id: string, catalog: ServerBackupCatalog | null) => void, expired: () => void,
  read = getServerBackups) {
  let next = 0;
  let stopped = false;
  const worker = async () => {
    while (!stopped && !signal.aborted) {
      const id = ids[next++];
      if (id === undefined) return;
      let result: ServerBackupCatalog | null = null;
      try {
        const catalog = await read(id, token, signal);
        if (catalog.instanceId === id) result = catalog;
      } catch (error) {
        if (signal.aborted || stopped) return;
        if (error instanceof ApiError && (error.status === 401 || error.code === 'csrf_rejected')) {
          stopped = true;
          expired();
          return;
        }
      }
      if (!signal.aborted && !stopped) accept(id, result);
    }
  };
  await Promise.all([worker(), worker()]);
}

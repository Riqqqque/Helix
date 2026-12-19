export function serverIdFromHash(hash: string): string | null {
  const candidate = hash.startsWith('#') ? hash.slice(1) : hash;
  const match = /^(?:servers|games)\/(.+)$/u.exec(candidate.split('?')[0] ?? '');
  const encoded = match?.[1];
  if (encoded === undefined || encoded.length === 0) return null;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

export function serverDetailHash(id: string): string {
  return `#servers/${encodeURIComponent(id)}`;
}

export function serverBackupsHash(id: string): string {
  return serverDetailHash(id) + '?tab=backups';
}

export const serverTools = ['console', 'files', 'backups', 'logs', 'performance', 'advanced'] as const;
export type ServerTool = typeof serverTools[number];

export function serverToolFromHash(hash: string, id: string): ServerTool | undefined {
  if (serverIdFromHash(hash) !== id) return;
  return serverTools.find(tool => hash === serverDetailHash(id) + '?tab=' + tool);
}

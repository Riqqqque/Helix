export function ModpackReport({ value }: { value: unknown }) {
  if (value === null || typeof value !== 'object') return null;
  const result = value as Record<string, unknown>;
  const list = (data: unknown): string[] => Array.isArray(data)
    ? data.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : [];
  const paths = list(result.client_only_paths ?? result.excluded_client_only_files);
  const quarantined = list(result.quarantined_paths);
  const warnings = list(result.compatibility_warnings);
  const scanned = result.scanned_mods;
  if (typeof scanned !== 'number' && paths.length === 0 && quarantined.length === 0 && warnings.length === 0) return null;
  const excluded = typeof result.excluded_client_only_files === 'number'
    ? result.excluded_client_only_files : paths.length;
  return <section class="modpack-report">
    <strong>{result.server_pack_used === true ? 'Publisher’s server pack' : 'Mod compatibility'}</strong>
    <span>{typeof scanned === 'number' && (scanned + ' JARs checked · ')}{excluded} client-only files excluded</span>
    {paths.length > 0 && <details><summary>{Array.isArray(result.client_only_paths) ? "Files moved to disabled-mods/" : "Excluded files"}</summary>
      <ul>{paths.map(path => <li key={path}>{Array.isArray(result.client_only_paths) ? path.replace(/^mods\//u, "disabled-mods/") : path}</li>)}</ul>
    </details>}
    {quarantined.length > 0 && <details><summary>Quarantined JARs ({quarantined.length})</summary>
      <ul>{quarantined.map(path => <li key={path}>{path.replace(/^mods\//u, 'disabled-mods/')}</li>)}</ul>
    </details>}
    {warnings.length > 0 && <details><summary>Review compatibility warnings ({warnings.length})</summary>
      <ul>{warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>
    </details>}
  </section>;
}

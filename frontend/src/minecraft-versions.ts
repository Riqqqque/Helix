import type { MinecraftVersionCatalog } from './control-api';

export function minecraftVersionIsOlder(target: string, ran: string): boolean {
  const parse = (value: string) => (/^\d+(\.\d+){0,3}$/.test(value) ? value.split('.').map(Number) : null);
  const a = parse(target);
  const b = parse(ran);
  if (a === null || b === null) return false;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (left !== right) return left < right;
  }
  return false;
}

export function versionChoice(catalog: MinecraftVersionCatalog | null, version: string): string {
  if (catalog?.software === 'pumpkin') {
    const match = /^([^+]+)\+([\d.]+)-([\d.]+)$/.exec(version);
    if (match) return `${match[1]} · Java ${match[2]} · Bedrock ${match[3]}`;
  }
  if (catalog?.software === 'purpur' && previewWarning(catalog, version)) return `${version} · preview`;
  const build = catalog?.loaderBuilds?.get(version);
  if (!build) return version;
  const channel = catalog?.software === 'forge' ? (build.preview ? ' · latest only' : ' · recommended') : '';
  return `${version} · ${build.loader}${channel}`;
}

export function previewWarning(catalog: MinecraftVersionCatalog | null, version: string): string | null {
  if (catalog?.software === 'purpur' && catalog.latestVersion && minecraftVersionIsOlder(catalog.latestVersion, version)) {
    return 'Purpur publishes this build ahead of its current release. Test your plugins separately first.';
  }
  if (!catalog?.loaderBuilds?.get(version)?.preview) return null;
  return catalog.software === 'forge'
    ? 'Forge has not marked a recommended build for this release yet. Test your mods first.'
    : 'This version needs a beta NeoForge build. Test your mods on a separate world first.';
}

export function upgradeOptions(catalog: MinecraftVersionCatalog, current: string, installedBuild = '') {
  const installed = catalog.versions.indexOf(installedBuild);
  const versions = catalog.versions.filter((version, index) => {
    if (catalog.software !== 'pumpkin') return minecraftVersionIsOlder(current, version);
    const java = version.split('+')[1]?.split('-')[0];
    return java && !minecraftVersionIsOlder(java, current) && (installed < 0 || index < installed);
  });
  const latest = catalog.latestVersion;
  const selected = latest !== null && versions.includes(latest) && !catalog.loaderBuilds?.get(latest)?.preview ? latest : '';
  return { versions, selected };
}

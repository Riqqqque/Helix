import type { NativeServerDetail } from './control-api';
import type { CrashScan, Signal } from './crash-analysis';

type Snapshot = Pick<NativeServerDetail, 'software' | 'minecraftVersion' | 'build' | 'modpack' | 'status' |
  'memoryUsedMb' | 'memoryLimitMb' | 'cpuLimitMillis' | 'cpuPercent' | 'playersOnline' | 'tps' |
  'settings' | 'pendingChanges' | 'configChanges'>;

const loaderSignals = new Set<Signal>(['client', 'dependency', 'incompatible', 'duplicate', 'mixin', 'linkage', 'archive', 'java']);

function loaderVersion(software: string, build: string) {
  if (!build) return null;
  if (software === 'fabric' || software === 'quilt') {
    // Both Fabric installer separators exist. Quilt appends the profile digest.
    return /^loader-(.+?)[_-](?:installer|profile)-/u.exec(build)?.[1] ?? null;
  }
  if ((software === 'forge' || software === 'neoforge') && /^\d[\w.+-]{0,80}$/u.test(build)) return build;
  return null;
}

export function checkCompatibility(detail: Snapshot, scan: CrashScan | null) {
  const software = detail.software.toLowerCase();
  const loader = loaderVersion(software, detail.build);
  const pack = detail.modpack;
  const differences: string[] = [];
  const signals = scan?.findings.filter(item => loaderSignals.has(item.code)) ?? [];
  const mods = Array.from(new Set(signals.flatMap(item => item.mods)));
  if (pack) {
    if (pack.minecraftVersion !== detail.minecraftVersion) differences.push('Minecraft version');
    if (pack.loader.toLowerCase() !== software) differences.push('loader family');
    else if (loader && pack.loaderVersion && loader !== pack.loaderVersion) differences.push('loader build');
  }
  const show = Boolean(pack || signals.length || ['forge', 'neoforge', 'quilt', 'fabric'].includes(software));
  return { show, differences, loader, signals, mods };
}

export function performanceAdvice(detail: Snapshot, scan: CrashScan | null) {
  const online = detail.status === 'online';
  const measured = online && detail.memoryUsedMb > 0;
  const memory = measured && detail.memoryLimitMb > 0 ? 100 * detail.memoryUsedMb / detail.memoryLimitMb : null;
  const cpu = online && (measured || detail.cpuPercent > 0) ? detail.cpuPercent : null;
  const cpuQuota = cpu !== null && detail.cpuLimitMillis > 0 ? cpu * 1000 / detail.cpuLimitMillis : null;
  const tps = online && detail.tps !== null && detail.tps > 0 ? detail.tps : null;
  const log = (code: Signal) => scan?.findings.find(item => item.code === code)?.occurrences ?? 0;
  const advice: string[] = [];
  if (memory !== null && memory >= 90) advice.push(
    'Container memory is at least 90% of the limit. Watch whether usage falls after a quiet period. Compare with player count before adding memory or increasing the heap.',
  );
  if (cpuQuota !== null && cpuQuota >= 90) advice.push(
    'CPU use is near or above 90% of the configured quota. Check for repeated peaks at the same player count and compare against available host CPU before changing the cap.',
  );
  const slow = tps !== null && tps < 18;
  const stalled = log('watchdog') > 0 || log('lag') >= 2;
  if (slow || stalled) {
    advice.push((slow ? 'This sample is below 18 TPS. ' : 'The selected output contains a stalled tick or repeated lag warnings. ') +
      'If this repeats during play, compare tick times under the same workload on a copy. ' +
      (detail.settings && detail.settings.simulationDistance > 3 ?
        'Try reducing simulation distance from ' + detail.settings.simulationDistance + ' to ' + (detail.settings.simulationDistance - 1) + ' chunks for one run. Keep view distance unchanged.' :
        'Compare an idle world with the same world during exploration.'));
  }
  return { online, memory, cpu, cpuQuota, tps, advice };
}

export function CrashAdvisor({ detail, scan }: { detail: Snapshot; scan: CrashScan | null }) {
  const performance = performanceAdvice(detail, scan);
  const compatibility = checkCompatibility(detail, scan);
  const pack = detail.modpack;
  const changes = detail.configChanges?.state === 'changed';
  return (
    <div class="crash-advice">
      <details>
        <summary>Performance advisor <span>{performance.advice.length ? 'Check load' : performance.online ? 'Snapshot' : 'No live sample'}</span></summary>
        {performance.online ? <>
          <div class="crash-metrics">
            <div>Players<strong>{detail.playersOnline ?? '—'}</strong></div>
            <div>TPS<strong>{performance.tps?.toFixed(1) ?? '—'}</strong></div>
            <div>{performance.cpuQuota === null ? 'CPU' : 'CPU quota'}<strong>{performance.cpu === null ? '—' : Math.round(performance.cpuQuota ?? performance.cpu) + '%'}</strong></div>
            <div>Memory limit<strong>{performance.memory === null ? '—' : Math.round(performance.memory) + '%'}</strong></div>
          </div>
          <p>Latest dashboard sample. Missing readings show a dash. CPU can exceed 100% across cores. This sample may be newer than the incident.</p>
        </> : <p>Live metrics are unavailable while the server is starting or stopped.</p>}
        {performance.advice.map(text => <p key={text}>{text}</p>)}
        {!performance.advice.length && <p>For a baseline, compare TPS, CPU and memory with the same world and player count across several runs. A single sample cannot exclude intermittent stalls.</p>}
        {detail.settings && <p>Saved distances · View {detail.settings.viewDistance} · Simulation {detail.settings.simulationDistance} chunks</p>}
        {(changes || detail.pendingChanges > 0) && <p>Some file or configuration changes may still be pending. Verify the running settings before comparing results.</p>}
      </details>
      {compatibility.show && <details>
        <summary>Mod compatibility <span>{compatibility.differences.length ? 'Versions differ' :
          compatibility.signals.length ? 'Review output' : 'Check versions'}</span></summary>
        <p>Server · Minecraft {detail.minecraftVersion} · {detail.software} {compatibility.loader ?? '· build unknown'}</p>
        {pack ? <>
          <p>{pack.projectTitle} {pack.versionNumber} · Minecraft {pack.minecraftVersion} · {pack.loader} {pack.loaderVersion}</p>
          {compatibility.differences.length ? <p class="crash-difference">Check the {compatibility.differences.join(' and ')} against the publisher’s server pack before changing individual mods.</p> :
            <p>{compatibility.loader && pack.loaderVersion ? 'Recorded game and loader versions match the tracked pack.' : 'Recorded game and loader family match. The exact loader version is unverified.'}</p>}
        </> : <p>No tracked pack for comparison. Use the publisher’s server files for the exact release when available.</p>}
        {compatibility.signals.length > 0 && <p>Selected output · {compatibility.signals.map(item => item.title).filter((item, index, all) => all.indexOf(item) === index).join(' · ')}</p>}
        {compatibility.mods.length > 0 && <p>Named IDs · {compatibility.mods.join(', ')}. A named dependency may be missing or affected by another mod.</p>}
        <p>This checks recorded versions and any selected output. It cannot verify individual JARs or detect every conflict. Use Smart Import to review proposed changes on a supported stopped server.</p>
      </details>}
    </div>
  );
}

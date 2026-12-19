import render from 'preact-render-to-string';
import { describe, expect, it } from 'vitest';
import { checkCompatibility, CrashAdvisor, performanceAdvice } from './crash-advisor';
import { analyzeCrash } from './crash-analysis';
import type { MinecraftSettings, NativeInstalledModpack } from './control-api';

const pack: NativeInstalledModpack = {
  provider: 'curseforge', projectId: 'one', projectTitle: 'Test pack', versionId: 'two',
  versionNumber: '2.0', versionName: 'Test pack 2', loader: 'neoforge', loaderVersion: '21.1.265', minecraftVersion: '1.21.1',
};
const server = {
  software: 'NeoForge', minecraftVersion: '1.21.1', build: '21.1.265', modpack: pack,
  status: 'online' as const, memoryUsedMb: 810, memoryLimitMb: 1000, cpuLimitMillis: 2000,
  cpuPercent: 100, playersOnline: 2, pendingChanges: 0, settings: { viewDistance: 12, simulationDistance: 8 } as MinecraftSettings,
  tps: 20,
};

describe('Crash Doctor performance and compatibility', () => {
  it('normalizes multi-core CPU by quota and gives one-variable tuning advice', () => {
    expect(performanceAdvice(server, null)).toMatchObject({ cpuQuota: 50, memory: 81, advice: [] });
    const high = { ...server, memoryUsedMb: 901, cpuPercent: 182, tps: 17.9 };
    const result = performanceAdvice(high, null);
    expect(result.cpuQuota).toBe(91);
    expect(result.advice).toHaveLength(3);
    expect(render(<CrashAdvisor detail={high} scan={null} />)).toContain('from 8 to 7 chunks');
    expect(performanceAdvice({ ...server, cpuLimitMillis: 0, cpuPercent: 420 }, null)).toMatchObject({ cpuQuota: null, advice: [] });
  });

  it('suppresses stale and missing resource readings and avoids diagnosing a single startup warning', () => {
    const stopped = { ...server, status: 'stopped' as const, cpuPercent: 200, memoryUsedMb: 999, tps: 1 };
    const warning = "Can't keep up! Is the server overloaded?";
    expect(performanceAdvice(stopped, analyzeCrash(warning))).toMatchObject({ memory: null, cpu: null, tps: null, advice: [] });
    expect(performanceAdvice(stopped, analyzeCrash(warning + '\n' + warning)).advice).toHaveLength(1);
    expect(performanceAdvice({ ...server, tps: null, cpuPercent: 0, memoryUsedMb: 0 }, null)).toMatchObject({ memory: null, cpu: null, advice: [] });
  });

  it.each([
    ['Fabric', 'loader-0.16.5_installer-1.0.1', '0.16.5'],
    ['Fabric', 'loader-0.16.5-installer-1.0.1', '0.16.5'],
    ['Quilt', 'loader-0.30.2_profile-abcdef', '0.30.2'],
    ['Forge', '47.2.1', '47.2.1'],
    ['NeoForge', '21.1.265', '21.1.265'],
  ])('checks recorded %s builds without assuming every mod works', (software, build, loaderVersion) => {
    const detail = { ...server, software, build, modpack: { ...pack, loader: software.toLowerCase(), loaderVersion } };
    expect(checkCompatibility(detail, null)).toMatchObject({ loader: loaderVersion, differences: [] });
    const markup = render(<CrashAdvisor detail={detail} scan={null} />);
    expect(markup).toContain('cannot verify individual JARs');
    expect(markup).not.toContain('abcdef');
  });

  it('distinguishes declared version differences from names reported by a loader', () => {
    const scan = analyzeCrash('Mod fruit requires library 2.0');
    expect(checkCompatibility({ ...server, build: '21.1.12' }, scan)).toMatchObject({ differences: ['loader build'], mods: ['fruit', 'library'] });
    expect(checkCompatibility({ ...server, software: 'Forge', minecraftVersion: '1.20.1' }, scan).differences).toEqual(['Minecraft version', 'loader family']);
    expect(checkCompatibility({ ...server, software: 'Paper', modpack: null }, null).show).toBe(false);
    expect(render(<CrashAdvisor detail={{ ...server, build: 'local-import' }} scan={scan} />)).toContain('loader version is unverified');
  });
});

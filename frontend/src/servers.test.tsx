import render from 'preact-render-to-string';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ManagedServer } from './control-api';
import type { DashboardData } from './dashboard-model';
import {
  allocatedMemoryOptions,
  ampHelpPanelUrl,
  canRunBackupMutation,
  importedServerPanelUrl,
  joinErrorOffersPortChange,
  memoryOvercommit,
  parseAmpPortClaim,
  recommendedModpackMemoryMb,
  minecraftCreateSoftwareOptions,
  NewServerChooser,
  publicInternetHint,
  serverActionDescription,
  serverWorkloadIsRunning,
  ServersPage,
  supportsMarketplaceSoftware,
} from './servers';

const nativeServer: ManagedServer = {
  id: 'server-1',
  name: 'Survival',
  instanceName: 'helix-game-server-1',
  software: 'Paper',
  version: '1.21.8',
  status: 'online',
  panelRunning: true,
  startOnBoot: true,
  playersOnline: 3,
  playerCountVerified: true,
  maxPlayers: 20,
  cpuPercent: 12,
  memoryUsedMb: 2_048,
  memoryLimitMb: 4_096,
  tps: 20,
  managerPanelPort: 0,
  panelPort: 0,
  gamePort: 25_565,
  path: '/srv/helix/servers/server-1',
  warnings: [],
  manager: 'helix',
  executionBackend: 'docker',
  appearance: { kind: 'default', revision: 0 },
  kind: 'minecraft',
};

const data: DashboardData = {
  overview: { data: null, phase: 'ready', error: null },
  inventory: { data: null, phase: 'ready', error: null },
  servers: { data: [], phase: 'ready', error: null },
  integration: { data: null, phase: 'ready', error: null },
  refresh: vi.fn(async () => undefined),
  isRefreshing: false,
  refreshIntervalMs: 1_000,
};

describe('Servers route', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('gives heavyweight modpacks enough memory while keeping host headroom', () => {
    const gib = 1024 * 1024 * 1024;
    expect(recommendedModpackMemoryMb(['neoforge'], 20 * gib)).toBe(8_192);
    expect(recommendedModpackMemoryMb(['Forge'], 11 * gib)).toBe(6_144);
    expect(recommendedModpackMemoryMb(['fabric'], 20 * gib)).toBe(6_144);
    expect(recommendedModpackMemoryMb(['neoforge'], 7 * gib)).toBe(4_096);
    expect(recommendedModpackMemoryMb(['neoforge'], null)).toBe(8_192);
  });

  it('retains the native creation entry point after code splitting', () => {
    const markup = render(<ServersPage data={data} csrfToken="csrf" canManageServers canManageBackups canManageNetwork onSessionExpired={() => undefined} />);

    expect(markup).toContain('New server');
    expect(markup).toContain('Game servers');
    expect(markup).toContain('No servers yet');
    expect(markup).toContain('Port pools');
  });

  it('links cards to the server and waits for real CPU readings before drawing a chart', () => {
    const markup = render(
      <ServersPage
        data={{ ...data, servers: { data: [nativeServer], phase: 'ready', error: null } }}
        csrfToken="csrf" canManageServers canManageBackups canManageNetwork onSessionExpired={() => undefined}
      />,
    );
    expect(markup).toContain('1 online · 3 players connected');
    expect(markup).toContain('href="#servers/server-1"');
    expect(markup).toContain('/game-icons/minecraft.png');
    expect(markup).toContain('3 / 20 players');
    expect(markup).toContain('12%');
    expect(markup).toContain('Collecting CPU samples');
    expect(markup).not.toContain('CPU usage over the last');
    expect(markup).toContain('More actions for Survival');
    expect(markup).toContain('Change icon');
    expect(markup).toContain('Update');
  });

  it('keeps a custom icon, omits unsupported updates and hides stale values for a stopped Calcite server', () => {
    const stopped: ManagedServer = {
      ...nativeServer, software: 'Calcite', version: '26.4', status: 'manager_stopped', panelRunning: false,
      appearance: {
        kind: 'custom', revision: 1, contentType: 'image/png', width: 64, height: 64, updatedAtUnixMs: 1,
        imageUrl: '/api/v1/servers/server-1/appearance/image?revision=1',
      },
    };
    const markup = render(
      <ServersPage
        data={{ ...data, servers: { data: [stopped], phase: 'ready', error: null } }}
        csrfToken="csrf" canManageServers canManageBackups canManageNetwork onSessionExpired={() => undefined}
      />,
    );
    expect(markup).toContain('/api/v1/servers/server-1/appearance/image?revision=1');
    expect(markup).toContain('0 online · 0 players connected');
    expect(markup).toContain('No live activity');
    expect(markup).toContain('4 GiB limit');
    expect(markup).toContain('Start');
    expect(markup).toContain('Backup');
    expect(markup).not.toContain('Update');
    expect(markup).not.toContain('12%');
    expect(markup).not.toContain('3 / 20 players');
  });

  it('labels unverified counts and keeps imported server actions permission-gated', () => {
    const imported: ManagedServer = {
      ...nativeServer, id: 'amp:valheim', kind: 'imported', software: 'Valheim',
      manager: 'amp_import', executionBackend: 'external', playerCountVerified: false,
    };
    const markup = render(
      <ServersPage
        data={{ ...data, servers: { data: [imported], phase: 'stale', error: 'Refresh failed' } }}
        csrfToken="csrf" canManageServers={false} canManageBackups={false} canManageNetwork={false}
        onSessionExpired={() => undefined}
      />,
    );
    expect(markup).toContain('1 online · Player count unavailable · Last known status');
    expect(markup).toContain('Imported · AMP');
    expect(markup).toContain('href="#servers/amp%3Avalheim"');
    expect(markup).toContain('Requires games.manage permission');
    expect(markup).not.toContain('3 / 20 players');
    expect(markup).not.toContain('Kill');
    expect(markup).not.toContain('Backup');
  });

  it('opens a native server from the URL fragment', () => {
    vi.stubGlobal('window', {
      location: { hash: '#servers/server-1' },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    const markup = render(
      <ServersPage
        data={{ ...data, servers: { data: [nativeServer], phase: 'ready', error: null } }}
        csrfToken="csrf"
        canManageServers
        canManageBackups
        canManageNetwork
        onSessionExpired={() => undefined}
      />,
    );

    expect(markup).toContain('Opening Survival');
  });

  it('offers Copy into Helix on an imported AMP server', () => {
    vi.stubGlobal('window', {
      location: { hash: '#servers/amp:a1b2c3d4-1111-4222-8333-123456789abc', hostname: '192.0.2.10' },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    const ampServer: ManagedServer = {
      ...nativeServer,
      id: 'amp:a1b2c3d4-1111-4222-8333-123456789abc',
      name: 'Survival01',
      manager: 'amp_import',
      managerPanelPort: 8_080,
      executionBackend: 'external',
      kind: 'imported',
    };
    const markup = render(
      <ServersPage
        data={{ ...data, servers: { data: [ampServer], phase: 'ready', error: null } }}
        csrfToken="csrf"
        canManageServers
        canManageBackups
        canManageNetwork
        onSessionExpired={() => undefined}
      />,
    );

    expect(markup).toContain('Copy into Helix');
    expect(markup).toContain('IMPORTED');
    expect(markup).toContain('Open AMP');
  });

  it('shows Minecraft and V Rising marks in the new-server chooser', () => {
    const markup = render(
      <NewServerChooser
        onMinecraft={() => undefined}
        onVRising={() => undefined}
        onValheim={() => undefined}
        onTerraria={() => undefined}
        onPalworld={() => undefined}
        onManaged={() => undefined}
        onMigrate={() => undefined}
        onClose={() => undefined}
      />,
    );

    expect(markup).toContain('Minecraft: Java Edition');
    expect(markup).toContain('dialog-body');
    expect(markup).toContain('V Rising');
    expect(markup).toContain('Valheim');
    expect(markup).toContain('Terraria');
    expect(markup).toContain('Palworld');
    expect(markup).toContain('Satisfactory');
    expect(markup).toContain('Project Zomboid');
    expect(markup).toContain('7 Days to Die');
    expect(markup).toContain('Rust');
    expect(markup).toContain('Sons of the Forest');
    expect(markup).toContain('Factorio');
    expect(markup).toContain('Don' + "'" + 't Starve Together');
    expect(markup).toContain('Vintage Story');
    expect(markup).toContain('Copy an existing server');
    expect(markup).not.toContain('Click to install');
    expect(markup).toContain('Hytale');
    expect(markup).toContain('game-mark--minecraft');
    expect(markup).toContain('game-mark--vrising');
    expect(markup).toContain('game-mark--palworld');
    expect(markup).not.toContain('Not available on Linux');
  });

  it('lists native V Rising servers beside Minecraft', () => {
    const vrising: ManagedServer = {
      ...nativeServer,
      id: 'server-vr',
      name: 'Castle',
      instanceName: 'helix-game-server-vr',
      software: 'V Rising',
      version: 'dedicated',
      kind: 'vrising',
      gamePort: 9_876,
      playersOnline: 0,
      playerCountVerified: false,
      tps: null,
    };
    const markup = render(
      <ServersPage
        data={{ ...data, servers: { data: [nativeServer, vrising], phase: 'ready', error: null } }}
        csrfToken="csrf"
        canManageServers
        canManageBackups
        canManageNetwork
        onSessionExpired={() => undefined}
      />,
    );

    expect(markup).toContain('Survival');
    expect(markup).toContain('Castle');
    expect(markup).toContain('V Rising');
    expect(markup).toContain('3 / 20');
    expect(markup).not.toContain('0 / 20');
  });

  it('offers every currently installable native Minecraft software', () => {
    expect(minecraftCreateSoftwareOptions.map((option) => option.id)).toEqual([
      'paper', 'calcite', 'pumpkin', 'purpur', 'folia', 'leaves', 'fabric', 'neoforge', 'forge', 'quilt', 'pufferfish', 'vanilla',
    ]);
  });

  it('only exposes the marketplace for supported Helix-native software', () => {
    expect(['Paper', 'Purpur', 'Folia', 'Leaves', 'Fabric', 'Forge', 'NeoForge', 'Quilt', 'Pufferfish', 'Calcite'].every(supportsMarketplaceSoftware)).toBe(true);
    expect(['Vanilla', 'AMP'].some(supportsMarketplaceSoftware)).toBe(false);
  });

  it('keeps server inventory visible while disabling mutations for view-only users', () => {
    const readonlyData: DashboardData = {
      ...data,
      servers: { data: [nativeServer], phase: 'ready', error: null },
    };
    const markup = render(<ServersPage data={readonlyData} csrfToken="csrf" canManageServers={false} canManageBackups={false} canManageNetwork={false} onSessionExpired={() => undefined} />);

    expect(markup).toContain('Survival');
    expect(markup).toContain('Open');
    expect(markup).toContain('New server');
    expect(markup).toContain('disabled');
    expect(markup.match(/Requires games\.manage permission/gu)?.length).toBeGreaterThanOrEqual(4);
  });

  it('maps backup controls to the backend capability split', () => {
    expect(canRunBackupMutation('create', true, false)).toBe(true);
    expect(canRunBackupMutation('create', false, true)).toBe(false);
    expect(canRunBackupMutation('restore', false, true)).toBe(true);
    expect(canRunBackupMutation('restore', true, false)).toBe(false);
    expect(canRunBackupMutation('trash', true, true)).toBe(true);
    expect(canRunBackupMutation('undo', true, true)).toBe(true);
    expect(canRunBackupMutation('trash', true, false)).toBe(false);
  });

  it('warns only when servers may use more memory than the machine has', () => {
    const gib = 1024 * 1024 * 1024;
    expect(memoryOvercommit([{ memoryLimitMb: 14_336 }, { memoryLimitMb: 16_384 }], 31 * gib)).toBeNull();
    expect(memoryOvercommit([{ memoryLimitMb: 14_336 }, { memoryLimitMb: 32_768 }], 31 * gib)).toEqual({
      allocatedMb: 47_104,
      hostMb: 31 * 1024,
    });
    expect(memoryOvercommit([{ memoryLimitMb: 99_999 }], null)).toBeNull();
  });

  it('describes AMP lifecycle and native update safety without overclaiming', () => {
    const ampServer: ManagedServer = { ...nativeServer, manager: 'amp_import', executionBackend: 'external' };
    expect(serverActionDescription(ampServer, 'start')).toContain('ask AMP to start');
    expect(serverActionDescription(ampServer, 'restart')).toContain('wait for AMP to report the instance online');
    expect(serverActionDescription(ampServer, 'restart')).not.toContain('Minecraft health check');

    expect(serverActionDescription(nativeServer, 'update')).toContain('restart and health-check Minecraft');
    expect(serverActionDescription({ ...nativeServer, status: 'offline' }, 'update')).toContain('keeping this server stopped');
    expect(serverActionDescription({ ...nativeServer, status: 'offline' }, 'update')).toContain('not automatically health-validated or rolled back');
    expect(serverActionDescription(nativeServer, 'kill')).toContain('SIGKILL');
    expect(serverActionDescription(nativeServer, 'kill')).toContain('when Stop is stuck');
    expect(serverActionDescription(ampServer, 'kill')).toContain('cannot force-kill AMP');
    expect(serverActionDescription(nativeServer, 'backup')).toContain('Players stay connected');
    expect(serverActionDescription({ ...nativeServer, status: 'offline' }, 'backup')).toContain('will stay stopped');
    expect(serverActionDescription({ ...nativeServer, status: 'starting' }, 'backup')).toContain('check the server state');
    expect(serverActionDescription({ ...nativeServer, software: 'calcite' }, 'backup')).toContain('stop Survival briefly');
    const vrising: ManagedServer = { ...nativeServer, kind: 'vrising' };
    expect(serverActionDescription(vrising, 'restart')).toContain('ready marker');
    expect(serverActionDescription(vrising, 'restart')).not.toContain('Minecraft health check');
    expect(serverActionDescription(vrising, 'start')).toContain('ready marker');
  });

  it('treats AMP idle as asleep, with Start instead of Restart', () => {
    const idleAmp: ManagedServer = {
      ...nativeServer,
      name: 'AllTheMons',
      instanceName: 'AllTheMons01',
      status: 'idle',
      panelRunning: true,
      memoryUsedMb: 0,
      memoryLimitMb: 10_240,
      manager: 'amp_import',
      executionBackend: 'external',
    };
    expect(serverWorkloadIsRunning(idleAmp)).toBe(false);
    expect(serverActionDescription(idleAmp, 'start')).toContain('wake');
    expect(serverActionDescription(idleAmp, 'start')).toContain('sleeping');

    const markup = render(
      <ServersPage
        data={{ ...data, servers: { data: [idleAmp], phase: 'ready', error: null } }}
        csrfToken="csrf"
        canManageServers
        canManageBackups
        canManageNetwork
        onSessionExpired={() => undefined}
      />,
    );
    expect(markup).toContain('Idle');
    expect(markup).toContain('Start');
    expect(markup).not.toContain('Restart');
  });

  it('offers native Kill when the container is up, including hung Stop', () => {
    const onlineData: DashboardData = {
      ...data,
      servers: { data: [nativeServer], phase: 'ready', error: null },
    };
    const hung: ManagedServer = { ...nativeServer, status: 'offline', panelRunning: true };
    const hungData: DashboardData = {
      ...data,
      servers: { data: [hung], phase: 'ready', error: null },
    };
    const stopped: ManagedServer = { ...nativeServer, status: 'offline', panelRunning: false };
    const stoppedData: DashboardData = {
      ...data,
      servers: { data: [stopped], phase: 'ready', error: null },
    };
    const ampServer: ManagedServer = {
      ...nativeServer,
      manager: 'amp_import',
      executionBackend: 'external',
    };
    const ampData: DashboardData = {
      ...data,
      servers: { data: [ampServer], phase: 'ready', error: null },
    };

    expect(serverWorkloadIsRunning(nativeServer)).toBe(true);
    expect(serverWorkloadIsRunning(hung)).toBe(true);
    expect(serverWorkloadIsRunning(stopped)).toBe(false);
    expect(serverWorkloadIsRunning(ampServer)).toBe(true);

    const onlineMarkup = render(<ServersPage data={onlineData} csrfToken="csrf" canManageServers canManageBackups canManageNetwork onSessionExpired={() => undefined} />);
    expect(onlineMarkup).toContain('Kill');
    expect(onlineMarkup).toContain('Stop');

    const hungMarkup = render(<ServersPage data={hungData} csrfToken="csrf" canManageServers canManageBackups canManageNetwork onSessionExpired={() => undefined} />);
    expect(hungMarkup).toContain('Kill');
    expect(hungMarkup).toContain('Restart');
    expect(hungMarkup).not.toContain('m8 5 11 7-11 7V5Z');

    const stoppedMarkup = render(<ServersPage data={stoppedData} csrfToken="csrf" canManageServers canManageBackups canManageNetwork onSessionExpired={() => undefined} />);
    expect(stoppedMarkup).toContain('Start');
    expect(stoppedMarkup).toContain('m8 5 11 7-11 7V5Z');
    expect(stoppedMarkup).not.toContain('Kill');

    const ampMarkup = render(<ServersPage data={ampData} csrfToken="csrf" canManageServers canManageBackups canManageNetwork onSessionExpired={() => undefined} />);
    expect(ampMarkup).toContain('Stop');
    expect(ampMarkup).not.toContain('Kill');
  });

  it('builds AMP deep links from the manager port and opaque instance identity', () => {
    const ampServer: ManagedServer = {
      ...nativeServer,
      id: 'amp:a1b2c3d4-1111-4222-8333-123456789abc',
      manager: 'amp_import',
      managerPanelPort: 8_080,
      executionBackend: 'external',
    };
    expect(importedServerPanelUrl(ampServer, '192.0.2.10')).toBe('http://192.0.2.10:8080/instances/a1b2c3d4');
    expect(importedServerPanelUrl(ampServer, 'fd7a:115c:a1e0::1')).toBe('http://[fd7a:115c:a1e0::1]:8080/instances/a1b2c3d4');
    expect(importedServerPanelUrl({ ...ampServer, managerPanelPort: 0 }, '192.0.2.10')).toBeNull();
    expect(importedServerPanelUrl({ ...ampServer, id: 'amp:../../admin' }, '192.0.2.10')).toBeNull();
    expect(importedServerPanelUrl(ampServer, 'host.example/path')).toBeNull();
  });

  it('lists allocated memory steps inside each game bound', () => {
    expect(allocatedMemoryOptions('minecraft', 4096)).toEqual([
      1024, 2048, 4096, 6144, 8192, 12288, 16384, 24576, 32768, 49152, 65536,
    ]);
    expect(allocatedMemoryOptions('vrising', 4096)[0]).toBe(2048);
    expect(allocatedMemoryOptions('valheim', 4096)).not.toContain(24576);
    expect(allocatedMemoryOptions('terraria', 512)[0]).toBe(512);
    expect(allocatedMemoryOptions('palworld', 8192)[0]).toBe(4096);
    expect(allocatedMemoryOptions('palworld', 8192)).toContain(32768);
    expect(allocatedMemoryOptions('minecraft', 3072)).toContain(3072);
  });

  it('tells operators how public Direct Connect still needs the game ports', () => {
    expect(publicInternetHint('minecraft', 25565, null)).toContain('TCP 25565');
    expect(publicInternetHint('terraria', 7777, null)).toContain('TCP 7777');
    expect(publicInternetHint('vrising', 9876, 9877)).toContain('UDP 9876 and 9877');
    expect(publicInternetHint('palworld', 8211, 8212)).toContain('UDP 8211 and 8212');
    expect(publicInternetHint('valheim', 2456, null)).toContain('UDP 2456–2457');
    expect(publicInternetHint('vrising', 9876, 9877, true)).toContain('Host port setup is saved');
    expect(publicInternetHint('minecraft', 25565, null, true)).toContain('does not configure the router');
  });

  it('points Join port conflicts at Settings and names AMP mappings', () => {
    expect(joinErrorOffersPortChange('AMP already has port 25566 claimed')).toBe(true);
    expect(joinErrorOffersPortChange('Leftover AMP router mapping on port 25566. No AMP instance currently lists that port in its files.')).toBe(true);
    expect(joinErrorOffersPortChange('router TCP port 25566 already has a mapping; Helix will not overwrite an unowned router rule')).toBe(true);
    expect(joinErrorOffersPortChange('the router reports CGNAT address 100.64.1.1')).toBe(false);
  });

  it('parses live AMP claims and leftover UPnP forwards for the create help card', () => {
    expect(parseAmpPortClaim('AMP already has port 25566 claimed. Held by Survival01 (game port).')).toEqual({
      port: 25566,
      leftover: false,
    });
    expect(parseAmpPortClaim('Leftover AMP router mapping on port 25566. No AMP instance currently lists that port in its files.')).toEqual({
      port: 25566,
      leftover: true,
    });
    expect(parseAmpPortClaim('game port 25565 is already assigned to another Helix server')).toBeNull();
    const ampServer: ManagedServer = {
      ...nativeServer,
      id: 'amp:a1b2c3d4-1111-4222-8333-123456789abc',
      name: 'Survival01',
      instanceName: 'Survival01',
      manager: 'amp_import',
      managerPanelPort: 8_080,
      executionBackend: 'external',
    };
    expect(ampHelpPanelUrl('Held by Survival01 (game port)', [ampServer], '192.0.2.10')).toBe(
      'http://192.0.2.10:8080/instances/a1b2c3d4',
    );
    expect(ampHelpPanelUrl('AMP already has port 25566 claimed', [ampServer], '192.0.2.10')).toBe(
      'http://192.0.2.10:8080',
    );
  });

  it('shows a native TPS sample on the list and an em dash when it is missing', () => {
    const onlineData: DashboardData = {
      ...data,
      servers: { data: [nativeServer], phase: 'ready', error: null },
    };
    const missingData: DashboardData = {
      ...data,
      servers: { data: [{ ...nativeServer, tps: null }], phase: 'ready', error: null },
    };
    const onlineMarkup = render(<ServersPage data={onlineData} csrfToken="csrf" canManageServers canManageBackups canManageNetwork onSessionExpired={() => undefined} />);
    const missingMarkup = render(<ServersPage data={missingData} csrfToken="csrf" canManageServers canManageBackups canManageNetwork onSessionExpired={() => undefined} />);

    expect(onlineMarkup).toContain('20.0');
    expect(missingMarkup).toContain('TPS');
    expect(missingMarkup).not.toContain('20.0');
  });

  it('offers Forget here for a hidden AMP connection without claiming AMP deletion', () => {
    const ampId = 'amp:71b629b7-5861-47b8-907b-acde40dadc9e';
    const store = new Map<string, string>([
      ['helix.servers.hidden-imports', JSON.stringify([ampId])],
    ]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    });
    const ampServer: ManagedServer = {
      ...nativeServer,
      id: ampId,
      name: 'AllTheMons',
      manager: 'amp_import',
      executionBackend: 'external',
    };
    const markup = render(
      <ServersPage
        data={{ ...data, servers: { data: [ampServer], phase: 'ready', error: null } }}
        csrfToken="csrf"
        canManageServers
        canManageBackups
        canManageNetwork
        onSessionExpired={() => undefined}
      />,
    );
    expect(markup).toContain('Removed and hidden');
    expect(markup).toContain('Hidden AMP connection');
    expect(markup).toContain('Forget here');
    expect(markup).toContain('Show again');
    expect(markup).not.toContain('Delete forever');
  });
});

describe('server copies', () => {
  it('never calls snapshots or equal versions older', async () => {
    const { minecraftVersionIsOlder } = await import('./servers');
    expect(minecraftVersionIsOlder('1.21.4', '1.21.8')).toBe(true);
    expect(minecraftVersionIsOlder('1.21.8', '26.2')).toBe(true);
    expect(minecraftVersionIsOlder('1.21.8', '1.21.8')).toBe(false);
    expect(minecraftVersionIsOlder('26.2', '1.21.10')).toBe(false);
    expect(minecraftVersionIsOlder('25w14a', '1.21.8')).toBe(false);
  });

  it('summarises the address, add-on ports, and the AMP follow-up', async () => {
    const { migrateResultLines } = await import('./servers');
    const same = migrateResultLines({
      game_port: 25565,
      port_allocated_automatically: false,
      extra_ports: [{ port: 24454, protocol: 'udp', label: 'Simple Voice Chat' }],
      extra_ports_skipped: [{ port: 8100, protocol: 'tcp', label: 'BlueMap', reason: 'port 8100 is in use' }],
    }, true);
    expect(same[0]).toContain('same address');
    expect(same).toContain('Also opened: Simple Voice Chat 24454.');
    expect(same.join(' ')).toContain('Not opened: BlueMap 8100 (port 8100 is in use)');
    expect(same.at(-1)).toContain('turn off autostart');
    const moved = migrateResultLines({ game_port: 25570, port_allocated_automatically: true }, false);
    expect(moved[0]).toContain('new port');
    expect(moved.at(-1)).toContain('Leave the old AMP instance stopped');
  });
});

describe('memory labels', () => {
  it('rounds panel sizes instead of printing long fractions', async () => {
    const { formatMemoryGiB } = await import('./servers');
    expect(formatMemoryGiB(4_096)).toBe('4 GiB');
    expect(formatMemoryGiB(4_000)).toBe('3.9 GiB');
    expect(formatMemoryGiB(12_000)).toBe('11.7 GiB');
    expect(formatMemoryGiB(512)).toBe('512 MiB');
  });
});

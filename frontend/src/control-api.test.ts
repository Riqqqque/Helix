import { afterEach, describe, expect, it, vi } from 'vitest';
import { previewWarning, upgradeOptions, versionChoice } from './minecraft-versions';
import {
  getMinecraftPortPolicy,
  saveMinecraftPortPolicy,
  saveVRisingPortPolicy,
} from './port-policy-api';
import {
  getMinecraftVersions,
  getDirectory,
  getServerBackups,
  getServerDetail,
  parseDirectoryListing,
  parseHostInventory,
  parseMinecraftSettingsSaveResult,
  parseServers,
  parseBackupCatalog,
  parsePendingChanges,
  restoreTrashedServerBackup,
  runServerAction,
  setNativeMemory,
  setNativeCpu,
  setNativeBrowserListing,
  setNativeStartOnBoot,
  setServerNetworkExposure,
  saveServerSettings,
  trashServerBackup,
  getTrashedNativeServers,
  type MinecraftSettings,
} from './control-api';
import { purgeTrashedNativeServer } from './native-server-trash-api';

afterEach(() => vi.unstubAllGlobals());

describe('staged changes and the trash window', () => {
  it('parses staged changes and rejects unknown kinds', () => {
    expect(parsePendingChanges({
      changes: [{ path: 'plugins/A.jar', kind: 'write', size: 10, replaces_existing: true, staged_at_unix_ms: 5, revision: 'pending:x' }],
      count: 1,
      total_bytes: 10,
    })).toEqual([{ path: 'plugins/A.jar', kind: 'write', sizeBytes: 10, replacesExisting: true, stagedAtUnixMs: 5 }]);
    expect(() => parsePendingChanges({ changes: [{ path: 'a', kind: 'move', size: 0, replaces_existing: false, staged_at_unix_ms: 1 }] })).toThrow();
  });

  it('keeps each archive format independent of the current compression choice', () => {
    const entry = { id: '1787799939240', size_bytes: 128, created_at_unix_ms: 1787799939240, definition_present: true };
    const raw = {
      instance_id: 'helix:a', backups: [entry, { ...entry, id: '1787799939241', compression: 'zstd' }],
      trash: [], trash_policy: { note: 'Kept until deleted.' },
      policy: { keep_count: 0, keep_days: 0, note: 'Keep all', compression: 'zstd', zstd_available: true },
    };
    const catalog = parseBackupCatalog(raw);
    expect(catalog.backups.map(row => row.compression)).toEqual(['gzip', 'zstd']);
    expect(catalog.policy).toMatchObject({ compression: 'zstd', zstdAvailable: true });
    expect(parseBackupCatalog({ ...raw, policy: null }).policy).toMatchObject({ compression: 'gzip', zstdAvailable: false });
    expect(() => parseBackupCatalog({ ...raw, policy: { ...raw.policy, compression: 'xz' } })).toThrow();
  });

  it('reads the trash window, falling back for older brokers', () => {
    const base = { instance_id: 'helix:a', backups: [], trash: [], policy: null };
    const current = parseBackupCatalog({
      ...base,
      trash_policy: { note: 'Helix empties deleted backups from the trash after 7 days.', purge_after_days: 7, server_setting: null, host_default_days: 7 },
    });
    expect(current.trashPolicy).toEqual({
      note: 'Helix empties deleted backups from the trash after 7 days.',
      purgeAfterDays: 7,
      serverSetting: null,
      hostDefaultDays: 7,
    });
    const older = parseBackupCatalog({ ...base, trash_policy: { note: 'Kept until deleted.' } });
    expect(older.trashPolicy.purgeAfterDays).toBe(0);
  });
});

describe('file manager API', () => {
  const listing = {
    path: '/HDD10tb1',
    parent: '/',
    writable: true,
    omitted_entries: 0,
    total_entries: 76,
    next_cursor: 'movie 050.mkv',
    has_more: true,
    page_limit: 50,
    entries: [{
      name: 'movie 001.mkv',
      path: '/HDD10tb1/movie 001.mkv',
      kind: 'file',
      size_bytes: 8_589_934_592,
      modified_unix_ms: 1_800_000_000_000,
      permissions: '0660',
      owner_uid: 1000,
      owner_gid: 1000,
      writable: true,
      restricted: false,
      symlink_target: null,
    }],
  };

  it('parses bounded cursor pagination and rejects contradictory cursors', () => {
    expect(parseDirectoryListing(listing)).toMatchObject({
      totalEntries: 76,
      nextCursor: 'movie 050.mkv',
      hasMore: true,
      pageLimit: 50,
    });
    expect(() => parseDirectoryListing({ ...listing, has_more: false })).toThrow(/pagination/i);
    expect(() => parseDirectoryListing({ ...listing, entries: Array(51).fill(listing.entries[0]) })).toThrow();
  });

  it('sends paths, cursors, and page sizes as encoded query parameters', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(listing), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await getDirectory('/HDD10tb1/TV & Movies', 'csrf', 'movie 050.mkv', 50);

    const [path] = fetchMock.mock.calls[0] as [string, RequestInit];
    const url = new URL(path, 'http://helix.local');
    expect(url.pathname).toBe('/api/v1/files');
    expect(url.searchParams.get('path')).toBe('/HDD10tb1/TV & Movies');
    expect(url.searchParams.get('cursor')).toBe('movie 050.mkv');
    expect(url.searchParams.get('limit')).toBe('50');
  });
});

describe('Minecraft version catalog', () => {
  it('displays both Pumpkin client versions and excludes older releases', () => {
    const versions = ['0.3.0+26.4-26.70', '0.2.2+26.3-26.60', '0.2.1+26.3-26.51'];
    const catalog = { software: 'pumpkin' as const, versions, allowsLatest: true, latestVersion: '0.3.0+26.4-26.70' };
    expect(versionChoice(catalog, catalog.latestVersion)).toBe('0.3.0 · Java 26.4 · Bedrock 26.70');
    expect(upgradeOptions(catalog, '26.3', '0.2.2+26.3-26.60').versions).toEqual([catalog.latestVersion]);
    expect(upgradeOptions(catalog, '26.4', catalog.latestVersion).versions).toEqual([]);
  });

  it('offers preview loaders explicitly without proposing a beta or a downgrade', async () => {
    const catalog = {
      schema_version: 1, software: 'neo_forge', allows_latest: true,
      latest_version: '26.3', versions: ['26.4.1', '26.3', '1.21.1'],
      loader_builds: [
        { version: '26.4.1', loader: '26.4.1.3-beta', preview: true },
        { version: '26.3', loader: '26.3.0.119', preview: false },
        { version: '1.21.1', loader: '21.1.265', preview: false },
      ],
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(catalog)))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...catalog, latest_version: '26.4.1' })));
    vi.stubGlobal('fetch', fetchMock);
    const result = await getMinecraftVersions('neoforge', 'csrf');
    expect(result.software).toBe('neoforge');
    expect(versionChoice(result, '26.4.1')).toContain('26.4.1.3-beta');
    expect(previewWarning(result, '26.4.1')).toContain('beta');
    expect(previewWarning(result, '26.3')).toBeNull();
    expect(upgradeOptions(result, '1.21.1').selected).toBe('26.3');
    expect(upgradeOptions(result, '26.3')).toEqual({ versions: ['26.4.1'], selected: '' });
    expect(upgradeOptions(result, '26.4.1')).toEqual({ versions: [], selected: '' });
    await expect(getMinecraftVersions('neoforge', 'csrf')).rejects.toThrow(/inconsistent/);
  });

  it('loads published releases for the selected software', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      schema_version: 1,
      software: 'paper',
      allows_latest: true,
      latest_version: '1.21.8',
      versions: ['1.21.8', '1.21.7', '1.21.4'],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(getMinecraftVersions('paper', 'csrf')).resolves.toEqual({
      software: 'paper',
      allowsLatest: true,
      latestVersion: '1.21.8',
      versions: ['1.21.8', '1.21.7', '1.21.4'],
    });
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]), 'http://helix.local');
    expect(url.pathname).toBe('/api/v1/servers/minecraft/versions');
    expect(url.searchParams.get('software')).toBe('paper');
  });

  it('keeps custom JAR catalogs from advertising latest', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      schema_version: 1,
      software: 'custom',
      allows_latest: false,
      latest_version: '1.21.8',
      versions: ['1.21.8'],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(getMinecraftVersions('custom', 'csrf')).resolves.toMatchObject({
      software: 'custom',
      allowsLatest: false,
      latestVersion: '1.21.8',
    });
  });
});

const settings: MinecraftSettings = {
  expectedRevision: 'a'.repeat(64),
  motd: 'Survival',
  gameMode: 'survival',
  difficulty: 'hard',
  maxPlayers: 20,
  viewDistance: 12,
  simulationDistance: 8,
  playerIdleTimeout: 15,
  onlineMode: true,
  pvp: true,
  allowFlight: false,
  whiteList: true,
  enforceWhiteList: true,
  spawnProtection: 8,
  gamePort: 25565,
  memoryMb: 4096,
  restartBehavior: {
    activation: 'server_restart',
    restartRequiredFields: [
      'motd', 'game_mode', 'difficulty', 'max_players', 'view_distance',
      'simulation_distance', 'player_idle_timeout', 'online_mode', 'pvp',
      'allow_flight', 'white_list', 'enforce_white_list', 'spawn_protection',
      'game_port',
    ],
    message: 'Changes saved here take effect the next time Minecraft starts.',
  },
};

function wireSettings(value = settings): Record<string, unknown> {
  return {
    expected_revision: value.expectedRevision,
    motd: value.motd,
    game_mode: value.gameMode,
    difficulty: value.difficulty,
    max_players: value.maxPlayers,
    view_distance: value.viewDistance,
    simulation_distance: value.simulationDistance,
    player_idle_timeout: value.playerIdleTimeout,
    online_mode: value.onlineMode,
    pvp: value.pvp,
    allow_flight: value.allowFlight,
    white_list: value.whiteList,
    enforce_white_list: value.enforceWhiteList,
    spawn_protection: value.spawnProtection,
    game_port: value.gamePort,
    memory_mb: value.memoryMb,
    restart_behavior: {
      activation: value.restartBehavior.activation,
      restart_required_fields: value.restartBehavior.restartRequiredFields,
      message: value.restartBehavior.message,
    },
  };
}

describe('native server API', () => {
  it('reads and writes bounded Minecraft port pools and the exposure toggle', async () => {
    const response = {
      schema_version: 1,
      policy: {
        game: 'minecraft',
        ranges: [{ start: 25565, end: 25574 }],
        ports: [25600],
        auto_forward_on_create: true,
      },
      capacity: 11,
      assigned_ports: [25565],
      amp_claimed_ports: [25566],
      available_count: 10,
      next_available_port: 25600,
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(response), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(response), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ enabled: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(getMinecraftPortPolicy('csrf')).resolves.toMatchObject({
      nextAvailablePort: 25600,
      autoForwardOnCreate: true,
      availableCount: 10,
      ampClaimedPorts: [25566],
    });
    await saveMinecraftPortPolicy({
      ranges: [{ start: 25565, end: 25574 }],
      ports: [25600],
      autoForwardOnCreate: true,
    }, 'csrf');
    await setServerNetworkExposure('helix:server-id', true, 'csrf');

    const [, policyRequest] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(policyRequest.method).toBe('PUT');
    expect(JSON.parse(String(policyRequest.body))).toEqual({
      game: 'minecraft',
      ranges: [{ start: 25565, end: 25574 }],
      ports: [25600],
      auto_forward_on_create: true,
    });
    const [exposurePath, exposureRequest] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(exposurePath).toContain('helix%3Aserver-id/network');
    expect(JSON.parse(String(exposureRequest.body))).toEqual({ enabled: true });
  });

  it('never enables UPnP auto-forward when saving the V Rising pool', async () => {
    const response = {
      schema_version: 1,
      policy: {
        game: 'vrising',
        ranges: [{ start: 9876, end: 9910 }],
        ports: [],
        auto_forward_on_create: false,
      },
      capacity: 35,
      assigned_ports: [],
      amp_claimed_ports: [],
      available_count: 35,
      next_available_port: 9876,
    };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(response), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await saveVRisingPortPolicy({
      ranges: [{ start: 9876, end: 9910 }],
      ports: [],
      autoForwardOnCreate: true,
    }, 'csrf');

    const [, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(request.body))).toEqual({
      game: 'vrising',
      ranges: [{ start: 9876, end: 9910 }],
      ports: [],
      auto_forward_on_create: false,
    });
  });

  it('updates native start-on-boot without starting the server now', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ enabled: false }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(setNativeStartOnBoot('helix:server-id', false, 'csrf')).resolves.toEqual({ enabled: false });
    const [path, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(path).toContain('helix%3Aserver-id/start-on-boot');
    expect(request.method).toBe('PUT');
    expect(JSON.parse(String(request.body))).toEqual({ enabled: false });
  });

  it('updates native allocated memory without inventing a restart', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        changed: true,
        memory_mb: 8192,
        container_republished: true,
      }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(setNativeMemory('helix:server-id', 8192, 'csrf')).resolves.toEqual({
      changed: true,
      memoryMb: 8192,
      containerRepublished: true,
    });
    const [path, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(path).toContain('helix%3Aserver-id/memory');
    expect(request.method).toBe('PUT');
    expect(JSON.parse(String(request.body))).toEqual({ memory_mb: 8192 });
  });

  it('updates native CPU cap and V Rising listing', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        changed: true,
        cpu_millis: 2000,
        container_republished: true,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        list_on_browser: true,
        restart_required: true,
      }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(setNativeCpu('helix:server-id', 2000, 'csrf')).resolves.toEqual({
      changed: true,
      cpuMillis: 2000,
      containerRepublished: true,
    });
    await expect(setNativeBrowserListing('helix:server-id', true, 'csrf')).resolves.toEqual({
      listOnBrowser: true,
      restartRequired: true,
    });
    const [cpuPath, cpuRequest] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(cpuPath).toContain('helix%3Aserver-id/cpu');
    expect(JSON.parse(String(cpuRequest.body))).toEqual({ cpu_millis: 2000 });
    const [listingPath, listingRequest] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(listingPath).toContain('helix%3Aserver-id/browser-listing');
    expect(JSON.parse(String(listingRequest.body))).toEqual({ list_on_browser: true });
  });

  it('parses a background action job without waiting for the work', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ job_id: 'ccf645d5-7896-4659-bc71-6f177efb589d' }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(runServerAction('helix:server-id', 'backup', 'csrf')).resolves.toEqual({
      jobId: 'ccf645d5-7896-4659-bc71-6f177efb589d',
    });
    const [path, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(path).toContain('helix%3Aserver-id/actions');
    expect(request.method).toBe('POST');
  });

  it('posts kill as its own typed server action', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ job_id: '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0' }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(runServerAction('helix:server-id', 'kill', 'csrf')).resolves.toEqual({
      jobId: '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0',
    });
    const [, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(request.body))).toEqual({ action: 'kill' });
  });

  it('sends the guarded settings revision and parses the committed version', async () => {
    const committed = { ...settings, expectedRevision: 'b'.repeat(64) };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ changed: true, restart_required: true, changed_fields: ['motd'], settings: wireSettings(committed) }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(saveServerSettings('helix:server-id', settings, 'csrf')).resolves.toEqual({
      changed: true,
      restartRequired: true,
      changedFields: ['motd'],
      settings: committed,
      containerRepublished: false,
      exposureNote: null,
      exposureWarning: null,
    });
    const [, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(request.body))).toMatchObject({
      expected_revision: 'a'.repeat(64),
      max_players: 20,
      enforce_white_list: true,
      game_port: 25565,
      memory_mb: 4096,
    });
  });

  it('preserves the backend no-op signal without inventing a restart', () => {
    expect(parseMinecraftSettingsSaveResult({
      changed: false,
      restart_required: false,
      changed_fields: [],
      settings: wireSettings(),
    })).toEqual({
      changed: false,
      restartRequired: false,
      changedFields: [],
      settings,
      containerRepublished: false,
      exposureNote: null,
      exposureWarning: null,
    });
  });

  it('parses recoverable backup trash and uses only opaque IDs for delete and undo', async () => {
    const trashId = '019d1234-5678-4abc-8def-123456789abc';
    const catalog = {
      instance_id: 'helix:server-id',
      backups: [{ id: '1787800010959', created_at_unix_ms: 1787800010959, size_bytes: 512, definition_present: true }],
      trash: [{
        trash_id: trashId,
        backup_id: '1787799939239',
        trashed_at_unix_ms: 1787800020000,
        undo_available: true,
        undo_expires_at_unix_ms: null,
        purge_eligible_at_unix_ms: 1790392020000,
        automatic_purge_enabled: false,
        size_bytes: 256,
        definition_present: true,
        path: '/must/not/reach/the/ui',
      }],
      trash_policy: {
        purge_after_days: 30,
        automatic_purge_enabled: false,
        note: 'Deleted backups stay recoverable until an explicit purge is requested.',
      },
    };
    const trashed = {
      instance_id: 'helix:server-id', backup_id: '1787800010959', trash_id: trashId,
      trashed_at_unix_ms: 1787800020000, undo_available: true,
      undo_expires_at_unix_ms: null, purge_eligible_at_unix_ms: 1790392020000,
      automatic_purge_enabled: false,
    };
    const restored = {
      instance_id: 'helix:server-id', backup_id: '1787800010959', trash_id: trashId,
      restored_at_unix_ms: 1787800030000, cleanup_pending: false,
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(catalog), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(trashed), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(restored), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const parsed = await getServerBackups('helix:server-id', 'csrf');
    expect(parsed.trash[0]).not.toHaveProperty('path');
    expect(parsed.trashPolicy.note).toContain('recoverable');
    await trashServerBackup('helix:server-id', '1787800010959', 'csrf');
    await restoreTrashedServerBackup('helix:server-id', trashId, 'csrf');

    const [deletePath, deleteRequest] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(deletePath).toContain('/backups/1787800010959');
    expect(deletePath).not.toContain('/must/');
    expect(deleteRequest.method).toBe('DELETE');
    expect(deleteRequest.body).toBe('{}');
    const deleteHeaders = new Headers(deleteRequest.headers);
    expect(deleteHeaders.get('Content-Type')).toBe('application/json');
    expect(deleteHeaders.get('X-Helix-CSRF')).toBe('csrf');
    const [undoPath, undoRequest] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(undoPath).toContain(`/trash/${trashId}/restore`);
    expect(undoRequest.method).toBe('POST');
  });

  it('lists removed native servers and permanently deletes with a typed name', async () => {
    const trashId = '8953dc16-3891-42bf-802f-711b3ba2965a';
    const catalog = {
      schema_version: 1,
      servers: [{
        trash_id: trashId,
        instance_id: 'helix:6f55caa9-1264-4baf-8335-d3f31a704614',
        name: 'Survival',
        software: 'Paper',
        minecraft_version: '1.21.8',
        game_port: 25565,
        trashed_at_unix_ms: 1787800020000,
        data_present: true,
        backups_preserved: true,
      }],
      policy: {
        recoverable: true,
        automatic_purge: false,
        note: 'Removed native servers stay in protected recovery storage until you delete them forever.',
      },
    };
    const purged = {
      instance_id: 'helix:6f55caa9-1264-4baf-8335-d3f31a704614',
      trash_id: trashId,
      purged: true,
      purged_at_unix_ms: 1787800030000,
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(catalog), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(purged), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const parsed = await getTrashedNativeServers('csrf');
    expect(parsed.servers[0]?.trashId).toBe(trashId);
    expect(parsed.policy.automaticPurge).toBe(false);
    await purgeTrashedNativeServer(trashId, 'Survival', 'csrf');

    const [purgePath, purgeRequest] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(purgePath).toBe(`/api/v1/servers/removed/${trashId}`);
    expect(purgeRequest.method).toBe('DELETE');
    expect(purgeRequest.body).toBe(JSON.stringify({ confirmation_name: 'Survival' }));
    const purgeHeaders = new Headers(purgeRequest.headers);
    expect(purgeHeaders.get('Content-Type')).toBe('application/json');
    expect(purgeHeaders.get('X-Helix-CSRF')).toBe('csrf');
  });

  it('rejects malformed detail status instead of rendering invented state', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 'mystery' }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(getServerDetail('helix:server-id', 'csrf')).rejects.toThrow();
  });

  it('parses installed modpack provenance used by safe update checks', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        id: 'helix:server-id',
        name: 'All the Mods',
        instance_name: 'all-the-mods-server-id',
        kind: 'minecraft',
        software: 'NeoForge',
        minecraft_version: '1.21.1',
        build: '21.1.249',
        java_version: 21,
        runtime_image: 'eclipse-temurin@sha256:' + 'a'.repeat(64),
        artifact_sha256: 'b'.repeat(64),
        memory_limit_mb: 8192,
        cpu_limit_millis: 0,
        game_port: 25567,
        query_port: null,
        start_on_boot: false,
        created_at_unix_ms: 1_788_500_000_000,
        data_path: '/srv/helix/instances/server-id',
        disk_bytes: 1_200_000_000,
        status: 'online',
        players_online: 0,
        max_players: 20,
        cpu_percent: 4.2,
        memory_used_mb: 6400,
        tps: 20,
        container_state: {},
        settings: wireSettings(),
        console_history: {
          persistent: true,
          retention_bytes: 67_108_864,
          retention_files: 8,
          scope: 'per_server',
        },
        capabilities: ['console', 'backups', 'advanced'],
        browser_listing: null,
        modpack: {
          schema_version: 1,
          provider: 'curseforge',
          project_id: '925200',
          project_title: 'All the Mods 10',
          version_id: '8764211',
          version_name: 'ATM10 8.1',
          version_number: '8.1',
          minecraft_version: '1.21.1',
          loader: 'neoforge',
          loader_version: '21.1.249',
        },
      }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(getServerDetail('helix:server-id', 'csrf')).resolves.toMatchObject({
      modpack: {
        provider: 'curseforge',
        projectId: '925200',
        versionId: '8764211',
        loaderVersion: '21.1.249',
      },
    });
  });
});

describe('server list API', () => {
  const server = {
    id: 'amp:71b629b7-5861-47b8-907b-acde40dadc9e',
    name: 'AllTheMons',
    instance_name: 'AllTheMons01',
    kind: 'imported',
    software: 'Paper',
    version: '1.21.8',
    status: 'idle',
    panel_running: true,
    start_on_boot: true,
    players_online: 0,
    player_count_verified: true,
    max_players: 10,
    cpu_percent: 0,
    memory_used_mb: 0,
    memory_limit_mb: 10_240,
    tps: null,
    manager_panel_port: 8080,
    panel_port: 8081,
    game_port: 25565,
    path: '/home/amp/.ampdata/instances/AllTheMons01',
    warnings: [],
    manager: 'amp_import',
    execution_backend: 'external',
    appearance: { kind: 'default', revision: 0 },
  };

  it('accepts AMP idle and other lifecycle statuses', () => {
    const parsed = parseServers([server]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      name: 'AllTheMons',
      status: 'idle',
      panelRunning: true,
      memoryUsedMb: 0,
      memoryLimitMb: 10_240,
      playerCountVerified: true,
    });
    expect(() => {
      const rest: Record<string, unknown> = { ...server };
      delete rest.player_count_verified;
      parseServers([rest]);
    }).toThrow(/player_count_verified/i);
    const starting = parseServers([{ ...server, status: 'starting' }]);
    expect(starting[0]?.status).toBe('starting');
    const failed = parseServers([{ ...server, status: 'failed' }]);
    expect(failed[0]?.status).toBe('failed');
    expect(() => parseServers([{ ...server, status: 'mystery' }])).toThrow(/status/i);
  });
});

describe('host inventory', () => {
  it('reads process count separately from kernel thread count', () => {
    const parsed = parseHostInventory({
      disks: [],
      mounts: [],
      interfaces: [],
      routes: [],
      listeners: [],
      services: [],
      processes: [],
      load_average: [0.4, 0.7, 0.6],
      process_count: 490,
      thread_count: 2261,
      cpu_model: 'AMD Ryzen',
      collected_at_unix_ms: 1,
    });
    expect(parsed.processCount).toBe(490);
    expect(parsed.threadCount).toBe(2261);
    expect(() => parseHostInventory({
      disks: [],
      mounts: [],
      interfaces: [],
      routes: [],
      listeners: [],
      services: [],
      processes: [],
      load_average: [0.4, 0.7, 0.6],
      process_count: 2261,
      cpu_model: 'AMD Ryzen',
      collected_at_unix_ms: 1,
    })).toThrow(/thread_count/i);
  });
});

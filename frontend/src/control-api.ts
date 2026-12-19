import {
  ApiError,
  expectArray,
  expectNumber,
  expectRecord,
  expectString,
  requestJson,
} from './api';
import { parseServerAppearance, type ServerAppearance } from './server-appearance-api';
import { parseModpackIconUrl } from './server-icon-source';
import type { ValheimSettings } from './valheim-api';

export interface HostInventory {
  disks: BlockDevice[];
  mounts: MountInfo[];
  interfaces: InterfaceInfo[];
  routes: RouteInfo[];
  listeners: ListenerInfo[];
  services: ServiceInfo[];
  processes: ProcessInfo[];
  loadAverage: [number, number, number];
  processCount: number;
  threadCount: number;
  cpuModel: string | null;
  collectedAtUnixMs: number;
}

export interface BlockDevice {
  name: string;
  path: string | null;
  parent: string | null;
  deviceType: string;
  sizeBytes: number;
  fileSystem: string | null;
  label: string | null;
  mountPoints: string[];
  model: string | null;
  serial: string | null;
  transport: string | null;
  rotational: boolean;
  readOnly: boolean;
  hotplug: boolean;
}

export interface MountInfo {
  target: string;
  source: string;
  fileSystem: string;
  sizeBytes: number;
  usedBytes: number;
  availableBytes: number;
  usePercent: number;
  readOnly: boolean;
}

export interface InterfaceInfo {
  name: string;
  state: string;
  mac: string | null;
  mtu: number;
  addresses: Array<{
    family: string;
    address: string;
    prefixLength: number;
    scope: string;
  }>;
  receivedBytes: number;
  transmittedBytes: number;
  receivedPackets: number;
  transmittedPackets: number;
  receivedErrors: number;
  transmittedErrors: number;
}

export interface RouteInfo {
  destination: string;
  gateway: string | null;
  interface: string | null;
  source: string | null;
  protocol: string | null;
  metric: number | null;
  linkDown: boolean;
}

export interface ListenerInfo {
  protocol: string;
  address: string;
  port: number;
  process: string | null;
}

export interface ServiceInfo {
  unit: string;
  active: string;
  state: string;
  description: string;
}

export interface ProcessInfo {
  pid: number;
  user: string;
  name: string;
  cpuPercent: number;
  residentBytes: number;
  uptimeSeconds: number;
}

export type FileKind = 'directory' | 'file' | 'symlink' | 'other';

export interface FileEntry {
  name: string;
  path: string;
  kind: FileKind;
  sizeBytes: number;
  modifiedUnixMs: number | null;
  permissions: string;
  ownerUid: number;
  ownerGid: number;
  writable: boolean;
  restricted: boolean;
  symlinkTarget: string | null;
}

export interface DirectoryListing {
  path: string;
  parent: string | null;
  writable: boolean;
  entries: FileEntry[];
  omittedEntries: number;
  totalEntries: number;
  nextCursor: string | null;
  hasMore: boolean;
  pageLimit: number;
}

export interface TextFile {
  path: string;
  content: string;
  sizeBytes: number;
  modifiedUnixMs: number | null;
}

export type ServerStatus =
  | 'online'
  | 'idle'
  | 'starting'
  | 'stopping'
  | 'updating'
  | 'offline'
  | 'manager_stopped'
  | 'failed';

const SERVER_STATUSES: readonly ServerStatus[] = [
  'online',
  'idle',
  'starting',
  'stopping',
  'updating',
  'offline',
  'manager_stopped',
  'failed',
];

/** `manager_stopped` means the AMP panel is down for AMP servers, but simply
 *  a stopped container for Helix-managed servers. */
export function serverStatusLabel(status: ServerStatus, manager?: string): string {
  switch (status) {
    case 'online':
      return 'Online';
    case 'idle':
      return 'Idle';
    case 'starting':
      return 'Starting';
    case 'stopping':
      return 'Stopping';
    case 'updating':
      return 'Updating';
    case 'offline':
      return 'Offline';
    case 'manager_stopped':
      return manager === 'helix' ? 'Stopped' : 'AMP stopped';
    case 'failed':
      return 'Failed';
  }
}

export function serverStatusTone(status: ServerStatus): 'good' | 'warning' | 'idle' {
  if (status === 'online') return 'good';
  if (status === 'starting' || status === 'stopping' || status === 'updating' || status === 'failed') {
    return 'warning';
  }
  return 'idle';
}

export function serverIsLive(status: ServerStatus): boolean {
  return status === 'online';
}

export function serverShowsRuntimeStats(status: ServerStatus): boolean {
  return status === 'online' || status === 'idle';
}

export function serverPrimaryLifecycleAction(server: ManagedServer): 'start' | 'restart' | null {
  if (server.status === 'starting' || server.status === 'stopping' || server.status === 'updating') {
    return null;
  }
  if (server.manager === 'amp_import') {
    return server.status === 'online' ? 'restart' : 'start';
  }
  if (server.panelRunning || server.status === 'online') return 'restart';
  return 'start';
}

export function serverStatusSummary(
  status: ServerStatus,
  playersOnline: number,
  maxPlayers: number,
  playerCountVerified = true,
  manager?: string,
): string {
  if (status === 'online') {
    if (!playerCountVerified) return 'Online';
    return `${playersOnline}/${maxPlayers} players`;
  }
  return serverStatusLabel(status, manager);
}

export function serverPlayerHeadline(server: Pick<ManagedServer, 'status' | 'playersOnline' | 'maxPlayers' | 'playerCountVerified'>): string {
  if (!serverIsLive(server.status) || !server.playerCountVerified) return '—';
  return `${server.playersOnline} / ${server.maxPlayers}`;
}

export function serverReportsTps(server: Pick<ManagedServer, 'kind'>): boolean {
  return server.kind === 'minecraft' || server.kind === 'imported';
}

export type ManagedGameKind =
  | 'satisfactory'
  | 'project_zomboid'
  | 'seven_days_to_die'
  | 'rust'
  | 'sons_of_the_forest'
  | 'factorio'
  | 'dont_starve_together'
  | 'vintage_story'
  | 'hytale';

export const MANAGED_GAME_KINDS: ReadonlyArray<ManagedGameKind> = [
  'satisfactory',
  'project_zomboid',
  'seven_days_to_die',
  'rust',
  'sons_of_the_forest',
  'factorio',
  'dont_starve_together',
  'vintage_story',
  'hytale',
];

export function isManagedGameKind(value: string): value is ManagedGameKind {
  return (MANAGED_GAME_KINDS as ReadonlyArray<string>).includes(value);
}

export type ServerKind = 'minecraft' | 'vrising' | 'valheim' | 'terraria' | 'palworld' | ManagedGameKind | 'imported';

export interface ManagedServer {
  id: string;
  name: string;
  instanceName: string;
  kind: ServerKind;
  software: string;
  version: string;
  status: ServerStatus;
  panelRunning: boolean;
  startOnBoot: boolean;
  playersOnline: number;
  playerCountVerified: boolean;
  maxPlayers: number;
  cpuPercent: number;
  memoryUsedMb: number;
  memoryLimitMb: number;
  tps: number | null;
  managerPanelPort: number;
  panelPort: number;
  gamePort: number | null;
  path: string;
  warnings: string[];
  manager: 'helix' | 'amp_import';
  executionBackend: 'docker' | 'external';
  appearance: ServerAppearance;
  modpackIconUrl?: string | null;
}

export type ServerAction = 'start' | 'stop' | 'restart' | 'kill' | 'update' | 'backup';
export type MinecraftSoftware = 'custom' | 'vanilla' | 'paper' | 'purpur' | 'folia' | 'leaves' | 'fabric' | 'neoforge' | 'forge' | 'quilt' | 'pumpkin' | 'calcite' | 'pufferfish';

export interface MinecraftCreateInput {
  pumpkin_bedrock_port?: number;
  name: string;
  software: MinecraftSoftware;
  version: string;
  memory_mb: number;
  cpu_millis?: number;
  max_players: number;
  game_port?: number;
  network_exposure: 'private' | 'public' | 'loopback';
  level_seed?: string;
  online_mode?: boolean;
  benchmark_minutes?: number;
  start_on_boot: boolean;
  eula_accepted: boolean;
  custom_jar?: {
    source_path: string;
    java_version: 17 | 21 | 25;
  };
}

export interface GamePortRange {
  start: number;
  end: number;
}

export interface GamePortPolicy {
  ranges: GamePortRange[];
  ports: number[];
  autoForwardOnCreate: boolean;
  capacity: number;
  assignedPorts: number[];
  ampClaimedPorts: number[];
  availableCount: number;
  nextAvailablePort: number | null;
}

export interface BrokerJob {
  id: string;
  kind: string;
  status: 'queued' | 'running' | 'complete' | 'failed';
  stage: string;
  progressPercent: number;
  createdAtUnixMs: number;
  updatedAtUnixMs: number;
  result: unknown;
  error: string | null;
}

export type NativeServerStatus = 'online' | 'starting' | 'stopped';
export type MinecraftGameMode = 'survival' | 'creative' | 'adventure' | 'spectator';
export type MinecraftDifficulty = 'peaceful' | 'easy' | 'normal' | 'hard';
export type MinecraftSettingField =
  | 'motd'
  | 'game_mode'
  | 'difficulty'
  | 'max_players'
  | 'view_distance'
  | 'simulation_distance'
  | 'player_idle_timeout'
  | 'online_mode'
  | 'pvp'
  | 'allow_flight'
  | 'white_list'
  | 'enforce_white_list'
  | 'spawn_protection'
  | 'game_port'
  | 'memory_mb';

export interface MinecraftRestartBehavior {
  activation: 'server_restart';
  restartRequiredFields: MinecraftSettingField[];
  message: string;
}

export interface MinecraftSettings {
  expectedRevision: string;
  motd: string;
  gameMode: MinecraftGameMode;
  difficulty: MinecraftDifficulty;
  maxPlayers: number;
  viewDistance: number;
  simulationDistance: number;
  playerIdleTimeout: number;
  onlineMode: boolean;
  pvp: boolean;
  allowFlight: boolean;
  whiteList: boolean;
  enforceWhiteList: boolean;
  spawnProtection: number;
  gamePort: number;
  memoryMb: number;
  restartBehavior: MinecraftRestartBehavior;
}

export interface MinecraftSettingsSaveResult {
  changed: boolean;
  restartRequired: boolean;
  changedFields: MinecraftSettingField[];
  settings: MinecraftSettings;
  containerRepublished: boolean;
  exposureNote: string | null;
  exposureWarning: string | null;
}

export interface NativeServerDetail {
  loopbackOnly?: boolean;
  benchmarkExpiresAtUnixMs?: number | null;
  valheimCrossplay?: boolean | null;
  configChanges?: ServerConfigChanges | null;
  id: string;
  name: string;
  instanceName: string;
  kind: 'minecraft' | 'vrising' | 'valheim' | 'terraria' | 'palworld' | ManagedGameKind;
  software: string;
  minecraftVersion: string;
  build: string;
  javaVersion: number;
  runtimeImage: string;
  artifactSha256: string;
  memoryLimitMb: number;
  cpuLimitMillis: number;
  gamePort: number;
  queryPort: number | null;
  startOnBoot: boolean;
  createdAtUnixMs: number;
  dataPath: string;
  diskBytes: number;
  status: NativeServerStatus;
  playersOnline: number;
  maxPlayers: number;
  cpuPercent: number;
  memoryUsedMb: number;
  tps: number | null;
  containerState: Record<string, unknown>;
  settings: MinecraftSettings | null;
  consoleHistory: {
    persistent: boolean;
    retentionBytes: number;
    retentionFiles: number;
    scope: 'per_server';
  };
  capabilities: string[];
  browserListing: NativeBrowserListing | null;
  modpack: NativeInstalledModpack | null;
  hytaleAuth: HytaleAuthPrompt | null;
  extraPorts: ExtraPort[];
  /** What holds the server right now, such as "backup (started 2 minutes ago)". */
  busyWith: string | null;
  /** File changes made while the server ran, waiting for the next start or deploy. */
  pendingChanges: number;
  /** An address the owner typed in for players, shown with a copy button. */
  customAddress: string | null;
}

export interface ServerConfigChanges {
  state: 'changed' | 'no_changes' | 'unknown' | 'stopped';
  files: string[];
  limited: boolean;
}

export function parseServerConfigChanges(value: unknown): ServerConfigChanges | null {
  if (value == null) return null;
  const root = expectRecord(value, 'configuration changes');
  const state = expectString(root, 'state', 'configuration changes');
  if (state !== 'changed' && state !== 'no_changes' && state !== 'unknown' && state !== 'stopped') {
    throw new Error('Invalid configuration change state');
  }
  const files = array(root, 'files', 'configuration changes', 32).map((entry) => {
    if (typeof entry !== 'string' || entry.length === 0 || entry.length > 4096) {
      throw new Error('Invalid configuration file path');
    }
    return entry;
  });
  return { state, files, limited: boolean(root, 'limited') };
}

export interface NativeInstalledModpack {
  provider: 'modrinth' | 'curseforge';
  projectId: string;
  projectTitle: string;
  versionId: string;
  versionName: string;
  versionNumber: string;
  minecraftVersion: string;
  loader: string;
  loaderVersion: string;
}

export type ExtraPortProtocol = 'tcp' | 'udp' | 'both';

export interface ExtraPort {
  port: number;
  protocol: ExtraPortProtocol;
  label: string;
}

export function parseExtraPorts(value: unknown): ExtraPort[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 16).flatMap((entry) => {
    if (entry === null || typeof entry !== 'object') return [];
    const record = entry as Record<string, unknown>;
    const port = record.port;
    const protocol = record.protocol;
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65_535) return [];
    if (protocol !== 'tcp' && protocol !== 'udp' && protocol !== 'both') return [];
    const label = typeof record.label === 'string' ? record.label.slice(0, 40) : '';
    return [{ port, protocol, label }];
  });
}

export function setNativeExtraPorts(
  id: string,
  ports: ExtraPort[],
  csrfToken: string,
): Promise<{ extraPorts: ExtraPort[]; changed: boolean; wasRunning: boolean }> {
  return requestJson(`/api/v1/servers/${encodeURIComponent(id)}/ports`, (value) => {
    const root = expectRecord(value, 'server ports');
    return {
      extraPorts: parseExtraPorts(root.extra_ports),
      changed: boolean(root, 'changed'),
      wasRunning: root.was_running === true,
    };
  }, {
    method: 'PUT',
    body: { ports: ports.map((entry) => ({ port: entry.port, protocol: entry.protocol, label: entry.label.trim() })) },
    csrfToken,
    timeoutMs: 240_000,
  });
}

export interface HytaleAuthPrompt {
  state: 'needs_sign_in' | 'signed_in' | 'unknown';
  stage: 'download' | 'server';
  url: string | null;
  code: string | null;
}

/** Only https links on hytale.com or its subdomains are ever shown or linked. */
export function safeHytaleUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 512) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') return null;
    return host === 'hytale.com' || host.endsWith('.hytale.com') ? url.href : null;
  } catch {
    return null;
  }
}

export function parseHytaleAuth(value: unknown): HytaleAuthPrompt | null {
  if (value === null || value === undefined || typeof value !== 'object') return null;
  const root = value as Record<string, unknown>;
  const state = root.state === 'needs_sign_in' || root.state === 'signed_in' ? root.state : 'unknown';
  const url = safeHytaleUrl(root.url);
  const code = typeof root.code === 'string' && /^[A-Za-z0-9-]{4,32}$/u.test(root.code) ? root.code : null;
  return {
    state: state === 'needs_sign_in' && url === null ? 'unknown' : state,
    stage: root.stage === 'download' ? 'download' : 'server',
    url,
    code,
  };
}

export interface NativeBrowserListing {
  listOnBrowser: boolean;
  listOnEos: boolean;
  listOnSteam: boolean;
  hideIpAddress: boolean;
}

export interface ServerLogSnapshot {
  instanceId: string;
  lines: string[];
  collectedAtUnixMs: number;
}

export interface ConsoleResult {
  instanceId: string;
  command: string;
  response: string;
  historyRecorded: boolean;
  completedAtUnixMs: number;
}

export type BackupCompression = 'gzip' | 'zstd';

function backupCompression(value: unknown): BackupCompression {
  if (value === undefined || value === 'gzip') return 'gzip';
  if (value === 'zstd') return value;
  throw new Error('Unknown backup compression');
}

export interface ServerBackup {
  checkedAtUnixMs?: number;
  compression: BackupCompression;
  id: string;
  createdAtUnixMs: number;
  sizeBytes: number;
  definitionPresent: boolean;
}

export interface ServerBackupCatalog {
  instanceId: string;
  truncated?: boolean;
  backups: ServerBackup[];
  trash: ServerBackupTrash[];
  trashPolicy: ServerBackupTrashPolicy;
  policy: ServerBackupKeepPolicy;
}

export interface ServerBackupKeepPolicy {
  compression: BackupCompression;
  zstdAvailable: boolean;
  keepCount: number;
  keepDays: number;
  note: string;
}

export interface ServerBackupTrash {
  compression: BackupCompression;
  trashId: string;
  trashedAtUnixMs: number;
  /** When the backup itself was made; null from brokers before 1.4. */
  createdAtUnixMs: number | null;
  undoAvailable: boolean;
  sizeBytes: number;
  definitionPresent: boolean;
}

export interface ServerBackupTrashPolicy {
  note: string;
  /** Days before Helix empties a deleted backup; 0 keeps them until deleted. */
  purgeAfterDays: number;
  /** This server's own setting; null follows the host default. */
  serverSetting: number | null;
  hostDefaultDays: number;
}

export interface PendingChange {
  path: string;
  kind: 'write' | 'delete';
  sizeBytes: number;
  replacesExisting: boolean;
  stagedAtUnixMs: number;
}

export interface BackupTrashResult {
  trashId: string;
}

export interface BackupTrashRestoreResult {
  trashId: string;
}

export interface TrashedNativeServer {
  trashId: string;
  instanceId: string;
  name: string;
  software: string;
  minecraftVersion: string;
  gamePort: number;
  trashedAtUnixMs: number;
  dataPresent: boolean;
  backupsPreserved: boolean;
}

export interface TrashedNativeServerCatalog {
  servers: TrashedNativeServer[];
  policy: { recoverable: true; automaticPurge: false; note: string };
}

export interface JobDispatch {
  jobId: string | null;
}

function optionalString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value.length > 4096) {
    throw new Error(`Invalid ${key}`);
  }
  return value;
}

function boolean(record: Record<string, unknown>, key: string): boolean {
  const value = record[key];
  if (typeof value !== 'boolean') throw new Error(`Invalid ${key}`);
  return value;
}

function number(record: Record<string, unknown>, key: string): number {
  return expectNumber(record, key, key, { minimum: 0 });
}

function array(
  record: Record<string, unknown>,
  key: string,
  context: string,
  maximumLength = 2_048,
): unknown[] {
  return expectArray(record, key, context, maximumLength);
}

function nullableNumber(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Invalid ${key}`);
  return value;
}

function parseBlockDevice(value: unknown): BlockDevice {
  const item = expectRecord(value, 'block device');
  return {
    name: expectString(item, 'name', 'block device'),
    path: optionalString(item, 'path'),
    parent: optionalString(item, 'parent'),
    deviceType: expectString(item, 'device_type', 'block device'),
    sizeBytes: number(item, 'size_bytes'),
    fileSystem: optionalString(item, 'file_system'),
    label: optionalString(item, 'label'),
    mountPoints: array(item, 'mount_points', 'block device', 32).map((entry) => {
      if (typeof entry !== 'string') throw new Error('Invalid mount point');
      return entry;
    }),
    model: optionalString(item, 'model'),
    serial: optionalString(item, 'serial'),
    transport: optionalString(item, 'transport'),
    rotational: boolean(item, 'rotational'),
    readOnly: boolean(item, 'read_only'),
    hotplug: boolean(item, 'hotplug'),
  };
}

function parseMount(value: unknown): MountInfo {
  const item = expectRecord(value, 'mount');
  return {
    target: expectString(item, 'target', 'mount'),
    source: expectString(item, 'source', 'mount'),
    fileSystem: expectString(item, 'file_system', 'mount'),
    sizeBytes: number(item, 'size_bytes'),
    usedBytes: number(item, 'used_bytes'),
    availableBytes: number(item, 'available_bytes'),
    usePercent: number(item, 'use_percent'),
    readOnly: boolean(item, 'read_only'),
  };
}

function parseInterface(value: unknown): InterfaceInfo {
  const item = expectRecord(value, 'network interface');
  return {
    name: expectString(item, 'name', 'network interface'),
    state: expectString(item, 'state', 'network interface'),
    mac: optionalString(item, 'mac'),
    mtu: number(item, 'mtu'),
    addresses: array(item, 'addresses', 'network interface', 32).map((entry) => {
      const address = expectRecord(entry, 'network address');
      return {
        family: expectString(address, 'family', 'network address'),
        address: expectString(address, 'address', 'network address'),
        prefixLength: number(address, 'prefix_length'),
        scope: expectString(address, 'scope', 'network address'),
      };
    }),
    receivedBytes: number(item, 'received_bytes'),
    transmittedBytes: number(item, 'transmitted_bytes'),
    receivedPackets: number(item, 'received_packets'),
    transmittedPackets: number(item, 'transmitted_packets'),
    receivedErrors: number(item, 'received_errors'),
    transmittedErrors: number(item, 'transmitted_errors'),
  };
}

export function parseHostInventory(value: unknown): HostInventory {
  const root = expectRecord(value, 'host inventory');
  const load = array(root, 'load_average', 'host inventory', 3).map((entry) => {
    if (typeof entry !== 'number' || !Number.isFinite(entry)) throw new Error('Invalid load average');
    return entry;
  });
  if (load.length !== 3) throw new Error('Invalid load average');
  return {
    disks: array(root, 'disks', 'host inventory', 128).map(parseBlockDevice),
    mounts: array(root, 'mounts', 'host inventory', 128).map(parseMount),
    interfaces: array(root, 'interfaces', 'host inventory', 128).map(parseInterface),
    routes: array(root, 'routes', 'host inventory', 256).map((entry) => {
      const route = expectRecord(entry, 'route');
      return {
        destination: expectString(route, 'destination', 'route'),
        gateway: optionalString(route, 'gateway'),
        interface: optionalString(route, 'interface'),
        source: optionalString(route, 'source'),
        protocol: optionalString(route, 'protocol'),
        metric: nullableNumber(route, 'metric'),
        linkDown: boolean(route, 'link_down'),
      };
    }),
    listeners: array(root, 'listeners', 'host inventory', 512).map((entry) => {
      const listener = expectRecord(entry, 'listener');
      return {
        protocol: expectString(listener, 'protocol', 'listener'),
        address: expectString(listener, 'address', 'listener'),
        port: number(listener, 'port'),
        process: optionalString(listener, 'process'),
      };
    }),
    services: array(root, 'services', 'host inventory', 256).map((entry) => {
      const service = expectRecord(entry, 'service');
      return {
        unit: expectString(service, 'unit', 'service'),
        active: expectString(service, 'active', 'service'),
        state: expectString(service, 'state', 'service'),
        description: expectString(service, 'description', 'service'),
      };
    }),
    processes: array(root, 'processes', 'host inventory', 32).map((entry) => {
      const process = expectRecord(entry, 'process');
      return {
        pid: number(process, 'pid'),
        user: expectString(process, 'user', 'process'),
        name: expectString(process, 'name', 'process'),
        cpuPercent: number(process, 'cpu_percent'),
        residentBytes: number(process, 'resident_bytes'),
        uptimeSeconds: number(process, 'uptime_seconds'),
      };
    }),
    loadAverage: load as [number, number, number],
    processCount: number(root, 'process_count'),
    threadCount: number(root, 'thread_count'),
    cpuModel: optionalString(root, 'cpu_model'),
    collectedAtUnixMs: number(root, 'collected_at_unix_ms'),
  };
}

export function parseDirectoryListing(value: unknown): DirectoryListing {
  const root = expectRecord(value, 'directory listing');
  const totalEntries = expectNumber(root, 'total_entries', 'directory listing', { integer: true, minimum: 0 });
  const pageLimit = expectNumber(root, 'page_limit', 'directory listing', { integer: true, minimum: 25, maximum: 200 });
  const nextCursor = optionalString(root, 'next_cursor');
  const hasMore = boolean(root, 'has_more');
  const entries = array(root, 'entries', 'directory listing', pageLimit).map((entry) => {
    const item = expectRecord(entry, 'file entry');
    const kind = expectString(item, 'kind', 'file entry') as FileKind;
    if (!['directory', 'file', 'symlink', 'other'].includes(kind)) {
      throw new Error('Invalid file kind');
    }
    return {
      name: expectString(item, 'name', 'file entry'),
      path: expectString(item, 'path', 'file entry'),
      kind,
      sizeBytes: number(item, 'size_bytes'),
      modifiedUnixMs: nullableNumber(item, 'modified_unix_ms'),
      permissions: expectString(item, 'permissions', 'file entry'),
      ownerUid: number(item, 'owner_uid'),
      ownerGid: number(item, 'owner_gid'),
      writable: boolean(item, 'writable'),
      restricted: boolean(item, 'restricted'),
      symlinkTarget: optionalString(item, 'symlink_target'),
    };
  });
  if (hasMore !== (nextCursor !== null) || entries.length > totalEntries) {
    throw new Error('Invalid directory pagination');
  }
  return {
    path: expectString(root, 'path', 'directory listing'),
    parent: optionalString(root, 'parent'),
    writable: boolean(root, 'writable'),
    omittedEntries: expectNumber(root, 'omitted_entries', 'directory listing', { integer: true, minimum: 0 }),
    totalEntries,
    nextCursor,
    hasMore,
    pageLimit,
    entries,
  };
}

function parseTextFile(value: unknown): TextFile {
  const root = expectRecord(value, 'text file');
  return {
    path: expectString(root, 'path', 'text file'),
    content:
      typeof root.content === 'string'
        ? root.content
        : (() => {
            throw new Error('Invalid text content');
          })(),
    sizeBytes: number(root, 'size_bytes'),
    modifiedUnixMs: nullableNumber(root, 'modified_unix_ms'),
  };
}

export function parseServers(value: unknown): ManagedServer[] {
  if (!Array.isArray(value)) throw new Error('Invalid server list');
  return value.map((entry) => {
    const item = expectRecord(entry, 'server');
    const status = expectString(item, 'status', 'server') as ServerStatus;
    if (!(SERVER_STATUSES as readonly string[]).includes(status)) {
      throw new Error('Invalid server status');
    }
    const manager = expectString(item, 'manager', 'server');
    const executionBackend = expectString(item, 'execution_backend', 'server');
    if (manager !== 'helix' && manager !== 'amp_import') {
      throw new Error('Invalid server manager');
    }
    if (executionBackend !== 'docker' && executionBackend !== 'external') {
      throw new Error('Invalid execution backend');
    }
    const software = expectString(item, 'software', 'server');
    const rawKind = typeof item.kind === 'string' ? item.kind : '';
    const kind: ServerKind =
      rawKind === 'vrising' || rawKind === 'minecraft' || rawKind === 'imported' || rawKind === 'valheim' || rawKind === 'terraria' || rawKind === 'palworld' || isManagedGameKind(rawKind)
        ? rawKind as ServerKind
        : /v\s*rising/iu.test(software)
          ? 'vrising'
          : /valheim/iu.test(software)
            ? 'valheim'
            : /terraria|tmodloader/iu.test(software)
              ? 'terraria'
              : /palworld/iu.test(software)
                ? 'palworld'
                : managedGameKindFromSoftware(software) ?? (manager === 'helix' ? 'minecraft' : 'imported');
    return {
      id: expectString(item, 'id', 'server'),
      name: expectString(item, 'name', 'server'),
      instanceName: expectString(item, 'instance_name', 'server'),
      kind,
      software,
      version: expectString(item, 'version', 'server'),
      status,
      panelRunning: boolean(item, 'panel_running'),
      startOnBoot: boolean(item, 'start_on_boot'),
      playersOnline: number(item, 'players_online'),
      playerCountVerified: boolean(item, 'player_count_verified'),
      maxPlayers: number(item, 'max_players'),
      cpuPercent: number(item, 'cpu_percent'),
      memoryUsedMb: number(item, 'memory_used_mb'),
      memoryLimitMb: number(item, 'memory_limit_mb'),
      tps: nullableNumber(item, 'tps'),
      managerPanelPort: number(item, 'manager_panel_port'),
      panelPort: number(item, 'panel_port'),
      gamePort: nullableNumber(item, 'game_port'),
      path: expectString(item, 'path', 'server'),
      warnings: array(item, 'warnings', 'server', 64).map((warning) => {
        if (typeof warning !== 'string') throw new Error('Invalid server warning');
        return warning;
      }),
      manager,
      executionBackend,
      appearance: parseServerAppearance(item.appearance),
      modpackIconUrl: parseModpackIconUrl(item.modpack_icon_url),
    };
  });
}

export function managedGameKindFromSoftware(software: string): ManagedGameKind | null {
  if (/satisfactory/iu.test(software)) return 'satisfactory';
  if (/project\s*zomboid|zomboid/iu.test(software)) return 'project_zomboid';
  if (/7\s*days\s*to\s*die|7dtd|7d2d/iu.test(software)) return 'seven_days_to_die';
  if (/\brust\b|rustdedicated/iu.test(software)) return 'rust';
  if (/sons\s*of\s*the\s*forest|sonsoftheforest/iu.test(software)) return 'sons_of_the_forest';
  if (/factorio/iu.test(software)) return 'factorio';
  if (/don.?t\s*starve|donotstarve|dst\b/iu.test(software)) return 'dont_starve_together';
  if (/vintage\s*story|vintagestory/iu.test(software)) return 'vintage_story';
  if (/hytale/iu.test(software)) return 'hytale';
  return null;
}

function parseJob(value: unknown): BrokerJob {
  const root = expectRecord(value, 'job');
  const status = expectString(root, 'status', 'job') as BrokerJob['status'];
  if (!['queued', 'running', 'complete', 'failed'].includes(status)) throw new Error('Invalid job status');
  return {
    id: expectString(root, 'id', 'job'),
    kind: expectString(root, 'kind', 'job'),
    status,
    stage: expectString(root, 'stage', 'job'),
    progressPercent: number(root, 'progress_percent'),
    createdAtUnixMs: number(root, 'created_at_unix_ms'),
    updatedAtUnixMs: number(root, 'updated_at_unix_ms'),
    result: root.result,
    error: optionalString(root, 'error'),
  };
}

const minecraftSettingFields = new Set<MinecraftSettingField>([
  'motd', 'game_mode', 'difficulty', 'max_players', 'view_distance',
  'simulation_distance', 'player_idle_timeout', 'online_mode', 'pvp',
  'allow_flight', 'white_list', 'enforce_white_list', 'spawn_protection',
  'game_port', 'memory_mb',
]);

function parseSettingFields(value: unknown, context: string): MinecraftSettingField[] {
  if (!Array.isArray(value) || value.length > minecraftSettingFields.size) {
    throw new Error(`Invalid ${context}`);
  }
  const fields = value.map((entry) => {
    if (typeof entry !== 'string' || !minecraftSettingFields.has(entry as MinecraftSettingField)) {
      throw new Error(`Invalid ${context}`);
    }
    return entry as MinecraftSettingField;
  });
  if (new Set(fields).size !== fields.length) throw new Error(`Invalid ${context}`);
  return fields;
}

function parseRestartBehavior(value: unknown): MinecraftRestartBehavior {
  const root = expectRecord(value, 'restart behavior');
  const activation = expectString(root, 'activation', 'restart behavior');
  if (activation !== 'server_restart') throw new Error('Invalid restart activation');
  return {
    activation,
    restartRequiredFields: parseSettingFields(
      root.restart_required_fields,
      'restart-required fields',
    ),
    message: expectString(root, 'message', 'restart behavior'),
  };
}

function parseMinecraftSettings(value: unknown): MinecraftSettings {
  const root = expectRecord(value, 'Minecraft settings');
  const gameMode = expectString(root, 'game_mode', 'Minecraft settings') as MinecraftGameMode;
  const difficulty = expectString(root, 'difficulty', 'Minecraft settings') as MinecraftDifficulty;
  if (!['survival', 'creative', 'adventure', 'spectator'].includes(gameMode)) {
    throw new Error('Invalid game mode');
  }
  if (!['peaceful', 'easy', 'normal', 'hard'].includes(difficulty)) {
    throw new Error('Invalid difficulty');
  }
  return {
    expectedRevision: expectString(root, 'expected_revision', 'Minecraft settings'),
    motd: expectString(root, 'motd', 'Minecraft settings'),
    gameMode,
    difficulty,
    maxPlayers: number(root, 'max_players'),
    viewDistance: number(root, 'view_distance'),
    simulationDistance: number(root, 'simulation_distance'),
    playerIdleTimeout: number(root, 'player_idle_timeout'),
    onlineMode: boolean(root, 'online_mode'),
    pvp: boolean(root, 'pvp'),
    allowFlight: boolean(root, 'allow_flight'),
    whiteList: boolean(root, 'white_list'),
    enforceWhiteList: boolean(root, 'enforce_white_list'),
    spawnProtection: number(root, 'spawn_protection'),
    gamePort: number(root, 'game_port'),
    memoryMb: number(root, 'memory_mb'),
    restartBehavior: parseRestartBehavior(root.restart_behavior),
  };
}

export function parseMinecraftSettingsSaveResult(value: unknown): MinecraftSettingsSaveResult {
  const root = expectRecord(value, 'saved server settings');
  return {
    changed: boolean(root, 'changed'),
    restartRequired: boolean(root, 'restart_required'),
    changedFields: parseSettingFields(root.changed_fields, 'changed fields'),
    settings: parseMinecraftSettings(root.settings),
    containerRepublished: root.container_republished === true,
    exposureNote: optionalString(root, 'exposure_note'),
    exposureWarning: optionalString(root, 'exposure_warning'),
  };
}

function parseNativeServerDetail(value: unknown): NativeServerDetail {
  const root = expectRecord(value, 'server detail');
  const status = expectString(root, 'status', 'server detail') as NativeServerStatus;
  if (!['online', 'starting', 'stopped'].includes(status)) throw new Error('Invalid native server status');
  const software = expectString(root, 'software', 'server detail');
  const rawKind = typeof root.kind === 'string' ? root.kind : '';
  const kind =
    rawKind === 'vrising' || rawKind === 'valheim' || rawKind === 'terraria' || rawKind === 'palworld' || isManagedGameKind(rawKind)
      ? rawKind as NativeServerDetail['kind']
      : 'minecraft';
  const containerState = expectRecord(root.container_state, 'container state');
  const consoleHistory = expectRecord(root.console_history, 'console history configuration');
  const consoleHistoryScope = expectString(consoleHistory, 'scope', 'console history configuration');
  if (consoleHistoryScope !== 'per_server') throw new Error('Invalid console history scope');
  const queryPort = root.query_port == null ? null : number(root, 'query_port');
  return {
    id: expectString(root, 'id', 'server detail'),
    loopbackOnly: root.loopback_only === true,
    benchmarkExpiresAtUnixMs: root.benchmark_expires_at_unix_ms == null
      ? null : expectNumber(root, 'benchmark_expires_at_unix_ms', 'server detail', { integer: true, minimum: 1 }),
    name: expectString(root, 'name', 'server detail'),
    instanceName: expectString(root, 'instance_name', 'server detail'),
    kind,
    software,
    minecraftVersion: expectString(root, 'minecraft_version', 'server detail'),
    build: expectString(root, 'build', 'server detail'),
    javaVersion: number(root, 'java_version'),
    runtimeImage: expectString(root, 'runtime_image', 'server detail'),
    artifactSha256: expectString(root, 'artifact_sha256', 'server detail'),
    memoryLimitMb: number(root, 'memory_limit_mb'),
    cpuLimitMillis: root.cpu_limit_millis == null ? 0 : number(root, 'cpu_limit_millis'),
    gamePort: number(root, 'game_port'),
    queryPort,
    startOnBoot: boolean(root, 'start_on_boot'),
    createdAtUnixMs: number(root, 'created_at_unix_ms'),
    dataPath: expectString(root, 'data_path', 'server detail'),
    diskBytes: number(root, 'disk_bytes'),
    status,
    playersOnline: number(root, 'players_online'),
    maxPlayers: number(root, 'max_players'),
    cpuPercent: number(root, 'cpu_percent'),
    memoryUsedMb: number(root, 'memory_used_mb'),
    tps: nullableNumber(root, 'tps'),
    containerState,
    configChanges: parseServerConfigChanges(root.config_changes),
    valheimCrossplay: typeof root.valheim_crossplay === 'boolean' ? root.valheim_crossplay : null,
    settings: kind !== 'minecraft' && (root.settings === null || root.settings === undefined)
      ? null
      : parseMinecraftSettings(root.settings),
    consoleHistory: {
      persistent: boolean(consoleHistory, 'persistent'),
      retentionBytes: number(consoleHistory, 'retention_bytes'),
      retentionFiles: number(consoleHistory, 'retention_files'),
      scope: consoleHistoryScope,
    },
    capabilities: array(root, 'capabilities', 'server detail', 32).map((entry) => {
      if (typeof entry !== 'string') throw new Error('Invalid server capability');
      return entry;
    }),
    browserListing: parseBrowserListing(root.browser_listing),
    modpack: parseNativeInstalledModpack(root.modpack),
    hytaleAuth: parseHytaleAuth(root.hytale_auth),
    extraPorts: parseExtraPorts(root.extra_ports),
    busyWith: typeof root.busy_with === 'string' ? root.busy_with : null,
    pendingChanges: typeof root.pending_changes === 'number' ? root.pending_changes : 0,
    customAddress: typeof root.custom_address === 'string' && root.custom_address.length > 0 ? root.custom_address : null,
  };
}

function parseNativeInstalledModpack(value: unknown): NativeInstalledModpack | null {
  if (value === null || value === undefined) return null;
  const root = expectRecord(value, 'installed modpack');
  const provider = expectString(root, 'provider', 'installed modpack');
  if (provider !== 'modrinth' && provider !== 'curseforge') {
    throw new Error('Invalid installed modpack provider');
  }
  const bounded = (key: string, maximum: number): string => {
    const text = expectString(root, key, 'installed modpack');
    if (text.length === 0 || text.length > maximum) {
      throw new Error(`Invalid installed modpack ${key}`);
    }
    return text;
  };
  return {
    provider,
    projectId: bounded('project_id', 64),
    projectTitle: bounded('project_title', 256),
    versionId: bounded('version_id', 64),
    versionName: bounded('version_name', 256),
    versionNumber: bounded('version_number', 128),
    minecraftVersion: bounded('minecraft_version', 64),
    loader: bounded('loader', 32),
    loaderVersion: bounded('loader_version', 128),
  };
}

function parseBrowserListing(value: unknown): NativeBrowserListing | null {
  if (value === null || value === undefined) return null;
  const root = expectRecord(value, 'browser listing');
  return {
    listOnBrowser: boolean(root, 'list_on_browser'),
    listOnEos: boolean(root, 'list_on_eos'),
    listOnSteam: boolean(root, 'list_on_steam'),
    hideIpAddress: boolean(root, 'hide_ip_address'),
  };
}

function parseServerLogs(value: unknown): ServerLogSnapshot {
  const root = expectRecord(value, 'server logs');
  return {
    instanceId: expectString(root, 'instance_id', 'server logs'),
    lines: array(root, 'lines', 'server logs', 1_000).map((line) => {
      if (typeof line !== 'string') throw new Error('Invalid server log line');
      return line;
    }),
    collectedAtUnixMs: number(root, 'collected_at_unix_ms'),
  };
}

function parseConsoleResult(value: unknown): ConsoleResult {
  const root = expectRecord(value, 'console response');
  if (typeof root.response !== 'string') throw new Error('Invalid console response text');
  return {
    instanceId: expectString(root, 'instance_id', 'console response'),
    command: expectString(root, 'command', 'console response'),
    response: root.response,
    historyRecorded: boolean(root, 'history_recorded'),
    completedAtUnixMs: number(root, 'completed_at_unix_ms'),
  };
}

function backupId(record: Record<string, unknown>, key: string, context: string): string {
  const value = expectString(record, key, context);
  if (!/^\d{1,20}$/u.test(value)) throw new Error(`Invalid ${context} ID`);
  return value;
}

function trashId(record: Record<string, unknown>, key: string, context: string): string {
  const value = expectString(record, key, context);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value)) {
    throw new Error(`Invalid ${context} trash ID`);
  }
  return value;
}

export function parseBackupCatalog(value: unknown): ServerBackupCatalog {
  const root = expectRecord(value, 'backup catalog');
  const policy = expectRecord(root.trash_policy, 'backup trash policy');
  return {
    instanceId: expectString(root, 'instance_id', 'backup catalog'),
    ...(root.backups_truncated === true ? { truncated: true } : {}),
    backups: array(root, 'backups', 'backup catalog', 2_048).map((entry) => {
      const backup = expectRecord(entry, 'server backup');
      return {
        compression: backupCompression(backup.compression),
        id: backupId(backup, 'id', 'server backup'),
        createdAtUnixMs: number(backup, 'created_at_unix_ms'),
        sizeBytes: number(backup, 'size_bytes'),
        definitionPresent: boolean(backup, 'definition_present'),
        ...(backup.checked_at_unix_ms == null ? {} : { checkedAtUnixMs: number(backup, 'checked_at_unix_ms') }),
      };
    }),
    trash: array(root, 'trash', 'backup catalog', 2_048).map((entry) => {
      const trash = expectRecord(entry, 'deleted backup');
      return {
        compression: backupCompression(trash.compression),
        trashId: trashId(trash, 'trash_id', 'deleted backup'),
        trashedAtUnixMs: number(trash, 'trashed_at_unix_ms'),
        createdAtUnixMs: typeof trash.created_at_unix_ms === 'number' ? trash.created_at_unix_ms : null,
        undoAvailable: boolean(trash, 'undo_available'),
        sizeBytes: number(trash, 'size_bytes'),
        definitionPresent: boolean(trash, 'definition_present'),
      };
    }),
    trashPolicy: {
      note: expectString(policy, 'note', 'backup trash policy'),
      purgeAfterDays: typeof policy.purge_after_days === 'number' ? policy.purge_after_days : 0,
      serverSetting: typeof policy.server_setting === 'number' ? policy.server_setting : null,
      hostDefaultDays: typeof policy.host_default_days === 'number' ? policy.host_default_days : 0,
    },
    policy: parseBackupKeepPolicy(root.policy),
  };
}

function parseBackupKeepPolicy(value: unknown): ServerBackupKeepPolicy {
  if (value === undefined || value === null) {
    return { compression: 'gzip', zstdAvailable: false, keepCount: 0, keepDays: 0, note: 'Helix keeps every backup until you delete one.' };
  }
  const policy = expectRecord(value, 'backup keep policy');
  return {
    compression: backupCompression(policy.compression),
    zstdAvailable: policy.zstd_available === true,
    keepCount: expectNumber(policy, 'keep_count', 'backup keep policy', { integer: true, minimum: 0, maximum: 50 }),
    keepDays: expectNumber(policy, 'keep_days', 'backup keep policy', { integer: true, minimum: 0, maximum: 365 }),
    note: expectString(policy, 'note', 'backup keep policy'),
  };
}

function parseBackupTrashResult(value: unknown): BackupTrashResult {
  const root = expectRecord(value, 'backup deletion');
  return {
    trashId: trashId(root, 'trash_id', 'backup deletion'),
  };
}

function parseBackupTrashRestoreResult(value: unknown): BackupTrashRestoreResult {
  const root = expectRecord(value, 'deleted backup restore');
  return {
    trashId: trashId(root, 'trash_id', 'deleted backup restore'),
  };
}

function parseJobDispatch(value: unknown): JobDispatch {
  const root = expectRecord(value, 'job dispatch');
  return { jobId: optionalString(root, 'job_id') };
}

const identity = (value: unknown): unknown => value;

export function getHostInventory(csrfToken: string, signal?: AbortSignal): Promise<HostInventory> {
  return requestJson('/api/v1/host/inventory', parseHostInventory, { csrfToken, signal });
}

export function getDirectory(
  path: string,
  csrfToken: string,
  cursor: string | null = null,
  limit = 50,
  signal?: AbortSignal,
): Promise<DirectoryListing> {
  const query = new URLSearchParams({ path, limit: String(limit) });
  if (cursor !== null) query.set('cursor', cursor);
  return requestJson(`/api/v1/files?${query.toString()}`, parseDirectoryListing, {
    csrfToken,
    signal,
    timeoutMs: 30_000,
  });
}

export function createDirectory(parent: string, name: string, csrfToken: string): Promise<unknown> {
  return requestJson('/api/v1/files/directory', identity, { method: 'POST', body: { parent, name }, csrfToken });
}

export function createFile(parent: string, name: string, csrfToken: string): Promise<unknown> {
  return requestJson('/api/v1/files/file', identity, { method: 'POST', body: { parent, name }, csrfToken });
}

export interface MinecraftVersionCatalog {
  software: MinecraftSoftware;
  allowsLatest: boolean;
  latestVersion: string | null;
  versions: string[];
  loaderBuilds?: Map<string, { loader: string; preview: boolean }>;
}

export function changeNativeRuntime(detail: NativeServerDetail, version: string | null, csrfToken: string): Promise<JobDispatch> {
  return requestJson(`/api/v1/servers/${encodeURIComponent(detail.id)}/runtime`, parseJobDispatch, {
    method: 'POST', csrfToken, body: { version, expected_version: detail.minecraftVersion, expected_build: detail.build, confirmation_name: detail.name },
  });
}

function parseMinecraftVersionCatalog(value: unknown): MinecraftVersionCatalog {
  const root = expectRecord(value, 'Minecraft versions');
  if (expectNumber(root, 'schema_version', 'Minecraft versions', { integer: true }) !== 1) {
    throw new ApiError('Minecraft versions returned an unsupported schema.');
  }
  const latest = root.latest_version;
  const software = expectString(root, 'software', 'Minecraft versions');
  const catalog: MinecraftVersionCatalog = {
    software: software === 'neo_forge' ? 'neoforge' : software as MinecraftSoftware,
    allowsLatest: boolean(root, 'allows_latest'),
    latestVersion: latest === null || latest === undefined ? null : expectString(root, 'latest_version', 'Minecraft versions'),
    versions: expectArray(root, 'versions', 'Minecraft versions', 128).map((entry) => {
      if (typeof entry !== 'string' || entry.trim().length === 0) {
        throw new ApiError('Minecraft versions returned an invalid version.');
      }
      return entry;
    }),
  };
  if (root.loader_builds !== undefined) {
    const builds: NonNullable<MinecraftVersionCatalog['loaderBuilds']> = new Map();
    for (const raw of expectArray(root, 'loader_builds', 'Minecraft versions', 128)) {
      const item = expectRecord(raw, 'Loader build');
      const game = expectString(item, 'version', 'Loader build');
      const loader = expectString(item, 'loader', 'Loader build');
      const preview = boolean(item, 'preview');
      if (builds.has(game) || !catalog.versions.includes(game) || !/^\d+(?:\.\d+){1,3}(?:-beta)?$/.test(loader)
        || (preview && game === catalog.latestVersion)) {
        throw new ApiError('Minecraft versions returned an inconsistent loader build.');
      }
      builds.set(game, { loader, preview });
    }
    if (builds.size !== catalog.versions.length || !builds.has(catalog.latestVersion ?? '')) {
      throw new ApiError('Minecraft versions returned an incomplete loader catalog.');
    }
    catalog.loaderBuilds = builds;
  }
  return catalog;
}

export function getMinecraftVersions(
  software: MinecraftSoftware,
  csrfToken: string,
  signal?: AbortSignal,
): Promise<MinecraftVersionCatalog> {
  return requestJson(
    `/api/v1/servers/minecraft/versions?software=${encodeURIComponent(software)}`,
    parseMinecraftVersionCatalog,
    { csrfToken, signal, timeoutMs: 25_000 },
  );
}

export function readTextFile(path: string, csrfToken: string): Promise<TextFile> {
  return requestJson('/api/v1/files/read', parseTextFile, { method: 'POST', body: { path }, csrfToken });
}

export function writeTextFile(file: TextFile, content: string, csrfToken: string): Promise<TextFile> {
  return requestJson('/api/v1/files/write', parseTextFile, {
    method: 'POST',
    body: { path: file.path, content, expected_modified_unix_ms: file.modifiedUnixMs },
    csrfToken,
    timeoutMs: 20_000,
  });
}

export function renameFile(path: string, newName: string, csrfToken: string): Promise<unknown> {
  return requestJson('/api/v1/files/rename', identity, { method: 'POST', body: { path, new_name: newName }, csrfToken });
}

export function trashFile(path: string, csrfToken: string): Promise<unknown> {
  return requestJson('/api/v1/files/trash', identity, { method: 'POST', body: { path }, csrfToken });
}

export function getServers(csrfToken: string, signal?: AbortSignal): Promise<ManagedServer[]> {
  return requestJson('/api/v1/servers', parseServers, { csrfToken, signal });
}

function parseTrashedNativeServerCatalog(value: unknown): TrashedNativeServerCatalog {
  const root = expectRecord(value, 'removed server catalog');
  if (number(root, 'schema_version') !== 1) throw new Error('Invalid removed server catalog schema');
  const policy = expectRecord(root.policy, 'removed server policy');
  if (!boolean(policy, 'recoverable') || boolean(policy, 'automatic_purge')) {
    throw new Error('Invalid removed server recovery policy');
  }
  return {
    servers: array(root, 'servers', 'removed server catalog', 512).map((entry) => {
      const item = expectRecord(entry, 'removed server');
      return {
        trashId: expectString(item, 'trash_id', 'removed server'),
        instanceId: expectString(item, 'instance_id', 'removed server'),
        name: expectString(item, 'name', 'removed server'),
        software: expectString(item, 'software', 'removed server'),
        minecraftVersion: expectString(item, 'minecraft_version', 'removed server'),
        gamePort: number(item, 'game_port'),
        trashedAtUnixMs: number(item, 'trashed_at_unix_ms'),
        dataPresent: boolean(item, 'data_present'),
        backupsPreserved: boolean(item, 'backups_preserved'),
      };
    }),
    policy: {
      recoverable: true,
      automaticPurge: false,
      note: expectString(policy, 'note', 'removed server policy'),
    },
  };
}

export function getTrashedNativeServers(csrfToken: string, signal?: AbortSignal): Promise<TrashedNativeServerCatalog> {
  return requestJson('/api/v1/servers/removed', parseTrashedNativeServerCatalog, { csrfToken, signal });
}

export function trashNativeServer(id: string, confirmationName: string, csrfToken: string): Promise<{ trashId: string }> {
  return requestJson(`/api/v1/servers/${encodeURIComponent(id)}/remove`, (value) => {
    const root = expectRecord(value, 'removed server result');
    if (!boolean(root, 'recoverable')) throw new Error('Server removal was not recoverable');
    return { trashId: expectString(root, 'trash_id', 'removed server result') };
  }, { method: 'POST', body: { confirmation_name: confirmationName }, csrfToken, timeoutMs: 90_000 });
}

export function restoreTrashedNativeServer(trashId: string, csrfToken: string): Promise<{ instanceId: string }> {
  return requestJson(`/api/v1/servers/removed/${encodeURIComponent(trashId)}/restore`, (value) => {
    const root = expectRecord(value, 'restored server result');
    if (!boolean(root, 'restored')) throw new Error('Server restore was not verified');
    return { instanceId: expectString(root, 'instance_id', 'restored server result') };
  }, { method: 'POST', body: {}, csrfToken, timeoutMs: 90_000 });
}

export function runServerAction(id: string, action: ServerAction, csrfToken: string): Promise<JobDispatch> {
  return requestJson(`/api/v1/servers/${encodeURIComponent(id)}/actions`, parseJobDispatch, {
    method: 'POST', body: { action }, csrfToken, timeoutMs: 60_000,
  });
}

export function createMinecraftServer(input: MinecraftCreateInput, csrfToken: string): Promise<{ jobId: string }> {
  return requestJson('/api/v1/servers/minecraft', (value) => {
    const root = expectRecord(value, 'Minecraft job');
    return { jobId: expectString(root, 'job_id', 'Minecraft job') };
  }, { method: 'POST', body: input, csrfToken, timeoutMs: 20_000 });
}

export function createVRisingServer(input: {
  name: string;
  memory_mb: number;
  cpu_millis?: number;
  max_players: number;
  game_port?: number;
  query_port?: number;
  start_on_boot: boolean;
  wine_runtime_acknowledged: boolean;
  network_exposure: 'private' | 'public' | 'loopback';
  list_on_browser: boolean;
}, csrfToken: string): Promise<{ jobId: string }> {
  return requestJson('/api/v1/servers/vrising', (value) => {
    const root = expectRecord(value, 'V Rising job');
    return { jobId: expectString(root, 'job_id', 'V Rising job') };
  }, { method: 'POST', body: input, csrfToken, timeoutMs: 20_000 });
}

export function createValheimServer(input: {
  settings?: ValheimSettings;
  name: string;
  memory_mb: number;
  cpu_millis?: number;
  max_players: number;
  game_port?: number;
  start_on_boot: boolean;
  network_exposure: 'private' | 'public' | 'loopback';
}, csrfToken: string): Promise<{ jobId: string }> {
  return requestJson('/api/v1/servers/valheim', (value) => {
    const root = expectRecord(value, 'Valheim job');
    return { jobId: expectString(root, 'job_id', 'Valheim job') };
  }, { method: 'POST', body: input, csrfToken, timeoutMs: 20_000 });
}

export function createTerrariaServer(input: {
  name: string;
  software: 'vanilla' | 'tmodloader';
  memory_mb: number;
  cpu_millis?: number;
  max_players: number;
  game_port?: number;
  start_on_boot: boolean;
  network_exposure: 'private' | 'public' | 'loopback';
}, csrfToken: string): Promise<{ jobId: string }> {
  return requestJson('/api/v1/servers/terraria', (value) => {
    const root = expectRecord(value, 'Terraria job');
    return { jobId: expectString(root, 'job_id', 'Terraria job') };
  }, { method: 'POST', body: input, csrfToken, timeoutMs: 20_000 });
}

export function createPalworldServer(input: {
  name: string;
  memory_mb: number;
  cpu_millis?: number;
  max_players: number;
  game_port?: number;
  query_port?: number;
  start_on_boot: boolean;
  network_exposure: 'private' | 'public' | 'loopback';
  list_on_browser: boolean;
  server_password?: string;
}, csrfToken: string): Promise<{ jobId: string }> {
  return requestJson('/api/v1/servers/palworld', (value) => {
    const root = expectRecord(value, 'Palworld job');
    return { jobId: expectString(root, 'job_id', 'Palworld job') };
  }, { method: 'POST', body: input, csrfToken, timeoutMs: 20_000 });
}

export interface ManagedGameCreateInput {
  name: string;
  memory_mb: number;
  cpu_millis?: number;
  max_players: number;
  game_port?: number;
  query_port?: number;
  start_on_boot: boolean;
  network_exposure: 'private' | 'public' | 'loopback';
  list_on_browser: boolean;
  server_password?: string;
  admin_password?: string;
  cluster_token?: string;
  caves?: boolean;
  world_seed?: number;
  world_size?: number;
  world_name?: string;
  wine_runtime_acknowledged?: boolean;
}

export function createManagedGameServer(
  game: ManagedGameKind,
  input: ManagedGameCreateInput,
  csrfToken: string,
): Promise<{ jobId: string }> {
  return requestJson(`/api/v1/servers/native/${encodeURIComponent(game)}`, (value) => {
    const root = expectRecord(value, 'server create job');
    return { jobId: expectString(root, 'job_id', 'server create job') };
  }, { method: 'POST', body: input, csrfToken, timeoutMs: 20_000 });
}

export function setNativeStartOnBoot(id: string, enabled: boolean, csrfToken: string): Promise<{ enabled: boolean }> {
  return requestJson(`/api/v1/servers/${encodeURIComponent(id)}/start-on-boot`, (value) => {
    const root = expectRecord(value, 'native start-on-boot');
    return { enabled: boolean(root, 'enabled') };
  }, { method: 'PUT', body: { enabled }, csrfToken });
}

export function setNativeMemory(
  id: string,
  memoryMb: number,
  csrfToken: string,
): Promise<{ memoryMb: number; containerRepublished: boolean; changed: boolean }> {
  return requestJson(`/api/v1/servers/${encodeURIComponent(id)}/memory`, (value) => {
    const root = expectRecord(value, 'native memory');
    return {
      memoryMb: number(root, 'memory_mb'),
      containerRepublished: root.container_republished === true,
      changed: boolean(root, 'changed'),
    };
  }, { method: 'PUT', body: { memory_mb: memoryMb }, csrfToken, timeoutMs: 90_000 });
}

export function setNativeCpu(
  id: string,
  cpuMillis: number,
  csrfToken: string,
): Promise<{ cpuMillis: number; containerRepublished: boolean; changed: boolean }> {
  return requestJson(`/api/v1/servers/${encodeURIComponent(id)}/cpu`, (value) => {
    const root = expectRecord(value, 'native CPU');
    return {
      cpuMillis: number(root, 'cpu_millis'),
      containerRepublished: root.container_republished === true,
      changed: boolean(root, 'changed'),
    };
  }, { method: 'PUT', body: { cpu_millis: cpuMillis }, csrfToken, timeoutMs: 90_000 });
}

export function setNativeBrowserListing(
  id: string,
  listOnBrowser: boolean,
  csrfToken: string,
): Promise<{ listOnBrowser: boolean; restartRequired: boolean }> {
  return requestJson(`/api/v1/servers/${encodeURIComponent(id)}/browser-listing`, (value) => {
    const root = expectRecord(value, 'native browser listing');
    return {
      listOnBrowser: boolean(root, 'list_on_browser'),
      restartRequired: boolean(root, 'restart_required'),
    };
  }, { method: 'PUT', body: { list_on_browser: listOnBrowser }, csrfToken });
}

export function setServerNetworkExposure(
  id: string,
  enabled: boolean,
  csrfToken: string,
): Promise<unknown> {
  return requestJson(`/api/v1/servers/${encodeURIComponent(id)}/network`, (value) => value, {
    method: 'PUT', body: { enabled }, csrfToken, timeoutMs: 30_000,
  });
}

export function getJob(jobId: string, csrfToken: string, signal?: AbortSignal): Promise<BrokerJob> {
  return requestJson(`/api/v1/jobs/${encodeURIComponent(jobId)}`, parseJob, { csrfToken, signal });
}

export function getServerDetail(id: string, csrfToken: string, signal?: AbortSignal): Promise<NativeServerDetail> {
  return requestJson(`/api/v1/servers/${encodeURIComponent(id)}`, parseNativeServerDetail, { csrfToken, signal, timeoutMs: 30_000 });
}

export function getServerLogs(id: string, csrfToken: string, signal?: AbortSignal): Promise<ServerLogSnapshot> {
  return requestJson(`/api/v1/servers/${encodeURIComponent(id)}/logs?lines=500`, parseServerLogs, { csrfToken, signal });
}

export function sendConsoleCommand(id: string, command: string, csrfToken: string): Promise<ConsoleResult> {
  return requestJson(`/api/v1/servers/${encodeURIComponent(id)}/console`, parseConsoleResult, {
    method: 'POST', body: { command }, csrfToken, timeoutMs: 15_000,
  });
}

export function getServerSettings(id: string, csrfToken: string, signal?: AbortSignal): Promise<MinecraftSettings> {
  return requestJson(`/api/v1/servers/${encodeURIComponent(id)}/settings`, parseMinecraftSettings, { csrfToken, signal });
}

export function saveServerSettings(id: string, settings: MinecraftSettings, csrfToken: string): Promise<MinecraftSettingsSaveResult> {
  return requestJson(`/api/v1/servers/${encodeURIComponent(id)}/settings`, parseMinecraftSettingsSaveResult, {
    method: 'POST',
    body: {
      expected_revision: settings.expectedRevision,
      motd: settings.motd,
      game_mode: settings.gameMode,
      difficulty: settings.difficulty,
      max_players: settings.maxPlayers,
      view_distance: settings.viewDistance,
      simulation_distance: settings.simulationDistance,
      player_idle_timeout: settings.playerIdleTimeout,
      online_mode: settings.onlineMode,
      pvp: settings.pvp,
      allow_flight: settings.allowFlight,
      white_list: settings.whiteList,
      enforce_white_list: settings.enforceWhiteList,
      spawn_protection: settings.spawnProtection,
      game_port: settings.gamePort,
      memory_mb: settings.memoryMb,
    },
    csrfToken,
    timeoutMs: 90_000,
  });
}

export function getServerBackups(id: string, csrfToken: string, signal?: AbortSignal): Promise<ServerBackupCatalog> {
  return requestJson(`/api/v1/servers/${encodeURIComponent(id)}/backups`, parseBackupCatalog, { csrfToken, signal });
}

export function verifyServerBackup(id: string, backupId: string, csrfToken: string): Promise<JobDispatch> {
  return requestJson(
    `/api/v1/servers/${encodeURIComponent(id)}/backups/${encodeURIComponent(backupId)}/verify`,
    parseJobDispatch,
    { method: 'POST', body: {}, csrfToken, timeoutMs: 20_000 },
  );
}

export function restoreServerBackup(id: string, backupId: string, csrfToken: string): Promise<JobDispatch> {
  return requestJson(
    `/api/v1/servers/${encodeURIComponent(id)}/backups/${encodeURIComponent(backupId)}/restore`,
    parseJobDispatch,
    { method: 'POST', body: {}, csrfToken, timeoutMs: 20_000 },
  );
}

export function trashServerBackup(
  id: string,
  backupIdValue: string,
  csrfToken: string,
): Promise<BackupTrashResult> {
  return requestJson(
    `/api/v1/servers/${encodeURIComponent(id)}/backups/${encodeURIComponent(backupIdValue)}`,
    parseBackupTrashResult,
    { method: 'DELETE', body: {}, csrfToken, timeoutMs: 20_000 },
  );
}

export function restoreTrashedServerBackup(
  id: string,
  trashIdValue: string,
  csrfToken: string,
): Promise<BackupTrashRestoreResult> {
  return requestJson(
    `/api/v1/servers/${encodeURIComponent(id)}/backups/trash/${encodeURIComponent(trashIdValue)}/restore`,
    parseBackupTrashRestoreResult,
    { method: 'POST', body: {}, csrfToken, timeoutMs: 20_000 },
  );
}

export function purgeTrashedServerBackup(
  id: string,
  trashIdValue: string,
  csrfToken: string,
): Promise<{ trashId: string }> {
  return requestJson(
    `/api/v1/servers/${encodeURIComponent(id)}/backups/trash/${encodeURIComponent(trashIdValue)}`,
    (value) => ({ trashId: trashId(expectRecord(value, 'backup purge'), 'trash_id', 'backup purge') }),
    { method: 'DELETE', body: {}, csrfToken, timeoutMs: 20_000 },
  );
}

export function setServerBackupPolicy(
  id: string,
  keepCount: number,
  keepDays: number,
  csrfToken: string,
  trashDays?: number,
  compression?: BackupCompression,
): Promise<ServerBackupCatalog> {
  const body: Record<string, number | BackupCompression> = { keep_count: keepCount, keep_days: keepDays };
  if (compression !== undefined) body.compression = compression;
  if (trashDays !== undefined) body.trash_days = trashDays;
  return requestJson(
    `/api/v1/servers/${encodeURIComponent(id)}/backup-policy`,
    parseBackupCatalog,
    { method: 'PUT', body, csrfToken, timeoutMs: 20_000 },
  );
}

/** Saves the address players use for this server; null or empty clears it. */
export function setServerAddress(id: string, address: string | null, csrfToken: string): Promise<string | null> {
  return requestJson(`/api/v1/servers/${encodeURIComponent(id)}/address`, (value) => {
    const root = expectRecord(value, 'server address');
    return typeof root.custom_address === 'string' ? root.custom_address : null;
  }, { method: 'PUT', body: { address }, csrfToken, timeoutMs: 20_000 });
}

export function parsePendingChanges(value: unknown): PendingChange[] {
  const root = expectRecord(value, 'staged changes');
  return array(root, 'changes', 'staged changes', 1_000).map((entry) => {
    const change = expectRecord(entry, 'staged change');
    const kind = expectString(change, 'kind', 'staged change');
    if (kind !== 'write' && kind !== 'delete') throw new Error('Invalid staged change');
    return {
      path: expectString(change, 'path', 'staged change'),
      kind,
      sizeBytes: number(change, 'size'),
      replacesExisting: boolean(change, 'replaces_existing'),
      stagedAtUnixMs: number(change, 'staged_at_unix_ms'),
    };
  });
}

export function getPendingChanges(id: string, csrfToken: string): Promise<PendingChange[]> {
  return requestJson(`/api/v1/servers/${encodeURIComponent(id)}/files`, parsePendingChanges, {
    method: 'POST', body: { action: 'pending_list' }, csrfToken, timeoutMs: 20_000,
  });
}

export function discardPendingChanges(id: string, csrfToken: string, path?: string): Promise<void> {
  return requestJson(`/api/v1/servers/${encodeURIComponent(id)}/files`, () => undefined, {
    method: 'POST',
    body: path === undefined ? { action: 'pending_discard' } : { action: 'pending_discard', path },
    csrfToken,
    timeoutMs: 20_000,
  });
}

export function deployPendingChanges(
  id: string,
  options: { backup: boolean; expectLog?: string },
  csrfToken: string,
): Promise<JobDispatch> {
  const body: Record<string, unknown> = { backup: options.backup };
  if (options.expectLog !== undefined && options.expectLog.trim() !== '') body.expect_log = options.expectLog.trim();
  return requestJson(`/api/v1/servers/${encodeURIComponent(id)}/deploy`, parseJobDispatch, {
    method: 'POST', body, csrfToken, timeoutMs: 60_000,
  });
}

export function pruneServerBackups(id: string, csrfToken: string): Promise<ServerBackupCatalog> {
  return requestJson(
    `/api/v1/servers/${encodeURIComponent(id)}/backup-policy`,
    parseBackupCatalog,
    { method: 'POST', body: {}, csrfToken, timeoutMs: 20_000 },
  );
}

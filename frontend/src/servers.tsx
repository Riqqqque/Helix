import { type ComponentChildren } from "preact";
import { memo } from "preact/compat";
import { createPoll, pollWhenVisible } from "./polling";
import { useMemo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import {
  isManagedGameKind,
  managedGameKindFromSoftware,
  getTrashedNativeServers,
  getServerBackups,
  getServerDetail,
  getServerLogs,
  restoreServerBackup,
  restoreTrashedServerBackup,
  restoreTrashedNativeServer,
  runServerAction,
  saveServerSettings,
  sendConsoleCommand,
  setNativeStartOnBoot,
  setNativeMemory,
  setNativeCpu,
  setNativeBrowserListing,
  setServerNetworkExposure,
  setServerBackupPolicy,
  getPendingChanges,
  discardPendingChanges,
  deployPendingChanges,
  setServerAddress,
  type PendingChange,
  pruneServerBackups,
  purgeTrashedServerBackup,
  trashServerBackup,
  trashNativeServer,
  type BrokerJob,
  type HostInventory,
  type ManagedGameKind,
  type ManagedServer,
  type MinecraftSettings,
  type MinecraftSettingField,
  type NativeServerDetail,
  type NativeInstalledModpack,
  type ServerAction,
  type ServerBackup,
  type ServerBackupTrash,
  type ServerBackupTrashPolicy,
  type ServerBackupKeepPolicy,
  type ServerLogSnapshot,
  type TrashedNativeServer,
  type TrashedNativeServerCatalog,
  serverIsLive,
  serverPlayerHeadline,
  serverPrimaryLifecycleAction,
  serverReportsTps,
  serverShowsRuntimeStats,
  serverStatusLabel,
  serverStatusTone,
} from "./control-api";
import { type DashboardData } from "./dashboard-model";
import { type RefreshIntervalMs } from "./dashboard-preferences";
import { InlineError, Metric, PageHead, ProgressBar, toneForPercent } from "./dashboard-ui";
import { ServerFiles, PlayerAnalyticsPanel, ServerTransferCard, serverTool } from "./server-tool-route";
import { formatBytes, formatDuration, formatJobStage, formatPercent, formatTimestamp } from "./format";
import { ServerRuntimeControls, runtimeSoftware } from "./server-runtime";
import { ValheimPanelRoute as ValheimPanel } from "./valheim-route";
import { GameMark } from "./game-marks";
import { MANAGED_GAMES, managedGameInfo } from "./managed-games";
import { Icon, type IconName } from "./icons";
import { InfoTip } from "./info-tip";
import {
  forgetImportedServer,
  readForgottenImportedServers,
  readHiddenImportedServers,
  saveHiddenImportedServers,
} from "./imported-server-visibility";
import { serverToolFromHash, serverDetailHash, serverIdFromHash } from "./server-hash";
import { START_WITH_HOST_DETAIL, START_WITH_HOST_TITLE } from "./start-with-host";
import { JobMeter } from "./job-meter";
import { useJobPolling } from "./job-polling";
import { ConsoleText, isHelixStatusCheckLine } from "./console-format";
import { MemoryInput } from "./memory-input";
import { getNetworkInventory, type GamePortMapping, type NetworkInventory } from "./network-api";
import { MarketplaceRoute, preloadMarketplaceRoute } from "./marketplace-route";
import { getModpackProject, type ModpackVersion } from "./modpack-api";
import { BenchmarkExpiry, MinecraftBenchmark } from "./minecraft-benchmark";
import { ModpackReport } from "./modpack-report";
import { Dialog } from "./modal";
import { ServerConfigNotice } from "./server-config-notice";
import { HytaleSignIn } from "./hytale-sign-in";
import { ServerPortsCard, portProfile } from "./server-ports";
import { purgeTrashedNativeServer } from "./native-server-trash-api";
import { CopyButton } from "./copy-button";
import { cpuLimitOptionsForCurrent, formatCpuLimit } from "./container-resources";
import { ServerArtwork, ServerIconDialog } from "./server-artwork";
import {
  getServerLogHistory,
  followConsoleTail,
  type HistoryWindow,
  prependOlderConsoleHistory,
  type ConsoleHistoryEntry,
  type ConsoleHistoryPage,
} from "./server-history-api";
import {
  publicAccessCopy,
  type NativeGameKind,
  isNativeMinecraft,
  formatMemoryGiB,
  memoryBoundsForKind,
  ServerFault,
  importedServerPanelUrl,
  modpackLoaderName,
  modpackCatalogName,
  isSessionError,
  describeError,
} from "./server-form-fields";
import "./prism-servers.css";
export { minecraftVersionIsOlder } from "./minecraft-versions";
export { ServerConfigNotice } from "./server-config-notice";
export {
  levelSeedError,
  type NativeGameKind,
  migrateResultLines,
  formatMemoryGiB,
  recommendedModpackMemoryMb,
  memoryBoundsForKind,
  ampHelpPanelUrl,
  importedServerPanelUrl,
  parseAmpPortClaim,
  minecraftCreateSoftwareOptions,
} from "./server-form-fields";

const PortPoolDialog = serverTool("port settings", () => import("./server-creation").then(m => m.PortPoolDialog));
const CreateServerDialog = serverTool("server setup", () => import("./server-creation").then(m => m.CreateServerDialog));
const MigrateServerDialog = serverTool("migration", () => import("./server-creation").then(m => m.MigrateServerDialog));
const CreateVRisingDialog = serverTool("server setup", () => import("./server-creation").then(m => m.CreateVRisingDialog));
const CreateValheimDialog = serverTool("server setup", () => import("./server-creation").then(m => m.CreateValheimDialog));
const CreateTerrariaDialog = serverTool("server setup", () => import("./server-creation").then(m => m.CreateTerrariaDialog));
const CreatePalworldDialog = serverTool("server setup", () => import("./server-creation").then(m => m.CreatePalworldDialog));
const CreateManagedGameDialog = serverTool("server setup", () => import("./server-creation").then(m => m.CreateManagedGameDialog));

const ModpackPreview = serverTool("isolated server test", () => import("./modpack-preview").then(module => module.ModpackPreview));

export function selectCompatibleModpackUpdate(
  installed: NativeInstalledModpack,
  versions: ModpackVersion[],
): ModpackVersion | null {
  const current = versions.find((version) => version.id === installed.versionId);
  if (current?.datePublished === null || current?.datePublished === undefined) {
    throw new Error(
      "The catalog page does not include this installed release. Use Check for update so Helix can verify it directly with the provider.",
    );
  }
  const currentTime = Date.parse(current.datePublished);
  if (!Number.isFinite(currentTime)) {
    throw new Error("The provider returned an invalid installed release date.");
  }
  return (
    versions
      .filter(
        (version) =>
          version.installable &&
          version.gameVersions.includes(installed.minecraftVersion) &&
          version.loaders.some(
            (loader) =>
              loader.toLowerCase() === installed.loader.toLowerCase(),
          ) &&
          version.datePublished !== null &&
          Number.isFinite(Date.parse(version.datePublished)) &&
          Date.parse(version.datePublished) > currentTime,
      )
      .sort(
        (left, right) =>
          Date.parse(right.datePublished ?? "") -
          Date.parse(left.datePublished ?? ""),
      )[0] ?? null
  );
}

export function serverWorkloadIsRunning(server: ManagedServer): boolean {
  if (server.manager === "helix") {
    return server.panelRunning || server.status === "online";
  }
  return server.status === "online";
}

export function joinErrorOffersPortChange(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("amp already has port")
    || lower.includes("leftover amp router mapping")
    || lower.includes("unowned router")
    || lower.includes("already has a mapping")
    || /port \d+ is already/.test(lower)
  );
}

export function allocatedMemoryOptions(
  kind: NativeGameKind,
  current: number,
): number[] {
  const { min, max } = memoryBoundsForKind(kind);
  const options = [512, 1_024, 2_048, 4_096, 6_144, 8_192, 12_288, 16_384, 24_576, 32_768, 49_152, 65_536].filter(
    (value) => value >= min && value <= max,
  );
  if (Number.isFinite(current) && current >= min && current <= max && !options.includes(current)) {
    options.push(current);
    options.sort((a, b) => a - b);
  }
  return options;
}

export function publicInternetHint(
  kind: NativeGameKind, port: number,
  queryPort: number | null, hostConfigured = false,
): string {
  const managed = isManagedGameKind(kind) ? managedGameInfo(kind) : null;
  const ports = kind === "vrising" || kind === "palworld" ? `UDP ${port}${queryPort === null ? "" : ` and ${queryPort}`}`
    : kind === "valheim" ? `UDP ${port}–${port + 1}`
      : managed !== null ? managedForwardPorts(managed, port)
    : `TCP ${port}`;
  return `${hostConfigured ? "Host port setup is saved. " : ""}For internet players, forward ${ports} to this server’s LAN address in your router. Helix does not configure the router or verify internet reachability.`;
}

export function serverActionDescription(
  server: ManagedServer,
  action: ServerAction,
): string {
  if (action === "kill") {
    return server.manager === "amp_import"
      ? "Helix cannot force-kill AMP instances; they remain under AMP. Use Stop, or kill from the AMP panel."
      : "Stop waits up to 45 seconds for a clean shutdown. Kill sends SIGKILL to the container now. Unsaved data can be lost. Use this when Stop is stuck.";
  }
  if (server.manager === "amp_import") {
    if (action === "start")
      return server.status === "idle"
        ? `Helix will ask AMP to wake ${server.name}. Idle means the game is sleeping; AMP's manager is already up.`
        : `Helix will ask AMP to start ${server.name} and wait for AMP to report the instance online.`;
    if (action === "restart")
      return `Helix will ask AMP to restart ${server.name} and wait for AMP to report the instance online.`;
    if (action === "stop")
      return `Helix will ask AMP to stop ${server.name}. Connected players will be disconnected.`;
  }
  if (action === "start")
    return server.kind === "minecraft"
      ? "Helix will start Minecraft and wait until it answers a health check."
      : "Helix will start this dedicated server and wait until its ready marker is present.";
  if (action === "stop")
    return "Players will be disconnected after a clean shutdown.";
  if (action === "restart")
    return server.kind === "minecraft"
      ? "The server will stop, start, and pass a Minecraft health check before this finishes."
      : "The server will stop, start, and wait for its ready marker before this finishes.";
  if (action === "update") {
    return server.status === "online"
      ? "Helix will stop the server, back it up, stage and verify the new build, then restart and health-check Minecraft. If validation fails, Helix puts the old build back."
      : "Helix will back up and stage the verified build while keeping this server stopped. Its first later startup is not automatically health-validated or rolled back.";
  }
  if (server.status === "offline")
    return `Helix will back up ${server.name} and verify the archive. The server will stay stopped.`;
  if (server.status !== "online")
    return "Helix will check the server state before backing up. A stopped server stays stopped.";
  if (server.kind === "minecraft" && !isNativeMinecraft(server.software))
    return `Players stay connected during a live backup. Helix pauses saving, archives ${server.name}, then resumes saving before verification. If the console does not respond, Helix stops the server and restarts it after capture.`;
  return `Helix will stop ${server.name} briefly, archive a consistent copy, then bring it back online.`;
}

/** Memory the servers may use together compared with the machine's memory. */
export function memoryOvercommit(
  servers: Array<{ memoryLimitMb: number }>,
  hostMemoryBytes: number | null,
): { allocatedMb: number; hostMb: number } | null {
  if (hostMemoryBytes === null || hostMemoryBytes <= 0) return null;
  const allocatedMb = servers.reduce((total, server) => total + Math.max(0, server.memoryLimitMb), 0);
  const hostMb = Math.floor(hostMemoryBytes / (1024 * 1024));
  return allocatedMb > hostMb ? { allocatedMb, hostMb } : null;
}

export type BackupMutation = "create" | "restore" | "trash" | "undo";

export function canRunBackupMutation(
  mutation: BackupMutation,
  canManageServers: boolean,
  canManageBackups: boolean,
): boolean {
  if (mutation === "create") return canManageServers;
  return canManageBackups;
}

function actionLabel(action: ServerAction): string {
  return `${action.charAt(0).toUpperCase()}${action.slice(1)}`;
}

function completedUpdateDetail(job: BrokerJob): Record<string, unknown> | null {
  if (job.status !== "complete" || job.result === null || typeof job.result !== "object") {
    return null;
  }
  const result = job.result as Record<string, unknown>;
  return result.detail !== null && typeof result.detail === "object"
    ? (result.detail as Record<string, unknown>)
    : null;
}

function ServerActionDialog({
  server,
  action,
  csrfToken,
  onClose,
  onComplete,
  onSessionExpired,
  modpack = null,
  onViewSafetyBackup,
}: {
  server: ManagedServer;
  action: ServerAction;
  csrfToken: string;
  onClose: () => void;
  onComplete: () => Promise<void>;
  onSessionExpired: () => void;
  modpack?: NativeInstalledModpack | null;
  onViewSafetyBackup?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<BrokerJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [effectiveAction, setEffectiveAction] = useState<ServerAction>(action);
  const [killConfirm, setKillConfirm] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const label =
    effectiveAction === "update" && modpack !== null
      ? "Update modpack"
      : actionLabel(effectiveAction);
  const destructive = effectiveAction === "stop" || effectiveAction === "kill";
  const polling = useJobPolling({
    job,
    csrfToken,
    baseDelayMs: 900,
    onJob: (next) => {
      setCheckedAt(Date.now());
      setJob(next);
    },
    onComplete,
    onSessionExpired,
  });
  const queueAction = async (next: ServerAction): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const dispatch = await runServerAction(server.id, next, csrfToken);
      setEffectiveAction(next);
      setCheckedAt(null);
      setKillConfirm(false);
      if (dispatch.jobId === null) {
        await onComplete();
        onClose();
      } else {
        setJob({
          id: dispatch.jobId,
          kind: `server_${next}`,
          status: "queued",
          stage: "Queued",
          progressPercent: 0,
          createdAtUnixMs: Date.now(),
          updatedAtUnixMs: Date.now(),
          result: null,
          error: null,
        });
      }
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      setBusy(false);
    }
  };
  if (job !== null) {
    const active = job.status === "queued" || job.status === "running";
    const canClose = !active || polling.paused;
    const canEscapeWithKill =
      server.manager === "helix" &&
      active &&
      (effectiveAction === "stop" || effectiveAction === "restart");
    const updatingPack = effectiveAction === "update" && modpack !== null;
    const updateDetail = completedUpdateDetail(job);
    const backupId =
      typeof updateDetail?.backup_id === "string" &&
      /^\d{1,20}$/u.test(updateDetail.backup_id)
        ? updateDetail.backup_id
        : null;
    const alreadyCurrent = updateDetail?.already_current === true;
    const pendingError =
      typeof updateDetail?.pending_error === "string" ? updateDetail.pending_error : null;
    const appliedCount = Array.isArray(updateDetail?.applied_pending)
      ? updateDetail.applied_pending.length
      : 0;
    return (
      <Dialog
        title={
          job.status === "failed"
            ? `${label} failed`
            : job.status === "complete"
              ? `${label} complete`
              : `${label} in progress`
        }
        onClose={() => canClose && onClose()}
      >
        <div class="job-progress">
          <div class={`job-icon job-icon--${active && polling.paused ? "paused" : job.status}`}>
            <Icon
              name={
                job.status === "complete"
                  ? "check"
                  : job.status === "failed"
                    ? "warning"
                    : effectiveAction === "backup"
                      ? "backup"
                      : effectiveAction === "kill"
                        ? "kill"
                        : "activity"
              }
              size={26}
            />
          </div>
          <strong role="status">{formatJobStage(job.stage)}</strong>
          {active ? (
            <>
              <span>
                {effectiveAction === "kill"
                  ? "SIGKILL was requested. Closing this dialog will not interrupt it."
                  : `${server.name} · You can also track this job in Notifications.`}
              </span>
              <JobMeter
                key={job.id}
                job={job}
                label={label}
                modpack={updatingPack}
                checkedAt={checkedAt}
                paused={polling.paused}
                retrying={polling.error !== null}
                danger={effectiveAction === "kill"}
              />
            </>
          ) : (
            <>
              <span>
                {job.status === "complete"
                  ? updatingPack
                    ? alreadyCurrent
                      ? `${modpack.projectTitle} is already current. No backup or files were changed.`
                      : updateDetail?.runtime_validation_performed !== true || backupId === null
                        ? `${server.name} finished the update.`
                        : `${server.name} passed both startup checks.${updateDetail?.previous_state_restored === true ? " The server is stopped again." : ""} The safety backup is ready to restore.`
                    : effectiveAction === "backup"
                      ? updateDetail?.mode === "offline"
                        ? `Helix verified the backup of ${server.name}. The server stayed stopped.`
                        : `Helix verified the backup of ${server.name}.`
                      : pendingError !== null
                        ? `${server.name} is ready, but its staged file changes were not installed: ${pendingError}`
                        : appliedCount > 0
                          ? `${server.name} is ready with ${appliedCount} staged change${appliedCount === 1 ? "" : "s"} installed.`
                          : `${server.name} is ready.`
                  : (job.error ?? "Helix could not finish the action.")}
              </span>
              <small>{formatDuration(Math.max(0, (job.updatedAtUnixMs - job.createdAtUnixMs) / 1_000))} elapsed</small>
            </>
          )}
        </div>
        {updatingPack && <ModpackReport value={updateDetail} />}
        {canEscapeWithKill && killConfirm && (
          <div class="dialog-copy">
            <p>{serverActionDescription(server, "kill")}</p>
          </div>
        )}
        <InlineError message={polling.error ?? error} />
        <div class="dialog-actions">
          {polling.paused && (
            <button
              class="button button--quiet"
              type="button"
              onClick={polling.resume}
            >
              Resume status check
            </button>
          )}
          {canEscapeWithKill &&
            (killConfirm ? (
              <>
                <button
                  class="button button--quiet"
                  type="button"
                  disabled={busy}
                  onClick={() => setKillConfirm(false)}
                >
                  Keep waiting
                </button>
                <button
                  class="button button--danger"
                  type="button"
                  disabled={busy}
                  onClick={() => void queueAction("kill")}
                >
                  {busy ? "Queuing…" : "Kill now"}
                </button>
              </>
            ) : (
              <button
                class="button button--danger-quiet"
                type="button"
                onClick={() => setKillConfirm(true)}
              >
                Kill instead
              </button>
            ))}
          {backupId !== null && onViewSafetyBackup !== undefined && (
            <button
              class="button button--quiet"
              type="button"
              onClick={onViewSafetyBackup}
            >
              <Icon name="backup" size={15} />
              {effectiveAction === "backup" ? "View backup" : "View safety backup"}
            </button>
          )}
          <button
            class="button button--primary"
            type="button"
            disabled={!canClose}
            onClick={onClose}
          >
            Close
          </button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title={`${label} ${server.name}?`} onClose={onClose}>
      <div class="dialog-copy">
        <p>
          {action === "update" && modpack !== null
            ? `Helix will download and verify the newest compatible ${modpackCatalogName(modpack.provider)} release, stop the server cleanly, and create a full backup before changing any pack files. Worlds, player data, server settings, and locally edited configuration stay in place. Helix checks startup twice. If startup fails, Helix tries to restore the full backup. If recovery is incomplete, check the job in the bell menu before restarting.`
            : serverActionDescription(server, action)}
        </p>
        {action === "update" && modpack !== null && (
          <p>
            <strong>{modpack.projectTitle}</strong> · currently {modpack.versionNumber} · Minecraft {modpack.minecraftVersion} · {modpackLoaderName(modpack.loader)}
          </p>
        )}
      </div>
      <InlineError message={error} />
      <div class="dialog-actions">
        <button class="button button--quiet" type="button" onClick={onClose}>
          Cancel
        </button>
        <button
          class={`button ${destructive ? "button--danger" : "button--primary"}`}
          type="button"
          disabled={busy}
          onClick={() => void queueAction(action)}
        >
          {busy
            ? "Queuing…"
            : action === "update" && modpack !== null
              ? "Back up and update"
              : label}
        </button>
      </div>
    </Dialog>
  );
}

function ServerCpuHistory({ server }: { server: ManagedServer }) {
  const gradient = useId();
  const [samples, setSamples] = useState<number[]>([]);
  // A successful dashboard refresh replaces the server object. Unrelated
  // rerenders and failed polls retain it and must not add a sample.
  useEffect(() => {
    setSamples((history) => [...history.slice(-31), server.cpuPercent]);
  }, [server]);
  if (samples.length < 2) {
    return <span class="prism-server-plot">Collecting CPU samples…</span>;
  }
  const peak = Math.max(1, ...samples);
  const line = samples.map((value, index) => {
    const x = (index * 300) / (samples.length - 1);
    const y = 72 - (value / peak) * 65;
    return `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(" ");
  return (
    <svg
      class="prism-server-plot"
      viewBox="0 0 300 76"
      preserveAspectRatio="none"
      role="img"
      aria-label={`CPU usage over the last ${samples.length} readings`}
    >
      <defs>
        <linearGradient id={gradient} x2="0%" y2="100%">
          <stop stop-color="currentColor" stop-opacity=".38" />
          <stop offset="1" stop-color="currentColor" stop-opacity="0" />
        </linearGradient>
      </defs>
      <path d="M0 12H300M0 42H300M0 72H300" stroke="currentColor" stroke-opacity=".18" stroke-dasharray="3 4" />
      <path d={`${line}V76H0Z`} fill={`url(#${gradient})`} />
      <path d={line} fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round" />
    </svg>
  );
}

function ServerCard({
  server,
  csrfToken,
  canManageServers,
  onRefresh,
  onSessionExpired,
}: {
  server: ManagedServer;
  csrfToken: string;
  canManageServers: boolean;
  onRefresh: () => Promise<void>;
  onSessionExpired: () => void;
}) {
  const [pending, setPending] = useState<ServerAction | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const live = serverIsLive(server.status);
  const showStats = serverShowsRuntimeStats(server.status);
  const running = serverWorkloadIsRunning(server);
  const primaryAction = serverPrimaryLifecycleAction(server);
  const memoryPercent =
    server.memoryLimitMb > 0
      ? (server.memoryUsedMb / server.memoryLimitMb) * 100
      : 0;
  const confirmAction = (action: ServerAction): void => {
    if (!canManageServers) return;
    setMenuOpen(false);
    setPending(action);
  };
  const manageTitle = canManageServers
    ? undefined
    : "Requires games.manage permission";
  return (
    <article class="prism-server">
      <a class="prism-server-open" href={serverDetailHash(server.id)} aria-label={`Open ${server.name}`}>
        <div class="prism-server-top">
          <ServerArtwork server={server} />
          <span class={`prism-server-state prism-server-state--${serverStatusTone(server.status)}`}>
            <span class={`status-dot status-dot--${serverStatusTone(server.status)}`} />
            {serverStatusLabel(server.status, server.manager)}
          </span>
        </div>
        <h2>{server.name}<Icon name="chevron" size={17} /></h2>
        <p>
          {server.kind === "minecraft" && !/minecraft/iu.test(server.software) && "Minecraft · "}
          {server.software} {server.version}
        </p>
        <p class="prism-server-origin" title={server.instanceName}>
          {server.manager === "helix" ? "Helix" : "Imported · AMP"} · {server.instanceName}
        </p>
        {live ? (
          <>
            <div class="prism-server-reading">
              <span>CPU</span>
              <strong>{formatPercent(server.cpuPercent)}</strong>
            </div>
            <ServerCpuHistory server={server} />
          </>
        ) : (
          <span class="prism-server-plot prism-server-offline">No live activity</span>
        )}
      </a>
      <div class="prism-server-reading">
        <span>Memory</span>
        <strong>
          {showStats ? formatBytes(server.memoryUsedMb * 1024 * 1024) : ""}
          {showStats && server.memoryLimitMb > 0 && " / "}
          {server.memoryLimitMb > 0
            ? `${formatMemoryGiB(server.memoryLimitMb)}${showStats ? "" : " limit"}`
            : !showStats && "—"}
        </strong>
      </div>
      {live && server.memoryLimitMb > 0 && (
        <ProgressBar value={memoryPercent} tone={toneForPercent(memoryPercent)} />
      )}
      <div class="prism-server-reading">
        <span>Port <strong>{server.gamePort ?? "—"}</strong></span>
        {serverReportsTps(server) && (
          <span>
            TPS <InfoTip label="About TPS" text="Ticks per second. A healthy Minecraft server runs at 20 TPS. Some servers do not report this reading over RCON." />
            <strong>{live && server.tps !== null ? server.tps.toFixed(1) : "—"}</strong>
          </span>
        )}
      </div>
      <div class="prism-server-controls">
        <span class="prism-server-players">
          <Icon name="user" size={16} />
          {serverPlayerHeadline(server)} players
        </span>
        {primaryAction === "restart" ? (
          <button
            class="button button--quiet"
            type="button"
            disabled={!canManageServers}
            title={manageTitle}
            onClick={() => confirmAction("restart")}
          >
            <Icon name="restart" size={15} />
            Restart
          </button>
        ) : primaryAction === "start" ? (
          <button
            class="button button--primary"
            type="button"
            disabled={!canManageServers}
            title={manageTitle}
            onClick={() => confirmAction("start")}
          >
            <Icon name="play" size={15} />
            Start
          </button>
        ) : null}
        <div
          class={`menu-wrap server-more ${menuOpen ? "is-open" : ""}`}
          onFocusOut={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setMenuOpen(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && menuOpen) {
              setMenuOpen(false);
              event.currentTarget.querySelector("button")?.focus();
            }
          }}
        >
          <button
            class="icon-button"
            type="button"
            aria-label={`More actions for ${server.name}`}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            <Icon name="more" />
          </button>
          <div class="pop-menu">
            <button
              type="button"
              disabled={!canManageServers}
              title={manageTitle}
              onClick={() => {
                setMenuOpen(false);
                setAppearanceOpen(true);
              }}
            >
              <Icon name="edit" size={15} />
              Change icon
            </button>
            {server.manager === "helix" && (
              <button
                type="button"
                disabled={!canManageServers}
                title={manageTitle}
                onClick={() => confirmAction("backup")}
              >
                <Icon name="backup" size={15} />
                Backup
              </button>
            )}
            {server.manager === "helix" &&
              !/^(?:custom jar|calcite)$/iu.test(server.software.trim()) && (
              <button
                type="button"
                disabled={!canManageServers}
                title={manageTitle}
                onClick={() => confirmAction("update")}
              >
                <Icon name="update" size={15} />
                Update
              </button>
            )}
            {(running || (server.manager === "amp_import" && server.panelRunning)) && (
              <button
                class="danger-link"
                type="button"
                disabled={!canManageServers}
                title={manageTitle}
                onClick={() => confirmAction("stop")}
              >
                <Icon name="stop" size={15} />
                Stop
              </button>
            )}
            {running && server.manager === "helix" && (
              <button
                class="danger-link"
                type="button"
                disabled={!canManageServers}
                title={manageTitle}
                onClick={() => confirmAction("kill")}
              >
                <Icon name="kill" size={15} />
                Kill
              </button>
            )}
          </div>
        </div>
      </div>
      {pending !== null && (
        <ServerActionDialog
          server={server}
          action={pending}
          csrfToken={csrfToken}
          onClose={() => setPending(null)}
          onComplete={onRefresh}
          onSessionExpired={onSessionExpired}
        />
      )}
      {appearanceOpen && (
        <ServerIconDialog
          server={server}
          csrfToken={csrfToken}
          onClose={() => setAppearanceOpen(false)}
          onSaved={onRefresh}
          onSessionExpired={onSessionExpired}
        />
      )}
    </article>
  );
}

type NativeServerTab =
  | "overview"
  | "console"
  | "settings"
  | "files"
  | "backups"
  | "logs"
  | "players"
  | "performance"
  | "marketplace"
  | "advanced";

const preloadServerTool: Partial<Record<NativeServerTab, () => void>> = {
  files: ServerFiles.preload,
  players: PlayerAnalyticsPanel.preload,
  advanced: ServerTransferCard.preload,
  marketplace: preloadMarketplaceRoute,
};

const nativeServerTabs: ReadonlyArray<{
  id: NativeServerTab;
  label: string;
  icon: IconName;
}> = [
  { id: "overview", label: "Overview", icon: "overview" },
  { id: "console", label: "Console", icon: "console" },
  { id: "settings", label: "Settings", icon: "settings" },
  { id: "files", label: "Files", icon: "folder" },
  { id: "backups", label: "Backups", icon: "backup" },
  { id: "logs", label: "Logs", icon: "logs" },
  { id: "players", label: "Players", icon: "user" },
  { id: "performance", label: "Performance", icon: "performance" },
  { id: "marketplace", label: "Marketplace", icon: "search" },
  { id: "advanced", label: "Advanced", icon: "advanced" },
];

export function supportsMarketplaceSoftware(software: string): boolean {
  return /^(?:paper|purpur|folia|leaves|fabric|forge|neoforge|quilt|pufferfish|calcite|hytale)$/iu.test(software.trim());
}

// Keep drafts local to the mounted Servers page. Never persist console input.
type ServerDrafts = {
  commands: Map<string, string>;
  settings: Map<string, MinecraftSettings>;
};

const ConsoleRow = memo(function ConsoleRow({ entry, minecraft, clock }: {
  entry: ConsoleHistoryEntry;
  minecraft: boolean;
  clock: Intl.DateTimeFormat;
}) {
  const date = entry.timestamp ?? entry.timestampUnixMs;
  const parsed = date === null ? null : new Date(date);
  const time = parsed && Number.isFinite(parsed.getTime()) ? clock.format(parsed) : entry.timestamp;
  if (entry.kind === "boot")
    return (
      <div class="console-marker console-marker--boot">
        <Icon name="restart" size={14} />
        <span>
          <strong>{minecraft ? "Minecraft boot" : "Server boot"}</strong>
          <small>
            {entry.bootStartedAt ?? time ?? "Recorded boot boundary"}
          </small>
        </span>
      </div>
    );
  if (entry.kind === "command")
    return (
      <div class="console-marker console-marker--command">
        <span>&gt;</span>
        <code>{entry.text.replace(/^\[helix \d+\] > \/?/u, "")}</code>
        {time !== null && <time>{time}</time>}
      </div>
    );
  if (entry.kind === "command_response")
    return (
      <div class="console-marker console-marker--response">
        <span>↳</span>
        <pre><ConsoleText text={entry.text.replace(/^\[helix \d+\] < ?/u, "")} /></pre>
        {time !== null && <time>{time}</time>}
      </div>
    );
  const outputText =
    entry.timestamp !== null && entry.text.startsWith(entry.timestamp)
      ? entry.text.slice(entry.timestamp.length).trimStart()
      : entry.text;
  return (
    <div class="console-output-line">
      {time !== null && <time>{time}</time>}
      <pre><ConsoleText text={outputText} /></pre>
    </div>
  );
});

const ConsoleRows = memo(function ConsoleRows({ entries, minecraft, hideStatusChecks }: {
  entries: ConsoleHistoryEntry[];
  minecraft: boolean;
  hideStatusChecks: boolean;
}) {
  const clock = useMemo(() => new Intl.DateTimeFormat([], {
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }), []);
  const visible = minecraft && hideStatusChecks
    ? entries.filter((entry) => entry.kind !== "output" || !isHelixStatusCheckLine(entry.text))
    : entries;
  if (visible.length === 0) return (
    <div class="console-empty">
      <strong>Only status checks on this page</strong>
      <span>Turn off “Hide Helix status checks” to show them.</span>
    </div>
  );
  return <>{visible.map((entry, index) => (
    <ConsoleRow key={index} entry={entry} minecraft={minecraft} clock={clock} />
  ))}</>;
});

const CrashDoctor = serverTool("Crash Doctor", () => import("./crash-doctor").then(m => m.CrashDoctor));

export function ConsolePanel({
  drafts,
  detail,
  csrfToken,
  canManageServers,
  onSessionExpired,
}: {
  drafts: ServerDrafts;
  detail: NativeServerDetail;
  csrfToken: string;
  canManageServers: boolean;
  onSessionExpired: () => void;
}) {
  const [command, setCommand] = useState(() => drafts.commands.get(detail.id) ?? "");
  const [{ entries, nextCursor: olderCursor }, setWindow] = useState<HistoryWindow>({ entries: [], nextCursor: null });
  const hasMore = olderCursor !== null;
  const [retention, setRetention] = useState<ConsoleHistoryPage["retention"]>({
    maximumBytes: detail.consoleHistory.retentionBytes,
    files: detail.consoleHistory.retentionFiles,
    scope: detail.consoleHistory.scope,
  });
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [live, setLive] = useState(true);
  const [hideStatusChecks, setHideStatusChecks] = useState(true);
  const [doctorOpen, setDoctorOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [commandNotice, setCommandNotice] = useState<string | null>(null);
  const historyController = useRef<AbortController | null>(null);
  const consoleRef = useRef<HTMLDivElement>(null);
  const followLatestRef = useRef(true);
  const restoreScrollRef = useRef<{ height: number; top: number } | null>(null);
  const [atLatest, setAtLatest] = useState(true);

  const history = useMemo(() => {
    return createPoll(
      (signal) => getServerLogHistory(detail.id, csrfToken, null, 200, signal),
      (page) => {
        if (!followLatestRef.current) return;
        setWindow((current) => followConsoleTail(current, page));
        setRetention((current) => current.files === page.retention.files &&
          current.maximumBytes === page.retention.maximumBytes ? current : page.retention);
        setError(null);
        setLoadingHistory(false);
      },
      (requestError) => {
        if (isSessionError(requestError)) onSessionExpired();
        else setError(describeError(requestError));
        setLoadingHistory(false);
      },
    );
  }, [csrfToken, detail.id, onSessionExpired]);

  useEffect(() => {
    const controller = new AbortController();
    historyController.current = controller;
    followLatestRef.current = true;
    setAtLatest(true);
    setWindow({ entries: [], nextCursor: null });
    setLoadingHistory(true);
    setLoadingOlder(false);
    void history.tick();
    return () => {
      controller.abort();
      history.stop();
    };
  }, [history]);
  useEffect(() => {
    if (live && atLatest && !loadingOlder) {
      void history.tick();
      return pollWhenVisible(history.tick, 2_000);
    }
  }, [live, atLatest, history, loadingOlder]);

  useLayoutEffect(() => {
    const screen = consoleRef.current;
    if (screen === null) return;
    const restore = restoreScrollRef.current;
    if (restore !== null) {
      screen.scrollTop = restore.top + (screen.scrollHeight - restore.height);
      restoreScrollRef.current = null;
      return;
    }
    if (followLatestRef.current) {
      screen.scrollTop = screen.scrollHeight;
      setAtLatest(true);
    }
  }, [entries, loadingHistory, hideStatusChecks]);

  const loadOlder = async (): Promise<void> => {
    const signal = historyController.current?.signal;
    if (olderCursor === null || loadingOlder || !signal || signal.aborted) return;
    setLoadingOlder(true);
    setError(null);
    try {
      const page = await getServerLogHistory(
        detail.id,
        csrfToken,
        olderCursor,
        200,
        signal,
      );
      if (signal.aborted) return;
      const screen = consoleRef.current;
      if (screen !== null)
        restoreScrollRef.current = {
          height: screen.scrollHeight,
          // From the tail, show the end of the older page. Restoring the
          // bottom would immediately resume polling and hide those entries.
          top: followLatestRef.current ? -0.8 * screen.clientHeight : screen.scrollTop,
        };
      followLatestRef.current = false;
      setAtLatest(false);
      setWindow((current) => current.nextCursor === olderCursor ? {
        entries: prependOlderConsoleHistory(current.entries, page.entries),
        nextCursor: page.nextCursor,
      } : current);
      setRetention(page.retention);
    } catch (requestError) {
      if (signal.aborted) return;
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      if (!signal.aborted) setLoadingOlder(false);
    }
  };

  const submit = async (quickCommand?: string): Promise<void> => {
    if (commandDisabled || serverIdFromHash(window.location.hash) !== detail.id) return;
    const next = (quickCommand ?? command).trim().replace(/^\//, "");
    if (next.length === 0) return;
    followLatestRef.current = true;
    setAtLatest(true);
    setBusy(true);
    setError(null);
    setCommandNotice(null);
    try {
      const result = await sendConsoleCommand(detail.id, next, csrfToken);
      if (quickCommand === undefined && drafts.commands.get(detail.id) === command) {
        drafts.commands.delete(detail.id);
        setCommand("");
      }
      if (!result.historyRecorded)
        setCommandNotice(
          result.response.length === 0
            ? "The command completed, but Helix could not retain it in console history."
            : `The command completed, but history retention failed. Response: ${result.response}`,
        );
      await history.refresh();
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      setBusy(false);
    }
  };
  const commandDisabled =
    !canManageServers || detail.status !== "online" || busy;
  const commandTitle = canManageServers
    ? undefined
    : "Requires games.manage permission";
  return (
    <>
    <section class="server-tool server-console">
      <div class="tool-head">
        <div>
          <h2>
            Persistent console{" "}
            <InfoTip text={`History survives closed tabs and restarts. Helix keeps up to ${formatBytes(retention.maximumBytes)} in ${retention.files} files on the host, removing the oldest output first.`} />
          </h2>
          <p>
            {detail.kind !== "minecraft"
              ? "This dedicated server has no RCON command channel. This view follows the container log."
              : "Commands go over RCON on 127.0.0.1 only — that is loopback, the host talking to itself. Players never use this port. Output stays available across dashboard sessions."}
          </p>
        </div>
        {detail.kind === "minecraft" && (
        <div class="quick-commands">
          <button
            type="button"
            disabled={commandDisabled}
            title={commandTitle}
            onClick={() => void submit("list")}
          >
            List players
          </button>
          <button
            type="button"
            disabled={commandDisabled}
            title={commandTitle}
            onClick={() => void submit("save-all flush")}
          >
            Save world
          </button>
          <button
            type="button"
            disabled={commandDisabled}
            title={commandTitle}
            onClick={() => void submit("whitelist list")}
          >
            Whitelist
          </button>
        </div>
        )}
      </div>
      <InlineError message={error} />
      {commandNotice !== null && (
        <div class="console-retention-warning" role="status">
          <Icon name="warning" size={14} />
          {commandNotice}
        </div>
      )}
      <div class="console-history-toolbar">
        <div>
          {detail.kind === "minecraft" && (
            <button class="button button--quiet" type="button" aria-haspopup="dialog"
              onClick={() => setDoctorOpen(true)}>
              <Icon name="activity" size={15} />Crash Doctor
            </button>
          )}
          <button
            class="button button--quiet"
            type="button"
            disabled={!hasMore || loadingOlder}
            onClick={() => void loadOlder()}
          >
            {loadingOlder
              ? "Loading…"
              : hasMore
                ? "Load older"
                : "Oldest retained entry"}
          </button>
          {!atLatest && (
            <button
              class="button button--quiet"
              type="button"
              onClick={() => {
                const screen = consoleRef.current;
                followLatestRef.current = true;
                setAtLatest(true);
                if (screen !== null) screen.scrollTop = screen.scrollHeight;
              }}
            >
              Jump to latest
            </button>
          )}
          <span>
            {formatBytes(retention.maximumBytes)} across {retention.files}{" "}
            rotated files · per server
          </span>
        </div>
        <label>
          <input
            class="toggle-input"
            type="checkbox"
            checked={live}
            onChange={(event) => setLive(event.currentTarget.checked)}
          />
          <span>{live && !atLatest ? "Paused while reading" : "Live updates"}</span>
        </label>
        {detail.kind === "minecraft" && (
          <label title="Helix checks the server over RCON once a minute, which Minecraft logs as two lines.">
            <input
              class="toggle-input"
              type="checkbox"
              checked={hideStatusChecks}
              onChange={(event) => setHideStatusChecks(event.currentTarget.checked)}
            />
            <span>Hide Helix status checks</span>
          </label>
        )}
      </div>
      <div
        ref={consoleRef}
        class="console-screen console-screen--history"
        role="log"
        aria-live={live && atLatest ? "polite" : "off"}
        aria-busy={loadingHistory}
        onScroll={(event) => {
          const screen = event.currentTarget;
          const nextAtLatest =
            screen.scrollHeight - screen.scrollTop - screen.clientHeight <= 48;
          followLatestRef.current = nextAtLatest;
          setAtLatest(nextAtLatest);
        }}
      >
        {loadingHistory ? (
          <div class="console-empty">
            <Icon name="refresh" class="is-spinning" />
            <strong>Loading retained history</strong>
            <span>Reading the newest console page from this server.</span>
          </div>
        ) : entries.length === 0 ? (
          <div class="console-empty">
            <Icon name="console" />
            <strong>{error ? "History unavailable" : "No retained output yet"}</strong>
            {!error && <span>Start the server or run a command to create the first entry.</span>}
          </div>
        ) : (
          <ConsoleRows entries={entries} minecraft={detail.kind === "minecraft"} hideStatusChecks={hideStatusChecks} />
        )}
      </div>
      <div class="console-retention-note">
        <Icon name="backup" size={14} />
        <span>
          <strong>History survives closed tabs and dashboard restarts.</strong>
          <small>
            Helix retains up to {formatBytes(retention.maximumBytes)} in{" "}
            {retention.files} files for this server, then removes the oldest
            output first.
          </small>
        </span>
      </div>
      {detail.kind !== "minecraft" ? (
        <p class="console-retention-note">
          <Icon name="info" size={14} />
          <span>
            <strong>No command console for this game.</strong>
            <small>
              Use Files for host settings and restart the server after edits.
            </small>
          </span>
        </p>
      ) : (
      <form
        class="console-command"
        onSubmit={(event) => {
          event.preventDefault();
          if (canManageServers) void submit();
        }}
      >
        <span>&gt;</span>
        <input
          value={command}
          onInput={(event) => {
            const text = event.currentTarget.value;
            if (text) drafts.commands.set(detail.id, text);
            else drafts.commands.delete(detail.id);
            setCommand(text);
          }}
          disabled={commandDisabled}
          title={commandTitle}
          placeholder={
            !canManageServers
              ? "This account can view history but cannot run commands"
              : detail.status === "online"
                ? "Enter a command without /"
                : "Start the server to use the console"
          }
          maxlength={512}
          autocomplete="off"
          spellcheck={false}
        />
        <button
          class="button button--primary"
          type="submit"
          disabled={commandDisabled || command.trim().length === 0}
          title={commandTitle}
        >
          {busy ? "Sending…" : "Run"}
        </button>
      </form>
      )}
    </section>
    {doctorOpen && detail.kind === "minecraft" && (
      <Dialog title="Crash Doctor" wide onClose={() => setDoctorOpen(false)}>
        <CrashDoctor key={detail.id} detail={detail} csrfToken={csrfToken} onSessionExpired={onSessionExpired} />
      </Dialog>
    )}
    </>
  );
}

export function minecraftPvpUsesGameRule(software: string, version: string): boolean {
  if (software.toLowerCase() === "pumpkin") return false;
  const parts = version.split(".").map(Number);
  const [major, minor, patch = 0] = parts;
  const legacy = parts.length >= 2 && parts.length <= 3 && parts.every(Number.isInteger) && major === 1 && minor !== undefined &&
    (minor < 21 || (minor === 21 && patch < 9));
  return !legacy;
}

export function SettingsPanel({
  drafts,
  detail,
  csrfToken,
  servers,
  canManageServers,
  canManageNetwork,
  restartSuccessRevision,
  onRestart,
  onSaved,
  onSessionExpired,
}: {
  drafts?: ServerDrafts;
  detail: NativeServerDetail & { settings: MinecraftSettings };
  csrfToken: string;
  servers: ManagedServer[];
  canManageServers: boolean;
  canManageNetwork: boolean;
  restartSuccessRevision: number;
  onRestart: () => void;
  onSaved: () => Promise<void> | void;
  onSessionExpired: () => void;
}) {
  const [settings, setSettings] = useState(() => drafts?.settings.get(detail.id) ?? detail.settings);
  const [saved, setSaved] = useState(detail.settings);
  const [busy, setBusy] = useState(false);
  const [restartPending, setRestartPending] = useState(false);
  const [changedFields, setChangedFields] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const observedRestartSuccess = useRef(restartSuccessRevision);
  const pvpUsesGameRule = minecraftPvpUsesGameRule(detail.software, detail.minecraftVersion);
  const dirty = JSON.stringify(settings) !== JSON.stringify(saved);
  const savedRestartPending = restartPending || (detail.status === "online" && detail.configChanges?.state === "changed" && detail.configChanges.files.includes("server.properties"));
  const conflict = dirty && settings.expectedRevision !== detail.settings.expectedRevision;
  const canSave = canManageServers && dirty && !conflict && !busy && settings.motd.trim().length > 0 &&
    Number.isFinite(settings.gamePort) && settings.gamePort >= 1024 && Number.isFinite(settings.memoryMb);
  const restartFields = new Set(settings.restartBehavior.restartRequiredFields);
  const update = <K extends keyof MinecraftSettings>(
    key: K,
    value: MinecraftSettings[K],
  ): void => {
    const next = { ...settings, [key]: value };
    if (JSON.stringify(next) === JSON.stringify(saved)) drafts?.settings.delete(detail.id);
    else drafts?.settings.set(detail.id, next);
    setSettings(next);
  };
  const settingKeys: Record<MinecraftSettingField, keyof MinecraftSettings> = {
    motd: "motd", game_mode: "gameMode", difficulty: "difficulty", max_players: "maxPlayers",
    view_distance: "viewDistance", simulation_distance: "simulationDistance", player_idle_timeout: "playerIdleTimeout",
    online_mode: "onlineMode", pvp: "pvp", allow_flight: "allowFlight", white_list: "whiteList",
    enforce_white_list: "enforceWhiteList", spawn_protection: "spawnProtection", game_port: "gamePort", memory_mb: "memoryMb",
  };
  const restartLabel = (field: MinecraftSettingField): ComponentChildren =>
    restartFields.has(field) && (settings[settingKeys[field]] !== saved[settingKeys[field]] || (restartPending && changedFields.includes(field)))
      ? <em class="restart-field" title="This saved value takes effect after a server restart">Restart</em> : null;
  const save = async (restartAfterSave = false): Promise<void> => {
    if (!canSave || serverIdFromHash(window.location.hash) !== detail.id) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await saveServerSettings(detail.id, settings, csrfToken);
      if (drafts?.settings.get(detail.id) === settings) drafts.settings.delete(detail.id);
      setSettings(result.settings);
      setSaved(result.settings);
      if (result.changed) {
        setChangedFields(current => result.restartRequired ? [...new Set([...current, ...result.changedFields])] : []);
        setRestartPending(result.restartRequired);
        const notes = [result.exposureNote, result.exposureWarning].filter(
          (value): value is string => value !== null && value.length > 0,
        );
        if (result.containerRepublished) {
          if (result.changedFields.includes("memory_mb")) {
            notes.unshift(
              `Allocated memory is now ${formatMemoryGiB(result.settings.memoryMb)}. The container was rebound with that limit.`,
            );
          }
          if (result.changedFields.includes("game_port")) {
            notes.unshift(
              `Published port is now ${result.settings.gamePort}. The container was rebound to that port.`,
            );
          }
        }
        setNotice(notes.length > 0 ? notes.join(" ") : null);
        await onSaved();
      }
      if (restartAfterSave && !result.containerRepublished) onRestart();
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (observedRestartSuccess.current === restartSuccessRevision) return;
    observedRestartSuccess.current = restartSuccessRevision;
    setRestartPending(false);
    setChangedFields([]);
    if (!dirty) {
      setSettings(detail.settings);
      setSaved(detail.settings);
    }
  }, [restartSuccessRevision]);
  useEffect(() => {
    if (dirty || busy) return;
    setSettings(detail.settings);
    setSaved(detail.settings);
  }, [detail.settings.expectedRevision, detail.settings.memoryMb, dirty, busy]);
  useEffect(() => {
    if (detail.status !== "online" || detail.configChanges?.state === "no_changes") {
      setRestartPending(false);
      setChangedFields([]);
    }
  }, [detail.status, detail.configChanges?.state]);
  const manageTitle = canManageServers
    ? undefined
    : "Requires games.manage permission";
  return (
    <section class="server-tool settings-panel">
      <div class="tool-head">
        <div>
          <h2>
            Minecraft settings{" "}
            <InfoTip text={settings.restartBehavior.message} />
          </h2>
          <p>
            Save changes to <code>server.properties</code>, then restart when you’re ready to apply them.
          </p>
        </div>
      </div>
      <ServerFault
        message={error}
        csrfToken={csrfToken}
        servers={servers}
        canManageNetwork={canManageNetwork}
        onSessionExpired={onSessionExpired}
      />
      {notice !== null && (
        <p class="settings-port-note" role="status">
          {notice}
        </p>
      )}
      <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <div class="settings-grid">
        <label class="field field--wide">
          <span>Message of the day {restartLabel("motd")}</span>
          <input
            maxlength={128}
            value={settings.motd}
            disabled={!canManageServers}
            title={manageTitle}
            onInput={(event) => update("motd", event.currentTarget.value)}
          />
        </label>
        <label class="field">
          <span>
            Game port {restartLabel("game_port")}{" "}
            <InfoTip text="Helix rebinds the published container when this changes. Public access on the old port is removed. AMP-claimed ports stay with AMP." />
          </span>
          <input
            type="number"
            min={1024}
            max={65_535}
            value={settings.gamePort}
            disabled={!canManageServers}
            title={manageTitle}
            onInput={(event) => {
              const value = event.currentTarget.valueAsNumber;
              if (Number.isFinite(value)) update("gamePort", value);
            }}
          />
        </label>
        <label class="field">
          <span>
            Memory {restartLabel("memory_mb")}{" "}
            <InfoTip text="Helix rebinds the published container when this changes so Java and Docker both get the new limit." />
          </span>
          <MemoryInput
            id="settings-memory"
            value={settings.memoryMb}
            {...memoryBoundsForKind("minecraft")}
            disabled={!canManageServers}
            title={manageTitle}
            onChange={(value) => update("memoryMb", value)}
          />
        </label>
        <label class="field">
          <span>Game mode {restartLabel("game_mode")}</span>
          <select
            value={settings.gameMode}
            disabled={!canManageServers}
            title={manageTitle}
            onChange={(event) =>
              update(
                "gameMode",
                event.currentTarget.value as MinecraftSettings["gameMode"],
              )
            }
          >
            <option value="survival">Survival</option>
            <option value="creative">Creative</option>
            <option value="adventure">Adventure</option>
            <option value="spectator">Spectator</option>
          </select>
        </label>
        <label class="field">
          <span>Difficulty {restartLabel("difficulty")}</span>
          <select
            value={settings.difficulty}
            disabled={!canManageServers}
            title={manageTitle}
            onChange={(event) =>
              update(
                "difficulty",
                event.currentTarget.value as MinecraftSettings["difficulty"],
              )
            }
          >
            <option value="peaceful">Peaceful</option>
            <option value="easy">Easy</option>
            <option value="normal">Normal</option>
            <option value="hard">Hard</option>
          </select>
        </label>
        <label class="field">
          <span>Maximum players {restartLabel("max_players")}</span>
          <input
            type="number"
            min={1}
            max={10_000}
            value={settings.maxPlayers}
            disabled={!canManageServers}
            title={manageTitle}
            onInput={(event) =>
              update("maxPlayers", event.currentTarget.valueAsNumber)
            }
          />
        </label>
        <label class="field">
          <span>Idle kick (minutes) {restartLabel("player_idle_timeout")}</span>
          <input
            type="number"
            min={0}
            max={65_535}
            value={settings.playerIdleTimeout}
            disabled={!canManageServers || detail.software.toLowerCase() === "pumpkin"}
            title={manageTitle}
            onInput={(event) =>
              update("playerIdleTimeout", event.currentTarget.valueAsNumber)
            }
          />
        </label>
        <label class="field">
          <span>View distance {restartLabel("view_distance")}</span>
          <input
            type="number"
            min={2}
            max={32}
            value={settings.viewDistance}
            disabled={!canManageServers}
            title={manageTitle}
            onInput={(event) =>
              update("viewDistance", event.currentTarget.valueAsNumber)
            }
          />
        </label>
        <label class="field">
          <span>Simulation distance {restartLabel("simulation_distance")}</span>
          <input
            type="number"
            min={2}
            max={32}
            value={settings.simulationDistance}
            disabled={!canManageServers}
            title={manageTitle}
            onInput={(event) =>
              update("simulationDistance", event.currentTarget.valueAsNumber)
            }
          />
        </label>
        <label class="field">
          <span>Spawn protection {restartLabel("spawn_protection")}</span>
          <input
            type="number"
            min={0}
            max={65_535}
            value={settings.spawnProtection}
            disabled={!canManageServers || detail.software.toLowerCase() === "pumpkin"}
            title={manageTitle}
            onInput={(event) =>
              update("spawnProtection", event.currentTarget.valueAsNumber)
            }
          />
        </label>
      </div>
      {detail.software.toLowerCase() === "calcite" && <p class="settings-port-note">Calcite is experimental. Java Edition clients use the game TCP port. Keep a backup before changing world settings or data packs.</p>}
      {detail.software.toLowerCase() === "pumpkin" && <p class="settings-port-note">Pumpkin settings are saved to pumpkin.toml. Idle kick, spawn protection, and allow-flight are unavailable in this API. The game port above is Java TCP; Bedrock uses its separately reserved TCP/UDP port {detail.queryPort}. Advanced options and native plugins are available through Files. Paper/Forge/Fabric add-ons need a separate compatible bridge.</p>}
      <div class="toggle-grid">
        {(
          [
            {
              key: "onlineMode",
              field: "online_mode",
              title: "Online authentication",
              detail:
                "Verify players with Mojang. Keep this on for public or internet-facing servers.",
            },
            {
              key: "pvp",
              field: "pvp",
              title: "Player combat",
              detail: "Allow players to damage one another.",
            },
            {
              key: "allowFlight",
              field: "allow_flight",
              title: "Allow flight",
              detail:
                "Prevent flight-related kicks. This does not grant flying; players still need a mod, plugin, or Creative mode.",
            },
            {
              key: "whiteList",
              field: "white_list",
              title: "Whitelist",
              detail: "Only approved players can join.",
            },
            {
              key: "enforceWhiteList",
              field: "enforce_white_list",
              title: "Enforce whitelist",
              detail: "Remove online players when they are no longer approved.",
            },
          ] as const
        ).map((item) => item.key === "pvp" && pvpUsesGameRule ? (
          <div class="setting-toggle" key={item.key}><span><strong>Player combat · Game rule</strong><small>This version does not use the pvp property. In Console, use <code>gamerule pvp</code> to read it, or <code>gamerule pvp true</code> / <code>gamerule pvp false</code> to change it without restarting.</small></span></div>
        ) : (
          <label class="setting-toggle" key={item.key}>
            <input
              type="checkbox"
              checked={settings[item.key]}
              disabled={!canManageServers || (detail.software.toLowerCase() === "pumpkin" && item.key === "allowFlight")}
              title={manageTitle}
              onChange={(event) =>
                update(item.key, event.currentTarget.checked)
              }
            />
            <span>
              <strong>
                {item.title} {restartLabel(item.field)}
              </strong>
              <small>{item.detail}</small>
            </span>
            <i />
          </label>
        ))}
      </div>
      <div class="settings-footer">
        <span>
          {!canManageServers
            ? "View only · games.manage is required to change settings"
            : conflict
              ? "Server settings changed. Copy your edits before discarding to load the latest settings."
            : dirty
              ? "Unsaved changes"
              : savedRestartPending
                ? "Saved · restart when ready"
                : "Settings match the saved file"}
        </span>
        <button
          class="button button--primary"
          type="button"
          disabled={!canSave}
          title={manageTitle}
          onClick={() => void save()}
        >
          {busy ? "Saving…" : "Save settings"}
        </button>
        {dirty && <button class="button button--quiet" type="button" disabled={!canSave} onClick={() => void save(true)}>Save &amp; restart</button>}
        {dirty && <button class="button button--quiet" type="button" disabled={busy} onClick={() => { drafts?.settings.delete(detail.id); setSettings(detail.settings); setSaved(detail.settings); setError(null); }}>Discard edits</button>}
      </div>
      </fieldset>
    </section>
  );
}

function AllocatedMemoryEditor({
  detail,
  csrfToken,
  canManageServers,
  otherServersMb = 0,
  hostMemoryBytes = null,
  onSaved,
  onSessionExpired,
}: {
  detail: NativeServerDetail;
  csrfToken: string;
  canManageServers: boolean;
  otherServersMb?: number;
  hostMemoryBytes?: number | null;
  onSaved: () => Promise<void> | void;
  onSessionExpired: () => void;
}) {
  const [memoryMb, setMemoryMb] = useState(detail.memoryLimitMb);
  const overcommit = memoryOvercommit(
    [{ memoryLimitMb: memoryMb }, { memoryLimitMb: otherServersMb }],
    hostMemoryBytes,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    setMemoryMb(detail.memoryLimitMb);
  }, [detail.memoryLimitMb]);
  const dirty = memoryMb !== detail.memoryLimitMb;
  const manageTitle = canManageServers
    ? undefined
    : "Requires games.manage permission";
  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await setNativeMemory(detail.id, memoryMb, csrfToken);
      setMemoryMb(result.memoryMb);
      if (result.changed) {
        setNotice(
          `Allocated memory is now ${formatMemoryGiB(result.memoryMb)}. The container was rebound with that limit.`,
        );
        await onSaved();
      }
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="allocated-memory-editor">
      <label class="field">
        <span>
          Allocated memory{" "}
          <InfoTip text="Helix rebinds the published container when this changes so the new limit is actually used." />
        </span>
        <MemoryInput
          id={`memory-${detail.id}`}
          value={memoryMb}
          {...memoryBoundsForKind(detail.kind)}
          disabled={!canManageServers || busy}
          title={manageTitle}
          onChange={setMemoryMb}
        />
      </label>
      <button
        class="button button--primary"
        type="button"
        disabled={!canManageServers || !dirty || busy}
        title={manageTitle}
        onClick={() => void save()}
      >
        {busy ? "Saving…" : "Save memory"}
      </button>
      {overcommit !== null && (
        <p class="settings-port-note memory-overcommit" role="status">
          With this setting, servers may use {formatMemoryGiB(overcommit.allocatedMb)} together on a machine with{" "}
          {formatMemoryGiB(overcommit.hostMb)}. That works only while they are not all busy at once.
        </p>
      )}
      <InlineError message={error} />
      {notice !== null && (
        <p class="settings-port-note" role="status">
          {notice}
        </p>
      )}
    </div>
  );
}

function AllocatedCpuEditor({
  detail,
  csrfToken,
  canManageServers,
  logicalCores,
  onSaved,
  onSessionExpired,
}: {
  detail: NativeServerDetail;
  csrfToken: string;
  canManageServers: boolean;
  logicalCores: number;
  onSaved: () => Promise<void> | void;
  onSessionExpired: () => void;
}) {
  const [cpuMillis, setCpuMillis] = useState(detail.cpuLimitMillis);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    setCpuMillis(detail.cpuLimitMillis);
  }, [detail.cpuLimitMillis]);
  const dirty = cpuMillis !== detail.cpuLimitMillis;
  const manageTitle = canManageServers
    ? undefined
    : "Requires games.manage permission";
  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await setNativeCpu(detail.id, cpuMillis, csrfToken);
      setCpuMillis(result.cpuMillis);
      if (result.changed) {
        setNotice(
          `CPU cap is now ${formatCpuLimit(result.cpuMillis)}. The container was rebound with that limit.`,
        );
        await onSaved();
      }
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="allocated-memory-editor allocated-cpu-editor">
      <label class="field">
        <span>
          CPU cap{" "}
          <InfoTip text="Helix rebinds the published container when this changes so Docker --cpus actually applies." />
        </span>
        <select
          value={cpuMillis}
          disabled={!canManageServers || busy}
          title={manageTitle}
          onChange={(event) => setCpuMillis(Number(event.currentTarget.value))}
        >
          {cpuLimitOptionsForCurrent(logicalCores, cpuMillis).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <button
        class="button button--primary"
        type="button"
        disabled={!canManageServers || !dirty || busy}
        title={manageTitle}
        onClick={() => void save()}
      >
        {busy ? "Saving…" : "Save CPU"}
      </button>
      <InlineError message={error} />
      {notice !== null && (
        <p class="settings-port-note" role="status">
          {notice}
        </p>
      )}
    </div>
  );
}

const ProcessLogText = memo(ConsoleText);

function LogsPanel({
  detail,
  csrfToken,
}: {
  detail: NativeServerDetail;
  csrfToken: string;
}) {
  const [snapshot, setSnapshot] = useState<ServerLogSnapshot | null>(null);
  const [live, setLive] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const logs = useMemo(() => createPoll(
    (signal) => getServerLogs(detail.id, csrfToken, signal),
    (result) => {
      setSnapshot(result);
      setError(null);
    },
    (requestError) => setError(describeError(requestError)),
  ), [csrfToken, detail.id]);
  useEffect(() => {
    void logs.tick();
    return logs.stop;
  }, [logs]);
  useEffect(() => {
    if (live) return pollWhenVisible(logs.tick, 4_000);
  }, [live, logs]);
  const logText = useMemo(() => snapshot?.lines.join("\n") ?? "", [snapshot]);
  return (
    <section class="server-tool logs-panel">
      <div class="tool-head">
        <div>
          <h2>Process logs</h2>
          <p>The most recent 500 lines from the isolated workload.</p>
        </div>
        <div class="log-actions">
          <label>
            <input
              class="toggle-input"
              type="checkbox"
              checked={live}
              onChange={(event) => setLive(event.currentTarget.checked)}
            />{" "}
            Live
          </label>
          <button
            class="button button--quiet"
            type="button"
            onClick={() => void logs.tick()}
          >
            <Icon name="refresh" size={15} />
            Refresh
          </button>
        </div>
      </div>
      <InlineError message={error} />
      <pre class="log-screen">
        {snapshot === null
          ? error ? "Logs unavailable" : "Loading logs…"
          : snapshot.lines.length === 0
            ? "No log output yet."
            : <ProcessLogText text={logText} />}
      </pre>
      <small class="tool-foot">
        {snapshot === null
          ? error ? "Refresh to retry" : "Waiting for the first snapshot"
          : `Updated ${formatTimestamp(snapshot.collectedAtUnixMs)}`}
      </small>
    </section>
  );
}

function RestoreBackupDialog({
  server,
  backup,
  csrfToken,
  onClose,
  onComplete,
  onSessionExpired,
}: {
  server: ManagedServer;
  backup: ServerBackup;
  csrfToken: string;
  onClose: () => void;
  onComplete: () => Promise<void>;
  onSessionExpired: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<BrokerJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const polling = useJobPolling({
    job,
    csrfToken,
    onJob: setJob,
    onComplete,
    onSessionExpired,
  });
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const dispatch = await restoreServerBackup(
        server.id,
        backup.id,
        csrfToken,
      );
      if (dispatch.jobId === null) {
        await onComplete();
        onClose();
      } else {
        setJob({
          id: dispatch.jobId,
          kind: "server_restore",
          status: "queued",
          stage: "Queued",
          progressPercent: 0,
          createdAtUnixMs: Date.now(),
          updatedAtUnixMs: Date.now(),
          result: null,
          error: null,
        });
      }
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      setBusy(false);
    }
  };
  if (job !== null) {
    const active = job.status === "queued" || job.status === "running";
    const canClose = !active || polling.paused;
    return (
      <Dialog
        title={
          job.status === "failed"
            ? "Restore failed safely"
            : job.status === "complete"
              ? "Restore complete"
              : "Restoring server"
        }
        onClose={() => canClose && onClose()}
      >
        <div class="job-progress">
          <div class={`job-icon job-icon--${job.status}`}>
            <Icon
              name={
                job.status === "complete"
                  ? "check"
                  : job.status === "failed"
                    ? "warning"
                    : "backup"
              }
              size={26}
            />
          </div>
          <strong>{job.stage}</strong>
          <span>
            {active
              ? "Helix is making a safety backup, restoring the selected files, and validating Minecraft."
              : job.status === "complete"
                ? `${server.name} was restored and validated.`
                : (job.error ?? "The old server was put back.")}
          </span>
          <ProgressBar
            value={active ? 18 : job.progressPercent}
            tone={job.status === "failed" ? "danger" : "normal"}
          />
        </div>
        <InlineError message={polling.error ?? error} />
        <div class="dialog-actions">
          {polling.paused && (
            <button
              class="button button--quiet"
              type="button"
              onClick={polling.resume}
            >
              Resume status check
            </button>
          )}
          <button
            class="button button--primary"
            disabled={!canClose}
            type="button"
            onClick={onClose}
          >
            Close
          </button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog
      title={`Restore ${server.name}?`}
      onClose={() => !busy && onClose()}
    >
      <div class="dialog-copy">
        <p>
          Helix will stop Minecraft, create a fresh safety backup, restore the
          selected archive, and only keep it active if the server passes its
          health check.
        </p>
        <p>
          <strong>{formatTimestamp(backup.createdAtUnixMs)}</strong> ·{" "}
          {formatBytes(backup.sizeBytes)}
        </p>
      </div>
      <label class="check-row">
        <input
          type="checkbox"
          checked={confirmed}
          disabled={busy}
          onChange={(event) => setConfirmed(event.currentTarget.checked)}
        />
        <span>
          <strong>I understand current files will be replaced</strong>
          <small>
            The current version remains recoverable as both a backup and a
            recovery directory.
          </small>
        </span>
      </label>
      <InlineError message={error} />
      <div class="dialog-actions">
        <button
          class="button button--quiet"
          type="button"
          disabled={busy}
          onClick={onClose}
        >
          Cancel
        </button>
        <button
          class="button button--danger"
          type="button"
          disabled={!confirmed || busy}
          onClick={() => void submit()}
        >
          {busy ? "Queuing…" : "Restore backup"}
        </button>
      </div>
    </Dialog>
  );
}

function DeleteBackupDialog({
  server,
  backup,
  csrfToken,
  onClose,
  onDeleted,
  onSessionExpired,
}: {
  server: ManagedServer;
  backup: ServerBackup;
  csrfToken: string;
  onClose: () => void;
  onDeleted: (trashId: string, backup: ServerBackup, purged: boolean) => Promise<void>;
  onSessionExpired: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [forever, setForever] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const result = await trashServerBackup(server.id, backup.id, csrfToken);
      if (forever) {
        await purgeTrashedServerBackup(server.id, result.trashId, csrfToken);
      }
      await onDeleted(result.trashId, backup, forever);
      onClose();
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title={forever ? "Delete this backup forever?" : "Move backup to trash?"} onClose={() => !busy && onClose()}>
      <div class="dialog-copy">
        <p>
          <strong>{formatTimestamp(backup.createdAtUnixMs)}</strong> ·{" "}
          {formatBytes(backup.sizeBytes)}
        </p>
        <p>
          {forever
            ? "Helix deletes this copy now. There is no Undo after this."
            : "Helix moves this backup to protected trash, where Undo can restore it. You can still delete it forever from Deleted backups."}
        </p>
      </div>
      <label class="check-row">
        <input
          type="checkbox"
          checked={forever}
          disabled={busy}
          onChange={(event) => setForever(event.currentTarget.checked)}
        />
        <span>
          <strong>Delete forever</strong>
          <small>Skip trash. This cannot be undone.</small>
        </span>
      </label>
      <label class="check-row">
        <input
          type="checkbox"
          checked={confirmed}
          disabled={busy}
          onChange={(event) => setConfirmed(event.currentTarget.checked)}
        />
        <span>
          <strong>{forever ? "I want this backup gone" : "Remove this active backup"}</strong>
          <small>{forever ? "The archive is destroyed on this host." : "A recoverable copy stays under Deleted backups."}</small>
        </span>
      </label>
      <InlineError message={error} />
      <div class="dialog-actions">
        <button
          class="button button--quiet"
          type="button"
          disabled={busy}
          onClick={onClose}
        >
          Cancel
        </button>
        <button
          class="button button--danger"
          type="button"
          disabled={!confirmed || busy}
          onClick={() => void remove()}
        >
          {busy ? (forever ? "Deleting…" : "Moving…") : forever ? "Delete forever" : "Move to trash"}
        </button>
      </div>
    </Dialog>
  );
}

function PurgeBackupDialog({
  server,
  item,
  csrfToken,
  onClose,
  onPurged,
  onSessionExpired,
}: {
  server: ManagedServer;
  item: ServerBackupTrash;
  csrfToken: string;
  onClose: () => void;
  onPurged: () => Promise<void>;
  onSessionExpired: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const purge = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await purgeTrashedServerBackup(server.id, item.trashId, csrfToken);
      await onPurged();
      onClose();
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title="Delete this backup forever?" onClose={() => !busy && onClose()}>
      <div class="dialog-copy">
        <p>
          <strong>{formatTimestamp(item.createdAtUnixMs ?? item.trashedAtUnixMs)}</strong> ·{" "}
          {formatBytes(item.sizeBytes)}
        </p>
        <p>This removes the trashed archive from disk. Undo will no longer work for this copy.</p>
      </div>
      <label class="check-row">
        <input
          type="checkbox"
          checked={confirmed}
          disabled={busy}
          onChange={(event) => setConfirmed(event.currentTarget.checked)}
        />
        <span>
          <strong>Delete forever</strong>
          <small>I understand this cannot be undone.</small>
        </span>
      </label>
      <InlineError message={error} />
      <div class="dialog-actions">
        <button class="button button--quiet" type="button" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button class="button button--danger" type="button" disabled={!confirmed || busy} onClick={() => void purge()}>
          {busy ? "Deleting…" : "Delete forever"}
        </button>
      </div>
    </Dialog>
  );
}

const TRASH_WARNING_BYTES = 20 * 1024 ** 3;

function EmptyBackupTrashDialog({
  server,
  items,
  csrfToken,
  onClose,
  onDone,
  onSessionExpired,
}: {
  server: ManagedServer;
  items: ServerBackupTrash[];
  csrfToken: string;
  onClose: () => void;
  onDone: () => Promise<void>;
  onSessionExpired: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const total = items.reduce((sum, item) => sum + item.sizeBytes, 0);
  const run = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    let removed = 0;
    try {
      // One request per copy keeps each deletion checked by the broker.
      for (const item of items) {
        await purgeTrashedServerBackup(server.id, item.trashId, csrfToken);
        removed += 1;
        setDone(removed);
      }
      await onDone();
      onClose();
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(`${describeError(requestError)} ${removed} of ${items.length} were deleted before this stopped.`);
      await onDone().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title="Empty the backup trash?" onClose={() => !busy && onClose()}>
      <div class="dialog-copy">
        <p>
          This permanently deletes <strong>{items.length} deleted backup{items.length === 1 ? "" : "s"}</strong>{" "}
          ({formatBytes(total)}) for {server.name}. Your {items.length === 1 ? "copy" : "copies"} in the main backup list are not touched.
        </p>
      </div>
      <label class="check-row">
        <input
          type="checkbox"
          checked={confirmed}
          disabled={busy}
          onChange={(event) => setConfirmed(event.currentTarget.checked)}
        />
        <span>
          <strong>Delete them forever</strong>
          <small>I understand these backups cannot be restored afterwards.</small>
        </span>
      </label>
      {busy && <p class="dialog-progress" role="status">Deleted {done} of {items.length}…</p>}
      <InlineError message={error} />
      <div class="dialog-actions">
        <button class="button button--quiet" type="button" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button class="button button--danger" type="button" disabled={!confirmed || busy} onClick={() => void run()}>
          {busy ? "Deleting…" : `Delete ${items.length} forever`}
        </button>
      </div>
    </Dialog>
  );
}

/** The owner's own address for players, such as a domain, with a copy button. */
function CustomAddressCard({
  detail,
  csrfToken,
  canManageServers,
  onSaved,
  onSessionExpired,
}: {
  detail: NativeServerDetail;
  csrfToken: string;
  canManageServers: boolean;
  onSaved: () => Promise<void>;
  onSessionExpired: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(detail.customAddress ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!editing) setDraft(detail.customAddress ?? "");
  }, [detail.customAddress, editing]);
  const save = async (value: string | null): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await setServerAddress(detail.id, value, csrfToken);
      setEditing(false);
      await onSaved();
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      setBusy(false);
    }
  };
  if (editing) {
    return (
      <article class="custom-address-card">
        <span>YOUR ADDRESS</span>
        <form
          class="custom-address-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save(draft.trim() === "" ? null : draft.trim());
          }}
        >
          <input
            type="text"
            value={draft}
            maxLength={255}
            placeholder="play.example.com"
            aria-label="Your address for players"
            disabled={busy}
            onInput={(event) => setDraft(event.currentTarget.value)}
          />
          <button class="button button--primary" type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
          <button class="button button--quiet" type="button" disabled={busy} onClick={() => setEditing(false)}>
            Cancel
          </button>
        </form>
        <small>A domain or address you set up yourself. Helix only shows it here so you can copy it.</small>
        <InlineError message={error} />
      </article>
    );
  }
  return (
    <article class="custom-address-card">
      <span>YOUR ADDRESS</span>
      <strong>{detail.customAddress ?? "Not set"}</strong>
      <small>
        {detail.customAddress === null
          ? "Add a domain you point at this server, such as play.example.com, to copy it quickly."
          : "Your own address for this server."}
      </small>
      <div class="custom-address-actions">
        {detail.customAddress !== null && <CopyButton text={detail.customAddress} />}
        <button
          class="button button--quiet"
          type="button"
          disabled={!canManageServers}
          title={canManageServers ? undefined : "Requires games.manage permission"}
          onClick={() => setEditing(true)}
        >
          <Icon name="edit" size={13} />
          {detail.customAddress === null ? "Add" : "Edit"}
        </button>
        {detail.customAddress !== null && (
          <button
            class="button button--quiet"
            type="button"
            disabled={!canManageServers || busy}
            onClick={() => void save(null)}
          >
            Clear
          </button>
        )}
      </div>
      <InlineError message={error} />
    </article>
  );
}

function PendingChangesBanner({
  detail,
  csrfToken,
  canManageServers,
  onDone,
  onSessionExpired,
}: {
  detail: NativeServerDetail;
  csrfToken: string;
  canManageServers: boolean;
  onDone: () => Promise<void>;
  onSessionExpired: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [changes, setChanges] = useState<PendingChange[] | null>(null);
  const [deploying, setDeploying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const count = detail.pendingChanges;
  const show = async (): Promise<void> => {
    setOpen(!open);
    if (open) return;
    try {
      setChanges(await getPendingChanges(detail.id, csrfToken));
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    }
  };
  const discard = async (path?: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await discardPendingChanges(detail.id, csrfToken, path);
      if (path !== undefined && changes !== null) {
        setChanges(changes.filter((change) => change.path !== path));
      }
      await onDone();
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section class="pending-changes" aria-live="polite">
      <span class="pending-changes__icon">
        <Icon name="file" size={18} />
      </span>
      <div>
        <strong>
          {count} file change{count === 1 ? "" : "s"} waiting for a restart
        </strong>
        <small>
          Changes made while the server runs are installed on the next start or
          restart. Deploy backs up, installs them, and checks that the server
          comes back.
        </small>
        {open && changes !== null && (
          <ul class="pending-changes__list">
            {changes.map((change) => (
              <li key={change.path}>
                <code>{change.path}</code>
                <small>
                  {change.kind === "delete"
                    ? "delete"
                    : `${formatBytes(change.sizeBytes)} · ${change.replacesExisting ? "replaces the current file" : "new file"}`}
                </small>
                <button
                  class="icon-button"
                  type="button"
                  disabled={!canManageServers || busy}
                  aria-label={`Discard the staged change to ${change.path}`}
                  onClick={() => void discard(change.path)}
                >
                  <Icon name="close" size={13} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <InlineError message={error} />
      </div>
      <div class="pending-changes__actions">
        <button class="button button--quiet" type="button" onClick={() => void show()}>
          {open ? "Hide" : "Show"}
        </button>
        <button
          class="button button--quiet"
          type="button"
          disabled={!canManageServers || busy}
          onClick={() => void discard()}
        >
          Discard all
        </button>
        <button
          class="button button--primary"
          type="button"
          disabled={!canManageServers || busy}
          title={canManageServers ? undefined : "Requires games.manage permission"}
          onClick={() => setDeploying(true)}
        >
          <Icon name="restart" size={15} />
          Deploy
        </button>
      </div>
      {deploying && (
        <DeployChangesDialog
          detail={detail}
          csrfToken={csrfToken}
          onClose={() => setDeploying(false)}
          onComplete={onDone}
          onSessionExpired={onSessionExpired}
        />
      )}
    </section>
  );
}

function DeployChangesDialog({
  detail,
  csrfToken,
  onClose,
  onComplete,
  onSessionExpired,
}: {
  detail: NativeServerDetail;
  csrfToken: string;
  onClose: () => void;
  onComplete: () => Promise<void>;
  onSessionExpired: () => void;
}) {
  const [backup, setBackup] = useState(true);
  const [expectLog, setExpectLog] = useState("");
  const [job, setJob] = useState<BrokerJob | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const polling = useJobPolling({
    job,
    csrfToken,
    baseDelayMs: 900,
    onJob: setJob,
    onComplete,
    onSessionExpired,
  });
  const start = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const dispatch = await deployPendingChanges(detail.id, { backup, expectLog }, csrfToken);
      if (dispatch.jobId === null) throw new Error("Helix did not start the deploy job.");
      setJob({
        id: dispatch.jobId,
        kind: "server_deploy",
        status: "queued",
        stage: "Queued",
        progressPercent: 0,
        createdAtUnixMs: Date.now(),
        updatedAtUnixMs: Date.now(),
        result: null,
        error: null,
      });
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      setBusy(false);
    }
  };
  if (job !== null) {
    const active = job.status === "queued" || job.status === "running";
    return (
      <Dialog
        title={job.status === "failed" ? "Deploy failed" : job.status === "complete" ? "Deployed" : "Deploying"}
        onClose={() => (!active || polling.paused) && onClose()}
      >
        <div class="job-progress">
          <div class={`job-icon job-icon--${job.status}`}>
            <Icon name={job.status === "complete" ? "check" : job.status === "failed" ? "warning" : "activity"} size={26} />
          </div>
          <strong>{job.stage}</strong>
          <span>
            {active
              ? "This runs in the background; closing the page does not stop it."
              : job.status === "complete"
                ? `${detail.name} is running the new files.`
                : (job.error ?? "Helix could not finish the deploy.")}
          </span>
          <ProgressBar value={active ? Math.max(job.progressPercent, 8) : job.progressPercent} tone={job.status === "failed" ? "danger" : "normal"} />
        </div>
        <InlineError message={polling.error} />
        <div class="dialog-actions">
          <button class="button button--primary" type="button" disabled={active && !polling.paused} onClick={onClose}>
            Close
          </button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title={`Deploy to ${detail.name}?`} onClose={() => !busy && onClose()}>
      <div class="dialog-copy">
        <p>
          Helix installs the {detail.pendingChanges} staged change{detail.pendingChanges === 1 ? "" : "s"}, starts the
          server, and waits until it is ready. If it does not come back, the previous files are put back and the
          server is started again. Replaced files stay in the Files trash.
        </p>
      </div>
      <label class="check-row">
        <input type="checkbox" checked={backup} disabled={busy} onChange={(event) => setBackup(event.currentTarget.checked)} />
        <span>
          <strong>Back up first</strong>
          <small>{detail.kind === "minecraft" && !isNativeMinecraft(detail.software) ? "Players stay online during the backup." : "The server stops for the backup."}</small>
        </span>
      </label>
      <label class="field">
        <span>
          Wait for this console line (optional){" "}
          <InfoTip text="For example a plugin's enable message. The deploy fails, and is rolled back, if it does not appear within a minute of startup." />
        </span>
        <input type="text" maxLength={200} value={expectLog} disabled={busy} onInput={(event) => setExpectLog(event.currentTarget.value)} />
      </label>
      <InlineError message={error} />
      <div class="dialog-actions">
        <button class="button button--quiet" type="button" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button class="button button--primary" type="button" disabled={busy} onClick={() => void start()}>
          {busy ? "Starting…" : "Deploy"}
        </button>
      </div>
    </Dialog>
  );
}

function BackupsPanel({
  server,
  csrfToken,
  refreshKey,
  canManageServers,
  canManageBackups,
  onCreate,
  onRefresh,
  onSessionExpired,
}: {
  server: ManagedServer;
  csrfToken: string;
  refreshKey: number;
  canManageServers: boolean;
  canManageBackups: boolean;
  onCreate: () => void;
  onRefresh: () => Promise<void>;
  onSessionExpired: () => void;
}) {
  const [backups, setBackups] = useState<ServerBackup[]>([]);
  const [trash, setTrash] = useState<ServerBackupTrash[]>([]);
  const [trashPolicy, setTrashPolicy] =
    useState<ServerBackupTrashPolicy | null>(null);
  const [keepPolicy, setKeepPolicy] = useState<ServerBackupKeepPolicy | null>(
    null,
  );
  const [compressionDraft, setCompressionDraft] = useState<"gzip" | "zstd">("gzip");
  const [keepCountDraft, setKeepCountDraft] = useState("0");
  const [keepDaysDraft, setKeepDaysDraft] = useState("0");
  const [trashDaysDraft, setTrashDaysDraft] = useState("7");
  const [policyBusy, setPolicyBusy] = useState(false);
  const [restore, setRestore] = useState<ServerBackup | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ServerBackup | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<ServerBackupTrash | null>(null);
  const [immediateUndo, setImmediateUndo] = useState<{
    trashId: string;
    backup: ServerBackup;
  } | null>(null);
  const [undoing, setUndoing] = useState<string | null>(null);
  const [visibleTrash, setVisibleTrash] = useState(25);
  const [emptyTrashOpen, setEmptyTrashOpen] = useState(false);
  const trashBytes = useMemo(() => trash.reduce((sum, item) => sum + item.sizeBytes, 0), [trash]);
  const [error, setError] = useState<string | null>(null);
  const canCreate = canRunBackupMutation(
    "create",
    canManageServers,
    canManageBackups,
  );
  const canRestore = canRunBackupMutation(
    "restore",
    canManageServers,
    canManageBackups,
  );
  const canUseTrash = canRunBackupMutation(
    "trash",
    canManageServers,
    canManageBackups,
  );
  const load = useCallback(async (): Promise<void> => {
    try {
      const catalog = await getServerBackups(server.id, csrfToken);
      setBackups(catalog.backups);
      setTrash(catalog.trash);
      setTrashPolicy(catalog.trashPolicy);
      setKeepPolicy(catalog.policy);
      setCompressionDraft(catalog.policy.compression);
      setKeepCountDraft(String(catalog.policy.keepCount));
      setKeepDaysDraft(String(catalog.policy.keepDays));
      setTrashDaysDraft(String(catalog.trashPolicy.purgeAfterDays));
      setError(null);
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    }
  }, [csrfToken, onSessionExpired, server.id]);
  useEffect(() => {
    void load();
  }, [load, refreshKey]);
  const undo = async (trashIdValue: string): Promise<void> => {
    if (!canUseTrash || undoing !== null) return;
    setUndoing(trashIdValue);
    setError(null);
    try {
      await restoreTrashedServerBackup(server.id, trashIdValue, csrfToken);
      if (immediateUndo?.trashId === trashIdValue) setImmediateUndo(null);
      await load();
      await onRefresh();
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      setUndoing(null);
    }
  };
  return (
    <section class="server-tool backups-panel">
      <div class="tool-head">
        <div>
          <h2>
            Backups{" "}
            <InfoTip text="Java Minecraft can stay online when its console confirms the save. Other games, including Calcite, stop during capture. Each archive passes an integrity check before it appears here." />
          </h2>
          <p>Local archives with the matching Helix server definition.</p>
        </div>
        <button
          class="button button--primary"
          type="button"
          disabled={!canCreate}
          title={canCreate ? undefined : "Requires games.manage permission"}
          onClick={onCreate}
        >
          <Icon name="backup" size={15} />
          Back up now
        </button>
      </div>
      <InlineError message={error} />
      {!canManageBackups && (
        <div class="backup-capability-note">
          <Icon name="info" size={15} />
          <span>
            You can inspect backups, but restoring or deleting them requires
            games.backups.manage permission.
          </span>
        </div>
      )}
      {canManageBackups && keepPolicy !== null && (
        <form
          class="backup-policy"
          onSubmit={(event) => {
            event.preventDefault();
            if (policyBusy) return;
            const keepCount = Number(keepCountDraft);
            const keepDays = Number(keepDaysDraft);
            const trashDays = Number(trashDaysDraft);
            if (
              !Number.isInteger(keepCount) ||
              keepCount < 0 ||
              keepCount > 50 ||
              !Number.isInteger(keepDays) ||
              keepDays < 0 ||
              keepDays > 365 ||
              !Number.isInteger(trashDays) ||
              trashDays < 0 ||
              trashDays > 365
            ) {
              setError("Keep count is 0–50. Keep days and trash days are 0–365. Zero means no limit.");
              return;
            }
            setPolicyBusy(true);
            setError(null);
            const trashChanged = trashPolicy === null || trashDays !== trashPolicy.purgeAfterDays;
            void setServerBackupPolicy(
              server.id, keepCount, keepDays, csrfToken,
              trashChanged ? trashDays : undefined,
              compressionDraft !== keepPolicy.compression ? compressionDraft : undefined,
            )
              .then((catalog) => {
                setBackups(catalog.backups);
                setTrash(catalog.trash);
                setTrashPolicy(catalog.trashPolicy);
                setKeepPolicy(catalog.policy);
                setCompressionDraft(catalog.policy.compression);
                setKeepCountDraft(String(catalog.policy.keepCount));
                setKeepDaysDraft(String(catalog.policy.keepDays));
                setTrashDaysDraft(String(catalog.trashPolicy.purgeAfterDays));
              })
              .catch((requestError: unknown) => {
                if (isSessionError(requestError)) onSessionExpired();
                else setError(describeError(requestError));
              })
              .finally(() => setPolicyBusy(false));
          }}
        >
          <h3 class="backup-policy__title">Backup settings</h3>
          <div>
            <label>
              <span>New archives</span>
              <select
                value={compressionDraft}
                disabled={policyBusy || (!keepPolicy.zstdAvailable && compressionDraft === "gzip")}
                onChange={(event) => setCompressionDraft(event.currentTarget.value === "zstd" ? "zstd" : "gzip")}
              >
                <option value="gzip">Gzip (.tar.gz)</option>
                <option value="zstd" disabled={!keepPolicy.zstdAvailable}>Zstandard (.tar.zst)</option>
              </select>
            </label>
            <label>
              <span>
                Keep the newest{" "}
                <InfoTip text="Extra oldest copies move to trash after the next backup or when you save this rule." />
              </span>
              <span class="backup-policy__field">
                <input
                  type="number"
                  min="0"
                  max="50"
                  value={keepCountDraft}
                  disabled={policyBusy}
                  onInput={(event) => setKeepCountDraft(event.currentTarget.value)}
                />
                <small>backups · 0 keeps all</small>
              </span>
            </label>
            <label>
              <span>
                Remove backups older than{" "}
                <InfoTip text="Backups older than this move to trash after the next backup or when you save this rule." />
              </span>
              <span class="backup-policy__field">
                <input
                  type="number"
                  min="0"
                  max="365"
                  value={keepDaysDraft}
                  disabled={policyBusy}
                  onInput={(event) => setKeepDaysDraft(event.currentTarget.value)}
                />
                <small>days · 0 never</small>
              </span>
            </label>
            <label>
              <span>
                Empty the trash after{" "}
                <InfoTip text="Deleted backups are removed for good this many days after they were deleted. Helix checks every hour and after each backup." />
              </span>
              <span class="backup-policy__field">
                <input
                  type="number"
                  min="0"
                  max="365"
                  value={trashDaysDraft}
                  disabled={policyBusy}
                  onInput={(event) => setTrashDaysDraft(event.currentTarget.value)}
                />
                <small>days · 0 never</small>
              </span>
            </label>
          </div>
          {!keepPolicy.zstdAvailable && (
            <p role={keepPolicy.compression === "zstd" ? "alert" : undefined}>
              Install zstd on the host to create or restore Zstandard archives.
            </p>
          )}
          {compressionDraft === "zstd" && (
            <p>Check that your off-drive backup tools include .tar.zst files. Existing archives keep their format.</p>
          )}
          <p>{keepPolicy.note}</p>
          <div class="backup-policy__actions">
            <button class="button button--quiet" type="submit" disabled={policyBusy}>
              {policyBusy ? "Saving…" : "Save backup settings"}
            </button>
            <button
              class="button button--quiet"
              type="button"
              disabled={policyBusy || (keepPolicy.keepCount === 0 && keepPolicy.keepDays === 0)}
              onClick={() => {
                setPolicyBusy(true);
                setError(null);
                void pruneServerBackups(server.id, csrfToken)
                  .then((catalog) => {
                    setBackups(catalog.backups);
                    setTrash(catalog.trash);
                    setTrashPolicy(catalog.trashPolicy);
                    setKeepPolicy(catalog.policy);
                  })
                  .catch((requestError: unknown) => {
                    if (isSessionError(requestError)) onSessionExpired();
                    else setError(describeError(requestError));
                  })
                  .finally(() => setPolicyBusy(false));
              }}
            >
              Apply rules now
            </button>
          </div>
        </form>
      )}
      {immediateUndo !== null && (
        <div class="backup-undo-notice" role="status">
          <Icon name="trash" size={17} />
          <div>
            <strong>Backup moved to trash</strong>
            <span>
              {formatTimestamp(immediateUndo.backup.createdAtUnixMs)} remains
              recoverable.
            </span>
          </div>
          <button
            class="button button--primary"
            type="button"
            disabled={!canUseTrash || undoing !== null}
            onClick={() => void undo(immediateUndo.trashId)}
          >
            {undoing === immediateUndo.trashId ? "Restoring…" : "Undo"}
          </button>
          <button
            class="icon-button"
            type="button"
            onClick={() => setImmediateUndo(null)}
            aria-label="Dismiss backup undo"
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
      <div class="backup-list">
        {backups.map((backup) => (
          <div key={backup.id}>
            <span class="backup-icon">
              <Icon name="backup" />
            </span>
            <div>
              <strong>{formatTimestamp(backup.createdAtUnixMs)}</strong>
              <small>
                {formatBytes(backup.sizeBytes)} · {backup.compression === "zstd" ? "Zstandard" : "Gzip"} ·{" "}
                {backup.definitionPresent ? "Restorable" : "Archive only"}
              </small>
            </div>
            <div class="backup-row-actions">
              <button
                class="button button--quiet"
                type="button"
                disabled={!canRestore || !backup.definitionPresent}
                title={
                  canRestore
                    ? undefined
                    : "Requires games.backups.manage permission"
                }
                onClick={() => setRestore(backup)}
              >
                Restore
              </button>
              <button
                class="icon-button icon-button--danger"
                type="button"
                disabled={!canUseTrash}
                onClick={() => setDeleteTarget(backup)}
                aria-label={`Move backup from ${formatTimestamp(backup.createdAtUnixMs)} to trash`}
                title={
                  !canManageBackups
                    ? "Requires games.backups.manage permission"
                    : "Move to recoverable trash"
                }
              >
                <Icon name="trash" size={15} />
              </button>
            </div>
          </div>
        ))}
        {backups.length === 0 && (
          <div class="empty-state">
            <Icon name="backup" size={26} />
            <strong>No active backups</strong>
            <span>
              Create one before changing plugins, worlds, or server versions.
            </span>
          </div>
        )}
      </div>
      {(trash.length > 0 || trashPolicy !== null) && (
        <section class="deleted-backups">
          <div class="deleted-backups__head">
            <div>
              <h3>
                Trash <span>{trash.length}</span>
              </h3>
              <p>
                {trash.length === 0
                  ? (trashPolicy?.note ?? "Deleted backups wait here until you restore them or delete them forever.")
                  : `${formatBytes(trashBytes)} held by deleted backups. ${trashPolicy?.note ?? ""}`}
              </p>
            </div>
            {trash.length > 0 && (
              <button
                class="button button--danger-quiet"
                type="button"
                disabled={!canUseTrash || undoing !== null}
                title={canUseTrash ? undefined : "Requires games.backups.manage permission"}
                onClick={() => setEmptyTrashOpen(true)}
              >
                <Icon name="trash" size={14} />
                Empty trash
              </button>
            )}
          </div>
          {trashBytes >= TRASH_WARNING_BYTES && (
            <div class="backup-capability-note" role="status">
              <Icon name="warning" size={15} />
              <span>
                The trash is using {formatBytes(trashBytes)} of disk. Empty it
                once you are sure you will not need these backups.
              </span>
            </div>
          )}
          <div class="deleted-backup-list">
            {trash.slice(0, visibleTrash).map((item) => (
              <div key={item.trashId}>
                <span class="backup-icon backup-icon--deleted">
                  <Icon name="trash" />
                </span>
                <div>
                  <strong>
                    {formatTimestamp(item.createdAtUnixMs ?? item.trashedAtUnixMs)}
                  </strong>
                  <small>
                    {formatBytes(item.sizeBytes)} · {item.compression === "zstd" ? "Zstandard" : "Gzip"}
                    {item.createdAtUnixMs !== null &&
                      ` · deleted ${formatTimestamp(item.trashedAtUnixMs)}`}
                    {item.definitionPresent ? "" : " · archive only"}
                  </small>
                </div>
                <div class="backup-row-actions">
                <button
                  class="button button--quiet"
                  type="button"
                  disabled={
                    !canUseTrash || !item.undoAvailable || undoing !== null
                  }
                  title={
                    canManageBackups
                      ? undefined
                      : "Requires games.backups.manage permission"
                  }
                  onClick={() => void undo(item.trashId)}
                >
                  {undoing === item.trashId ? "Restoring…" : "Undo"}
                </button>
                <button
                  class="icon-button icon-button--danger"
                  type="button"
                  disabled={!canUseTrash || undoing !== null}
                  aria-label="Delete this backup forever"
                  title="Delete forever. This cannot be undone."
                  onClick={() => setPurgeTarget(item)}
                >
                  <Icon name="trash" size={15} />
                </button>
                </div>
              </div>
            ))}
          </div>
          {visibleTrash < trash.length && (
            <button
              class="deleted-backups__more"
              type="button"
              onClick={() =>
                setVisibleTrash((count) => Math.min(trash.length, count + 25))
              }
            >
              Show {Math.min(25, trash.length - visibleTrash)} more
            </button>
          )}
        </section>
      )}
      {restore !== null && (
        <RestoreBackupDialog
          server={server}
          backup={restore}
          csrfToken={csrfToken}
          onClose={() => setRestore(null)}
          onComplete={async () => {
            await load();
            await onRefresh();
          }}
          onSessionExpired={onSessionExpired}
        />
      )}
      {deleteTarget !== null && (
        <DeleteBackupDialog
          server={server}
          backup={deleteTarget}
          csrfToken={csrfToken}
          onClose={() => setDeleteTarget(null)}
          onDeleted={async (trashIdValue, backup, purged) => {
            if (!purged) setImmediateUndo({ trashId: trashIdValue, backup });
            else if (immediateUndo?.trashId === trashIdValue) setImmediateUndo(null);
            await load();
          }}
          onSessionExpired={onSessionExpired}
        />
      )}
      {emptyTrashOpen && (
        <EmptyBackupTrashDialog
          server={server}
          items={trash}
          csrfToken={csrfToken}
          onClose={() => setEmptyTrashOpen(false)}
          onDone={async () => {
            setImmediateUndo(null);
            await load();
          }}
          onSessionExpired={onSessionExpired}
        />
      )}
      {purgeTarget !== null && (
        <PurgeBackupDialog
          server={server}
          item={purgeTarget}
          csrfToken={csrfToken}
          onClose={() => setPurgeTarget(null)}
          onPurged={async () => {
            if (immediateUndo?.trashId === purgeTarget.trashId) setImmediateUndo(null);
            await load();
          }}
          onSessionExpired={onSessionExpired}
        />
      )}
    </section>
  );
}

function PerformancePanel({ detail }: { detail: NativeServerDetail }) {
  const [samples, setSamples] = useState<
    Array<{ cpu: number; memory: number }>
  >([]);
  useEffect(
    () =>
      setSamples((items) => [
        ...items.slice(-23),
        { cpu: detail.cpuPercent, memory: detail.memoryUsedMb },
      ]),
    [detail.cpuPercent, detail.memoryUsedMb],
  );
  const memoryPercent =
    detail.memoryLimitMb === 0
      ? 0
      : (detail.memoryUsedMb / detail.memoryLimitMb) * 100;
  const startedAt =
    typeof detail.containerState.StartedAt === "string"
      ? Date.parse(detail.containerState.StartedAt)
      : Number.NaN;
  const uptime =
    Number.isFinite(startedAt) && detail.status !== "stopped"
      ? Math.max(0, (Date.now() - startedAt) / 1000)
      : null;
  return (
    <section class="server-tool performance-panel">
      <div class="tool-head">
        <div>
          <h2>
            Live performance{" "}
            <InfoTip text="CPU and memory are from this container right now. TPS is ticks per second from a local /tps sample over RCON. 20 is a healthy Minecraft tick rate. An em dash means that software does not answer /tps." />
          </h2>
          <p>
            Runtime use from the Helix-owned container. Samples build while this
            page is open.
          </p>
        </div>
        <span
          class={`state-label state-label--${detail.status === "online" ? "good" : "idle"}`}
        >
          {detail.status}
        </span>
      </div>
      <div class={`performance-cards${detail.kind === "minecraft" ? " performance-cards--with-tps" : ""}`}>
        {detail.kind === "minecraft" && (
          <Metric
            icon="activity"
            label="TPS"
            value={detail.tps === null ? "—" : detail.tps.toFixed(1)}
            detail={
              detail.tps === null
                ? "Shown when the server answers /tps"
                : "1-minute sample from the local console"
            }
          />
        )}
        <Metric
          icon="cpu"
          label="CPU"
          value={formatPercent(detail.cpuPercent)}
          detail="Current container use"
          percent={detail.cpuPercent}
        />
        <Metric
          icon="memory"
          label="Memory"
          value={`${formatBytes(detail.memoryUsedMb * 1024 * 1024)} / ${formatBytes(detail.memoryLimitMb * 1024 * 1024)}`}
          detail={`${formatPercent(memoryPercent)} of Java limit`}
          percent={memoryPercent}
        />
        <Metric
          icon="storage"
          label="Server files"
          value={formatBytes(detail.diskBytes)}
          detail={detail.dataPath}
        />
        <Metric
          icon="activity"
          label="Runtime uptime"
          value={uptime === null ? "Stopped" : formatDuration(uptime)}
          detail={`${detail.playersOnline} connected players`}
        />
      </div>
      <div class="sample-chart">
        <div class="chart-head">
          <strong>Recent memory use</strong>
          <span>{samples.length} / 24 samples</span>
        </div>
        <div class="chart-bars">
          {samples.map((sample, index) => (
            <i
              key={index}
              style={{
                height: `${Math.max(3, Math.min(100, (sample.memory / detail.memoryLimitMb) * 100))}%`,
              }}
              title={`${sample.memory} MiB`}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

function RemoveNativeServerDialog({
  server,
  csrfToken,
  onClose,
  onRemoved,
  onSessionExpired,
}: {
  server: ManagedServer;
  csrfToken: string;
  onClose: () => void;
  onRemoved: () => Promise<void>;
  onSessionExpired: () => void;
}) {
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async (): Promise<void> => {
    if (confirmation !== server.name || busy) return;
    setBusy(true);
    setError(null);
    try {
      await trashNativeServer(server.id, confirmation, csrfToken);
      await onRemoved();
      onClose();
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title={`Remove ${server.name}?`} onClose={() => !busy && onClose()}>
      <div class="dialog-copy">
        <p>
          <strong>Your world is not deleted.</strong> You can bring this
          server back, stopped, from <em>Removed servers</em> on the Servers
          page.
        </p>
        <ul class="dialog-points">
          <li>
            <Icon name="stop" size={14} />
            <span>The server stops and its container is removed.</span>
          </li>
          <li>
            <Icon name="folder" size={14} />
            <span>Its files move to protected recovery storage.</span>
          </li>
          <li>
            <Icon name="backup" size={14} />
            <span>Backups, console history, and the icon are kept.</span>
          </li>
        </ul>
      </div>
      <label class="field">
        <span>
          Type <strong>{server.name}</strong> to confirm
        </span>
        <input
          autofocus
          autocomplete="off"
          value={confirmation}
          disabled={busy}
          onInput={(event) => setConfirmation(event.currentTarget.value)}
        />
      </label>
      <InlineError message={error} />
      <div class="dialog-actions">
        <button
          class="button button--quiet"
          type="button"
          disabled={busy}
          onClick={onClose}
        >
          Cancel
        </button>
        <button
          class="button button--danger"
          type="button"
          disabled={busy || confirmation !== server.name}
          onClick={() => void remove()}
        >
          {busy ? "Removing safely…" : "Remove server"}
        </button>
      </div>
    </Dialog>
  );
}

function PurgeRemovedServerDialog({
  server,
  csrfToken,
  onClose,
  onPurged,
  onSessionExpired,
}: {
  server: TrashedNativeServer;
  csrfToken: string;
  onClose: () => void;
  onPurged: () => Promise<void>;
  onSessionExpired: () => void;
}) {
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const purge = async (): Promise<void> => {
    if (confirmation !== server.name || busy) return;
    setBusy(true);
    setError(null);
    try {
      await purgeTrashedNativeServer(server.trashId, confirmation, csrfToken);
      await onPurged();
      onClose();
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={`Delete ${server.name} forever?`}
      onClose={() => !busy && onClose()}
    >
      <div class="dialog-copy">
        <p>
          This permanently erases the recovered world files, Helix backups, and
          console history for this native server. Restore will no longer work.
        </p>
        <p>
          <strong>This cannot be undone.</strong> Helix does not keep an
          off-host copy.
        </p>
      </div>
      <label class="field">
        <span>
          Type <strong>{server.name}</strong> to confirm
        </span>
        <input
          autofocus
          autocomplete="off"
          value={confirmation}
          disabled={busy}
          onInput={(event) => setConfirmation(event.currentTarget.value)}
        />
      </label>
      <InlineError message={error} />
      <div class="dialog-actions">
        <button
          class="button button--quiet"
          type="button"
          disabled={busy}
          onClick={onClose}
        >
          Cancel
        </button>
        <button
          class="button button--danger"
          type="button"
          disabled={busy || confirmation !== server.name}
          onClick={() => void purge()}
        >
          {busy ? "Deleting forever…" : "Delete forever"}
        </button>
      </div>
    </Dialog>
  );
}

function ForgetImportedServerDialog({
  server,
  onClose,
  onForget,
}: {
  server: ManagedServer;
  onClose: () => void;
  onForget: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  return (
    <Dialog title={`Forget ${server.name} here?`} onClose={onClose}>
      <div class="dialog-copy">
        <p>
          Helix will not stop or delete the AMP instance. This only forgets the
          connection in this browser, so it leaves Removed and hidden and does
          not come back on Servers.
        </p>
        <p>
          Show it again later from Settings → Helix data. Other browsers are
          unchanged.
        </p>
      </div>
      <label class="check-row">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(event) => setConfirmed(event.currentTarget.checked)}
        />
        <span>
          <strong>Forget in this browser</strong>
          <small>The AMP server itself stays as it is.</small>
        </span>
      </label>
      <div class="dialog-actions">
        <button class="button button--quiet" type="button" onClick={onClose}>
          Cancel
        </button>
        <button
          class="button button--danger"
          type="button"
          disabled={!confirmed}
          onClick={onForget}
        >
          Forget here
        </button>
      </div>
    </Dialog>
  );
}

function formatJoinAddress(host: string, port: number): string {
  return `${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}:${port}`;
}

function portDiagnostic(port: GamePortMapping | undefined): {
  tone: "good" | "warning";
  label: string;
  detail: string;
} {
  if (port === undefined)
    return {
      tone: "warning",
      label: "Evidence unavailable",
      detail: "Refresh Network before relying on this address.",
    };
  if (!port.dockerPublished)
    return {
      tone: "warning",
      label: "Not published",
      detail: "The Docker port binding is missing.",
    };
  if (!port.listenerBound)
    return {
      tone: "warning",
      label: "Not listening",
      detail: "The workload has not opened this port yet.",
    };
  if (port.firewallInputAllowance.allowed === true)
    return {
      tone: "good",
      label: "Host ready",
      detail: "Docker and the active host firewall report the port available.",
    };
  if (port.firewallInputAllowance.state === "ufw_inactive")
    return {
      tone: "warning",
      label: "Firewall inactive",
      detail:
        "Docker is published, but UFW is inactive; router reachability is still unknown.",
    };
  return {
    tone: "warning",
    label: "Firewall needs attention",
    detail: "The host does not have a verified matching allowance.",
  };
}

function NativeServerPage({
  drafts,
  server,
  servers,
  csrfToken,
  canManageServers,
  canManageBackups,
  canManageNetwork,
  hostInventory,
  hostMemoryBytes = null,
  logicalCores,
  onBack,
  onRefresh,
  onSessionExpired,
  refreshIntervalMs,
}: {
  drafts: ServerDrafts;
  server: ManagedServer;
  servers: ManagedServer[];
  csrfToken: string;
  canManageServers: boolean;
  canManageBackups: boolean;
  canManageNetwork: boolean;
  hostInventory: HostInventory | null;
  hostMemoryBytes?: number | null;
  logicalCores: number;
  onBack: () => void;
  onRefresh: () => Promise<void>;
  onSessionExpired: () => void;
  refreshIntervalMs: RefreshIntervalMs;
}) {
  const [tab, setTab] = useState<NativeServerTab>("overview");
  const [detail, setDetail] = useState<NativeServerDetail | null>(null);
  const ready = detail?.id === server.id;
  useEffect(() => {
    if (!ready || !detail) return;
    const navigate = () => {
      const target = serverToolFromHash(window.location.hash, server.id);
      if (target && (detail.capabilities.includes(target) || (target === "console" && detail.kind === "valheim"))) {
        setTab(target);
      } else if (serverIdFromHash(window.location.hash) === server.id) {
        setTab("overview");
      }
    };
    navigate();
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, [server.id, ready]);
  const playerSessionError = useCallback(
    (requestError: unknown): boolean => {
      if (!isSessionError(requestError)) return false;
      onSessionExpired();
      return true;
    },
    [onSessionExpired],
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<ServerAction | null>(null);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [network, setNetwork] = useState<NetworkInventory | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [restartSuccessRevision, setRestartSuccessRevision] = useState(0);
  const [bootBusy, setBootBusy] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [listingBusy, setListingBusy] = useState(false);
  const [listingError, setListingError] = useState<string | null>(null);
  const [listingNotice, setListingNotice] = useState<string | null>(null);
  const [exposureBusy, setExposureBusy] = useState(false);
  const [exposureError, setExposureError] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState<"update" | "clone" | null>(null);
  const [modpackUpdateCandidate, setModpackUpdateCandidate] =
    useState<ModpackVersion | null>(null);
  const [modpackUpdateChecking, setModpackUpdateChecking] = useState(false);
  const [modpackUpdateChecked, setModpackUpdateChecked] = useState(false);
  const [modpackUpdateError, setModpackUpdateError] = useState<string | null>(null);
  const [modpackUpdateRevision, setModpackUpdateRevision] = useState(0);
  const detailPoll = useMemo(() => createPoll(
    (signal) => getServerDetail(server.id, csrfToken, signal),
    (next) => {
      if (next.id !== server.id) throw new Error("Received details for a different server.");
      setDetail(next);
      setError(null);
    },
    (requestError) => {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    },
  ), [csrfToken, onSessionExpired, server.id]);
  useEffect(() => {
    void detailPoll.tick();
    return detailPoll.stop;
  }, [detailPoll]);
  useEffect(() => {
    const installed = detail?.modpack;
    if (installed === null || installed === undefined) {
      setModpackUpdateCandidate(null);
      setModpackUpdateError(null);
      setModpackUpdateChecking(false);
      setModpackUpdateChecked(false);
      return;
    }
    const controller = new AbortController();
    setModpackUpdateChecking(true);
    setModpackUpdateError(null);
    void getModpackProject(
      installed.projectId,
      csrfToken,
      controller.signal,
      installed.provider,
    )
      .then((catalog) => {
        setModpackUpdateCandidate(
          selectCompatibleModpackUpdate(installed, catalog.versions),
        );
        setModpackUpdateChecked(true);
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        if (isSessionError(requestError)) onSessionExpired();
        else setModpackUpdateError(describeError(requestError));
        setModpackUpdateCandidate(null);
        setModpackUpdateChecked(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setModpackUpdateChecking(false);
      });
    return () => controller.abort();
  }, [
    csrfToken,
    detail?.modpack?.loader,
    detail?.modpack?.minecraftVersion,
    detail?.modpack?.projectId,
    detail?.modpack?.provider,
    detail?.modpack?.versionId,
    modpackUpdateRevision,
    onSessionExpired,
  ]);
  useEffect(() => {
    const controller = new AbortController();
    void getNetworkInventory(csrfToken, controller.signal)
      .then((value) => {
        setNetwork(value);
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        if (isSessionError(requestError)) onSessionExpired();
        else setNetwork(null);
      });
    return () => controller.abort();
  }, [csrfToken, onSessionExpired, server.id, refreshKey]);
  useEffect(() => pollWhenVisible(detailPoll.tick, Math.max(refreshIntervalMs, 5_000)),
    [detailPoll, refreshIntervalMs]);
  const refresh = useCallback(async (): Promise<void> => {
    await Promise.all([detailPoll.refresh(), onRefresh()]);
    setRefreshKey((value) => value + 1);
  }, [detailPoll, onRefresh]);
  const completePendingAction = useCallback(async (): Promise<void> => {
    await refresh();
    if (pending === "restart") setRestartSuccessRevision((value) => value + 1);
  }, [pending, refresh]);
  if (detail === null)
    return (
      <div class="page page--server-detail">
        <button class="back-link" type="button" onClick={onBack}>
          <Icon name="back" size={16} />
          All servers
        </button>
        <InlineError message={error} />
        <div class="detail-loading">
          <Icon name="servers" size={28} />
          <span>Opening {server.name}…</span>
        </div>
      </div>
    );
  const online = detail.status === "online";
  const containerUp = detail.status === "online" || detail.status === "starting";
  const isReadyMarkerGame = detail.kind !== "minecraft";
  const usesUdpJoin = detail.kind === "vrising" || detail.kind === "valheim" || detail.kind === "palworld"
    || (isManagedGameKind(detail.kind) && managedGameInfo(detail.kind).joinProtocol === "udp");
  const tailscaleAddress =
    hostInventory?.interfaces
      .find((item) => item.name.toLowerCase().startsWith("tailscale"))
      ?.addresses.find(
        (address) => address.scope === "global" || address.scope === "universe",
      )?.address ?? null;
  const tcpEvidence = network?.gamePorts.find(
    (item) => item.instanceId === detail.id && item.protocol === "tcp",
  );
  const udpEvidence = network?.gamePorts.find(
    (item) => item.instanceId === detail.id && item.protocol === "udp",
  );
  const joinAddress = detail.loopbackOnly ? formatJoinAddress("127.0.0.1", detail.gamePort) :
    detail.kind === "valheim" && detail.valheimCrossplay === true ? "Use the crossplay join code from Console" :
    (usesUdpJoin ? udpEvidence?.privateJoinAddress : tcpEvidence?.privateJoinAddress) ??
    (network?.addresses.privateIpv4 === null || network?.addresses.privateIpv4 === undefined
      ? "Private address unavailable"
      : formatJoinAddress(network.addresses.privateIpv4, detail.gamePort));
  const publicIp =
    network?.router.externalIpv4
    ?? tcpEvidence?.externalReachability.externalIp
    ?? udpEvidence?.externalReachability.externalIp
    ?? null;
  const publicJoinAddress =
    publicIp === null ? null : formatJoinAddress(publicIp, detail.gamePort);
  const publicInternetNote = detail.software.toLowerCase() === "pumpkin"
    ? `Forward TCP ${detail.gamePort} for Java and TCP + UDP ${detail.queryPort} for Bedrock NetherNet to this host's LAN IP. For Bedrock behind NAT, set networking.bedrock.nethernet.external_ip in pumpkin.toml to your public IP. Router forwarding is manual; internet reachability has not been tested.`
    : detail.kind === "valheim" && detail.valheimCrossplay === true
      ? "Crossplay uses PlayFab relays. Join with the code in Console or the in-game server list; LAN and loopback IP connections are not supported. Router forwarding is not required for the relay."
      : publicInternetHint(
    detail.kind,
    detail.gamePort,
    detail.queryPort,
    (usesUdpJoin ? udpEvidence : tcpEvidence)?.externalReachability.state === "host_configured",
  );
  const updateStartOnBoot = async (enabled: boolean): Promise<void> => {
    setBootBusy(true);
    setBootError(null);
    try {
      await setNativeStartOnBoot(detail.id, enabled, csrfToken);
      await refresh();
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setBootError(describeError(requestError));
    } finally {
      setBootBusy(false);
    }
  };
  const updateListing = async (listOnBrowser: boolean): Promise<void> => {
    setListingBusy(true);
    setListingError(null);
    setListingNotice(null);
    try {
      const result = await setNativeBrowserListing(detail.id, listOnBrowser, csrfToken);
      if (result.restartRequired) {
        setListingNotice("Restart the server for the listing change to take effect.");
      }
      await refresh();
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setListingError(describeError(requestError));
    } finally {
      setListingBusy(false);
    }
  };
  const updatePublicAccess = async (enabled: boolean): Promise<void> => {
    setExposureBusy(true);
    setExposureError(null);
    try {
      await setServerNetworkExposure(detail.id, enabled, csrfToken);
      await refresh();
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setExposureError(describeError(requestError));
    } finally {
      setExposureBusy(false);
    }
  };
  const tcpDiagnostic = portDiagnostic(tcpEvidence);
  const udpDiagnostic = portDiagnostic(udpEvidence);
  const manageTitle = canManageServers
    ? undefined
    : "Requires games.manage permission";
  return (
    <div class="page page--server-detail">
      <button class="back-link" type="button" onClick={onBack}>
        <Icon name="back" size={16} />
        All servers
      </button>
      <header class="server-detail-head">
        <div class="server-title">
          <ServerArtwork server={server} size="detail" />
          <div>
            <span class="eyebrow">
              HELIX MANAGED · {detail.software.toUpperCase()}
            </span>
            <h1>{detail.name}</h1>
            <p>
              {isReadyMarkerGame
                ? `${joinAddress} · isolated runtime · UDP ${detail.gamePort}${detail.queryPort === null ? "" : ` / ${detail.queryPort}`}`
                : `${joinAddress} · ${detail.minecraftVersion} · ${detail.software.toLowerCase() === "pumpkin" ? "Native Rust · Java / Bedrock NetherNet" : detail.software.toLowerCase() === "calcite" ? "Calx · Java Edition" : `Java ${detail.javaVersion}`}`}
            </p>
          </div>
        </div>
        <div class="server-detail-actions">
          <button
            class="button button--quiet"
            type="button"
            disabled={!canManageServers}
            title={manageTitle}
            onClick={() => setAppearanceOpen(true)}
          >
            <Icon name="edit" size={15} />
            Icon
          </button>
          {containerUp ? (
            <>
              <button
                class="button button--quiet"
                type="button"
                disabled={!canManageServers}
                title={manageTitle}
                onClick={() => setPending("restart")}
              >
                <Icon name="restart" size={15} />
                Restart
              </button>
              <button
                class="button button--danger-quiet"
                type="button"
                disabled={!canManageServers}
                title={manageTitle}
                onClick={() => setPending("stop")}
              >
                <Icon name="stop" size={15} />
                Stop
              </button>
              <button
                class="button button--danger-quiet"
                type="button"
                disabled={!canManageServers}
                title={manageTitle}
                onClick={() => setPending("kill")}
              >
                <Icon name="kill" size={15} />
                Kill
              </button>
            </>
          ) : (
            <button
              class="button button--primary"
              type="button"
              disabled={!canManageServers}
              title={manageTitle}
              onClick={() => setPending("start")}
            >
              <Icon name="play" size={15} />
              Start server
            </button>
          )}
          <button
            class="icon-button"
            type="button"
            onClick={() => void refresh()}
            aria-label="Refresh server"
          >
            <Icon name="refresh" size={17} />
          </button>
        </div>
      </header>
      <InlineError message={error} />
      {detail.benchmarkExpiresAtUnixMs != null && <BenchmarkExpiry expires={detail.benchmarkExpiresAtUnixMs} />}
      {detail.busyWith !== null && (
        <p class="server-busy-note" role="status">
          <Icon name="activity" size={15} />
          Busy: {detail.busyWith}. New actions wait in line until it finishes.
        </p>
      )}
      {detail.pendingChanges > 0 && (
        <PendingChangesBanner
          detail={detail}
          csrfToken={csrfToken}
          canManageServers={canManageServers}
          onDone={refresh}
          onSessionExpired={onSessionExpired}
        />
      )}
      {detail.modpack !== null && (
        <section
          class={`modpack-update-banner${
            modpackUpdateCandidate !== null
              ? " is-available"
              : modpackUpdateError !== null
                ? " is-warning"
                : ""
          }`}
          aria-live="polite"
        >
          <span class="modpack-update-icon">
            <Icon
              name={
                modpackUpdateCandidate !== null
                  ? "update"
                  : modpackUpdateError !== null
                    ? "warning"
                    : modpackUpdateChecking
                      ? "refresh"
                      : "check"
              }
              class={modpackUpdateChecking ? "is-spinning" : undefined}
              size={18}
            />
          </span>
          <div>
            <strong>
              {modpackUpdateCandidate !== null
                ? `${modpackUpdateCandidate.versionNumber} is available`
                : modpackUpdateError !== null
                  ? "Automatic update check needs attention"
                  : modpackUpdateChecking
                    ? `Checking ${modpackCatalogName(detail.modpack.provider)} for updates…`
                    : `${detail.modpack.versionNumber} is current`}
            </strong>
            <small>
              {modpackUpdateCandidate !== null
                ? `A compatible ${modpackLoaderName(detail.modpack.loader)} release for Minecraft ${detail.modpack.minecraftVersion}. Helix backs up and validates before it keeps the update.`
                : modpackUpdateError !== null
                  ? modpackUpdateError
                  : modpackUpdateChecking
                    ? "This catalog check does not stop or change the server."
                    : `Checked against ${modpackCatalogName(detail.modpack.provider)}. Nothing was changed.`}
            </small>
          </div>
          <div class="modpack-update-actions">
            {modpackUpdateCandidate !== null && canManageServers && (
              <button class="button button--quiet" type="button" onClick={() => setPreviewOpen("update")}>
                Test update
              </button>
            )}
            {modpackUpdateCandidate !== null && (
              <button
                class="button button--primary"
                type="button"
                disabled={!canManageServers}
                title={manageTitle}
                onClick={() => setPending("update")}
              >
                <Icon name="backup" size={15} />
                Back up and update
              </button>
            )}
            {!modpackUpdateChecking && modpackUpdateCandidate === null && (
              <button
                class="button button--quiet"
                type="button"
                onClick={() =>
                  setModpackUpdateRevision((revision) => revision + 1)
                }
              >
                <Icon name="refresh" size={15} />
                Check again
              </button>
            )}
          </div>
        </section>
      )}
      {previewOpen === "clone" && canManageServers && canManageBackups && (
        <ModpackPreview
          key={`${detail.id}:clone`}
          detail={detail}
          candidate={null}
          csrfToken={csrfToken}
          onClose={() => setPreviewOpen(null)}
          onSessionExpired={onSessionExpired}
        />
      )}
      {previewOpen === "update" && canManageServers && detail.modpack && modpackUpdateCandidate && (
        <ModpackPreview
          key={`${detail.id}:${detail.modpack.versionId}:${modpackUpdateCandidate.id}`}
          detail={detail}
          candidate={modpackUpdateCandidate}
          csrfToken={csrfToken}
          onClose={() => setPreviewOpen(null)}
          onSessionExpired={onSessionExpired}
        />
      )}
      <ServerConfigNotice detail={detail} />
      {detail.kind === "hytale" && (
        <HytaleSignIn auth={detail.hytaleAuth} running={detail.status !== "stopped"} />
      )}
      <nav class="server-tabs" aria-label="Server tools">
        {nativeServerTabs
          .filter((item) => {
            if (item.id === "overview" || (detail.kind === "valheim" && item.id === "console")) return true;
            if (item.id === "players") return detail.kind === "minecraft";
            if (item.id === "marketplace") return detail.kind === "valheim" || supportsMarketplaceSoftware(detail.software);
            if (item.id === "settings") return detail.kind === "valheim" || (detail.settings !== null && detail.capabilities.includes("settings"));
            return detail.capabilities.includes(item.id);
          })
          .map((item) => (
            <button
              class={tab === item.id ? "is-active" : ""}
              type="button"
              key={item.id}
              onPointerEnter={preloadServerTool[item.id]}
              onFocus={preloadServerTool[item.id]}
              onClick={() => setTab(item.id)}
            >
              <Icon name={item.icon} size={16} />
              {item.id === "marketplace" && detail.software.toLowerCase() === "calcite" ? "Add-ons"
                : (detail.kind === "valheim" || detail.kind === "hytale") && item.id === "marketplace" ? "Mods" : item.label}
            </button>
          ))}
      </nav>
      <div class="server-tab-content">
        {detail.kind === "minecraft" && !isNativeMinecraft(detail.software) && <div hidden={tab !== "overview"}>
          <MinecraftBenchmark key={detail.id} detail={detail} csrfToken={csrfToken} canManage={canManageServers} onSessionExpired={onSessionExpired} />
        </div>}
        {tab === "overview" && (
          <>
            <section class="join-card join-card--diagnostics">
              {detail.loopbackOnly ? (
                <div class="join-address-grid"><article>
                  <span>HOST ONLY · LOOPBACK</span>
                  <strong>{joinAddress}</strong>
                  <small>Connect from the server host. LAN and internet forwarding are unavailable.</small>
                  {detail.settings?.onlineMode === false && <small>Player authentication is disabled. Keep this test server isolated.</small>}
                  <CopyButton text={joinAddress} />
                </article></div>
              ) : <>
              <div class="join-address-grid">
                <CustomAddressCard
                  detail={detail}
                  csrfToken={csrfToken}
                  canManageServers={canManageServers}
                  onSaved={refresh}
                  onSessionExpired={onSessionExpired}
                />
                <article>
                  <span>LOCAL / LAN</span>
                  <strong>{joinAddress}</strong>
                  <small>Use this address from the same LAN.</small>
                  <CopyButton text={joinAddress} />
                </article>
                <article>
                  <span>TAILSCALE</span>
                  <strong>
                    {tailscaleAddress === null
                      ? "Not detected"
                      : formatJoinAddress(tailscaleAddress, detail.gamePort)}
                  </strong>
                  <small>
                    {tailscaleAddress === null
                      ? "Install and connect Tailscale from Hooks to add this private address."
                      : "Use from devices on the same tailnet."}
                  </small>
                  {tailscaleAddress !== null && (
                    <CopyButton
                      text={formatJoinAddress(tailscaleAddress, detail.gamePort)}
                    />
                  )}
                </article>
                <article>
                  <span>PUBLIC INTERNET</span>
                  <strong>
                    {publicJoinAddress ?? "Not detected"}
                  </strong>
                  <small>{publicInternetNote}</small>
                  {publicJoinAddress !== null && (
                    <CopyButton text={publicJoinAddress} />
                  )}
                </article>
                {detail.software.toLowerCase() === "pumpkin" && detail.queryPort !== null && <article><span>BEDROCK · TCP + UDP</span><strong>{network?.addresses.privateIpv4 ? formatJoinAddress(network.addresses.privateIpv4, detail.queryPort) : `Port ${detail.queryPort}`}</strong><small>NetherNet clients matching this Pumpkin release. Separate from Java; no Geyser needed.</small></article>}
              </div>
              <div class="join-evidence">
                {!isReadyMarkerGame && (
                <span
                  class={`state-label state-label--${tcpDiagnostic.tone}`}
                >
                  TCP · {tcpDiagnostic.label}
                </span>
                )}
                <span
                  class={`state-label state-label--${udpDiagnostic.tone}`}
                >
                  UDP · {udpDiagnostic.label}
                </span>
                <small>
                  {usesUdpJoin
                    ? udpDiagnostic.detail
                    : tcpDiagnostic.detail === udpDiagnostic.detail
                      ? tcpDiagnostic.detail
                      : `${tcpDiagnostic.detail} ${udpDiagnostic.detail}`}
                </small>
              </div>
              {(detail.kind === "vrising" || canManageNetwork) && (
                <div class="join-setup-actions">
                  {detail.kind === "vrising" && detail.browserListing !== null && (
                    <label class={`check-row ${canManageServers ? "" : "is-disabled"}`}>
                      <input
                        class="toggle-input"
                        type="checkbox"
                        checked={detail.browserListing.listOnBrowser}
                        disabled={listingBusy || !canManageServers}
                        title={manageTitle}
                        onChange={(event) => void updateListing(event.currentTarget.checked)}
                      />
                      <span>
                        <strong>Show on the V Rising server list</strong>
                        <small>
                          Turns on EOS and Steam listing. While listed, the IP is hidden so friends can join from the in-game browser without a port-forward. Direct Connect to the public IP still needs UDP {detail.gamePort}{detail.queryPort === null ? "" : ` and ${detail.queryPort}`}.
                        </small>
                      </span>
                    </label>
                  )}
                  {canManageNetwork &&
                    (usesUdpJoin ? udpEvidence : tcpEvidence)?.externalReachability.state === "setup_available" && (
                      <button
                        class="button button--primary"
                        type="button"
                        disabled={exposureBusy}
                        onClick={() => void updatePublicAccess(true)}
                      >
                        {exposureBusy ? "Setting up…" : publicAccessCopy(detail.kind, true).title}
                      </button>
                    )}
                  {canManageNetwork &&
                    (usesUdpJoin ? udpEvidence : tcpEvidence)?.externalReachability.state === "host_configured" && (
                      <>
                        <button
                          class="button button--quiet"
                          type="button"
                          disabled={exposureBusy}
                          onClick={() => void updatePublicAccess(false)}
                        >
                          {exposureBusy ? "Removing…" : "Remove Helix host rules"}
                        </button>
                        <p class="settings-port-note">
                          {detail.kind === "minecraft"
                            ? "Use Whitelist if only approved players should join. Removing these host rules does not remove router forwarding."
                            : "Host firewall rules and router forwarding are separate. Remove unwanted forwarding in your router."}
                        </p>
                      </>
                    )}
                  <InlineError message={listingError} />
                  <InlineError message={exposureError} />
                  {listingNotice !== null && (
                    <p class="settings-port-note" role="status">
                      {listingNotice}
                    </p>
                  )}
                </div>
              )}
              </>}
            </section>
            <ServerPortsCard
              serverId={detail.id}
              kind={detail.kind}
              software={detail.software}
              gamePort={detail.gamePort}
              queryPort={detail.queryPort}
              extraPorts={detail.extraPorts}
              loopback={detail.loopbackOnly === true}
              lanAddress={detail.loopbackOnly ? "127.0.0.1" : network?.addresses.privateIpv4 ?? null}
              running={detail.status !== "stopped"}
              csrfToken={csrfToken}
              canManageServers={canManageServers}
              onSaved={refresh}
              onSessionExpired={onSessionExpired}
            />
            <div class="server-overview-grid">
              <section class="surface server-health">
                <div class="section-title">
                  <div>
                    <h2>Right now</h2>
                    <p>{isReadyMarkerGame ? "Live dedicated-server runtime" : "Live Minecraft and runtime state"}</p>
                  </div>
                  <span
                    class={`state-label state-label--${online ? "good" : "idle"}`}
                  >
                    {detail.status}
                  </span>
                </div>
                <div class={`server-health-stats${isReadyMarkerGame ? "" : " server-health-stats--with-tps"}`}>
                  <div>
                    <span>Players</span>
                    <strong>
                      {isReadyMarkerGame
                        ? `— / ${detail.maxPlayers}`
                        : `${detail.playersOnline} / ${detail.maxPlayers}`}
                    </strong>
                  </div>
                  <div>
                    <span>CPU</span>
                    <strong>{formatPercent(detail.cpuPercent)}</strong>
                  </div>
                  <div>
                    <span>Memory</span>
                    <strong>
                      {formatBytes(detail.memoryUsedMb * 1024 * 1024)}
                    </strong>
                    <small>
                      of {formatBytes(detail.memoryLimitMb * 1024 * 1024)}
                    </small>
                  </div>
                  {!isReadyMarkerGame && (
                    <div>
                      <span>TPS</span>
                      <strong>
                        {detail.tps === null ? "—" : detail.tps.toFixed(1)}
                      </strong>
                    </div>
                  )}
                  <div>
                    <span>Files</span>
                    <strong>{formatBytes(detail.diskBytes)}</strong>
                  </div>
                </div>
              </section>
              <section class="surface server-facts">
                <div class="section-title">
                  <div>
                    <h2>Build</h2>
                    <p>{isReadyMarkerGame ? "Isolated Helix runtime" : "Resolved and pinned by Helix"}</p>
                  </div>
                </div>
                <dl>
                  <div>
                    <dt>Software</dt>
                    <dd>{detail.software}</dd>
                  </div>
                  {isReadyMarkerGame ? (
                    <>
                      <div>
                        <dt>Steam app</dt>
                        <dd>{detail.build}</dd>
                      </div>
                      <div>
                        <dt>Runtime</dt>
                        <dd>Isolated dedicated-server container</dd>
                      </div>
                      <div>
                        <dt>Query UDP</dt>
                        <dd>{detail.queryPort ?? "—"}</dd>
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        <dt>Minecraft</dt>
                        <dd>{detail.minecraftVersion}</dd>
                      </div>
                      <div>
                        <dt>Build</dt>
                        <dd>{detail.build}</dd>
                      </div>
                      <div>
                        <dt>Runtime</dt>
                        <dd>{detail.software.toLowerCase() === "calcite" ? "Calx (no JVM)" : detail.software.toLowerCase() === "pumpkin" ? "Native Rust (no JVM)" : `Java ${detail.javaVersion}`}</dd>
                      </div>
                    </>
                  )}
                  <div>
                    <dt>Created</dt>
                    <dd>{formatTimestamp(detail.createdAtUnixMs)}</dd>
                  </div>
                </dl>
                <label class="check-row startup-toggle">
                  <input
                    class="toggle-input"
                    type="checkbox"
                    checked={detail.startOnBoot}
                    disabled={bootBusy || !canManageServers || detail.benchmarkExpiresAtUnixMs != null}
                    title={manageTitle}
                    onChange={(event) => void updateStartOnBoot(event.currentTarget.checked)}
                  />
                  <span>
                    <strong>{START_WITH_HOST_TITLE}</strong>
                    <small>{START_WITH_HOST_DETAIL}</small>
                  </span>
                </label>
                <InlineError message={bootError} />
                <AllocatedMemoryEditor
                  detail={detail}
                  csrfToken={csrfToken}
                  canManageServers={canManageServers}
                  otherServersMb={servers
                    .filter((other) => other.id !== detail.id)
                    .reduce((total, other) => total + Math.max(0, other.memoryLimitMb), 0)}
                  hostMemoryBytes={hostMemoryBytes}
                  onSaved={refresh}
                  onSessionExpired={onSessionExpired}
                />
                <AllocatedCpuEditor
                  detail={detail}
                  csrfToken={csrfToken}
                  canManageServers={canManageServers}
                  logicalCores={logicalCores}
                  onSaved={refresh}
                  onSessionExpired={onSessionExpired}
                />
              </section>
            </div>
          </>
        )}
        {tab === "console" && (
          <ConsolePanel
            drafts={drafts}
            detail={detail}
            csrfToken={csrfToken}
            canManageServers={canManageServers}
            onSessionExpired={onSessionExpired}
          />
        )}
        {tab === "settings" && detail.settings !== null && (
          <SettingsPanel
            drafts={drafts}
            detail={{ ...detail, settings: detail.settings }}
            csrfToken={csrfToken}
            servers={servers}
            canManageServers={canManageServers}
            canManageNetwork={canManageNetwork}
            restartSuccessRevision={restartSuccessRevision}
            onRestart={() => setPending("restart")}
            onSaved={refresh}
            onSessionExpired={onSessionExpired}
          />
        )}
        {tab === "files" && (
          <ServerFiles key={detail.id} detail={detail} csrfToken={csrfToken} canManage={canManageServers}
            onSessionExpired={onSessionExpired} onRefresh={refresh} onUpdate={() => setPending("update")} />
        )}
        {detail.kind === "valheim" && (tab === "settings" || tab === "marketplace") && <ValheimPanel key={`${detail.id}-${tab}`} detail={detail} csrfToken={csrfToken} canManage={canManageServers} onSessionExpired={onSessionExpired} onBackups={() => setTab("backups")} mode={tab === "settings" ? "settings" : "mods"} />}
        {tab === "backups" && (
          <BackupsPanel
            server={server}
            csrfToken={csrfToken}
            refreshKey={refreshKey}
            canManageServers={canManageServers}
            canManageBackups={canManageBackups}
            onCreate={() => setPending("backup")}
            onRefresh={refresh}
            onSessionExpired={onSessionExpired}
          />
        )}
        {tab === "logs" && <LogsPanel detail={detail} csrfToken={csrfToken} />}
        {tab === "players" && (
          <PlayerAnalyticsPanel
            serverId={detail.id}
            csrfToken={csrfToken}
            onSessionError={playerSessionError}
          />
        )}
        {tab === "performance" && <PerformancePanel detail={detail} />}
        {tab === "marketplace" &&
          supportsMarketplaceSoftware(detail.software) && (
            <MarketplaceRoute
              server={{
                id: detail.id,
                name: detail.name,
                software: detail.software,
                minecraftVersion: detail.minecraftVersion,
                status: detail.status,
              }}
              csrfToken={csrfToken}
              canManageServers={canManageServers}
              onSessionExpired={onSessionExpired}
              onInstalled={refresh}
            />
          )}
        {tab === "advanced" && (
          <section class="server-tool advanced-panel">
            <div class="tool-head">
              <div>
                <h2>Runtime identity</h2>
                <p>
                  Exact facts for troubleshooting and audits. Credentials are
                  never returned here.
                </p>
              </div>
              <div class="advanced-actions">
                {detail.kind === "minecraft" && canManageServers && canManageBackups &&
                  runtimeSoftware(detail.software) !== null && runtimeSoftware(detail.software) !== "pumpkin" && (
                  <button type="button" class="button button--quiet" onClick={() => setPreviewOpen("clone")}>
                    Test a clone
                  </button>
                )}
                {detail.software.toLowerCase() === "custom jar" ? (
                  <span
                    class="advanced-update-note"
                    title="Replace a custom JAR through a reviewed backup and manual migration. Helix cannot verify its publisher or choose a compatible replacement automatically."
                  >
                    <Icon name="info" size={15} />
                    Manual JAR updates
                  </span>
                ) : detail.software.toLowerCase() === "calcite" ? (
                  <span class="advanced-update-note">
                    <Icon name="info" size={15} />
                    Pinned Calcite build
                  </span>
                ) : detail.kind === "valheim" && detail.runtimeImage === "helix-valheim-runtime:3" ? (
                  <button class="button button--quiet" type="button" onClick={() => setTab("settings")}>
                    <Icon name="update" size={15} /> Software updates &amp; repair
                  </button>
                ) : detail.kind === "minecraft" && detail.modpack === null && runtimeSoftware(detail.software) !== null ? null : (
                  <button
                    class="button button--quiet"
                    type="button"
                    disabled={
                      !canManageServers ||
                      (detail.modpack !== null &&
                        modpackUpdateChecked &&
                        modpackUpdateCandidate === null &&
                        modpackUpdateError === null)
                    }
                    title={manageTitle}
                    onClick={() => setPending("update")}
                  >
                    <Icon name="update" size={15} />
                    {detail.modpack !== null && modpackUpdateCandidate !== null
                      ? "Back up and update modpack"
                      : detail.modpack !== null && modpackUpdateChecked && modpackUpdateError === null
                        ? "Modpack is current"
                        : "Check for update"}
                  </button>
                )}
                <button
                  class="button button--danger-quiet"
                  type="button"
                  disabled={!canManageServers}
                  title={manageTitle}
                  onClick={() => setRemoveOpen(true)}
                >
                  <Icon name="trash" size={15} />
                  Remove server
                </button>
              </div>
            </div>
            <ServerRuntimeControls detail={detail} csrfToken={csrfToken} canManage={canManageServers} onComplete={refresh} onSessionExpired={onSessionExpired} onBackups={() => setTab("backups")} />
            <ServerTransferCard detail={detail} servers={servers} csrfToken={csrfToken} canManage={canManageServers} onComplete={refresh} onSessionExpired={onSessionExpired} />
            {isReadyMarkerGame && (
              <>
                <AllocatedMemoryEditor
                  detail={detail}
                  csrfToken={csrfToken}
                  canManageServers={canManageServers}
                  otherServersMb={servers
                    .filter((other) => other.id !== detail.id)
                    .reduce((total, other) => total + Math.max(0, other.memoryLimitMb), 0)}
                  hostMemoryBytes={hostMemoryBytes}
                  onSaved={refresh}
                  onSessionExpired={onSessionExpired}
                />
                <AllocatedCpuEditor
                  detail={detail}
                  csrfToken={csrfToken}
                  canManageServers={canManageServers}
                  logicalCores={logicalCores}
                  onSaved={refresh}
                  onSessionExpired={onSessionExpired}
                />
              </>
            )}
            <dl class="advanced-facts">
              <div>
                <dt>
                  Instance{" "}
                  <InfoTip text="Helix’s internal name for this container. It is not the world name players see." />
                </dt>
                <dd>
                  <code title={detail.instanceName}>{detail.instanceName}</code>
                </dd>
              </div>
              <div>
                <dt>
                  Backend{" "}
                  <InfoTip text="The game runs in a Docker container as a dedicated numeric Linux user, not as root and not as your login account." />
                </dt>
                <dd>Docker · isolated numeric user</dd>
              </div>
              <div>
                <dt>
                  Runtime image{" "}
                  <InfoTip text="The exact container image Helix starts. A digest pin means Helix will not silently float to a different build." />
                </dt>
                <dd>
                  <code title={detail.runtimeImage}>{detail.runtimeImage}</code>
                </dd>
              </div>
              {detail.kind === "minecraft" && <div>
                <dt>
                  Server SHA-256{" "}
                  <InfoTip text="A fingerprint of the server JAR Helix installed. If this changes, the file on disk is not the same bytes Helix verified." />
                </dt>
                <dd>
                  <code title={detail.artifactSha256}>{detail.artifactSha256}</code>
                </dd>
              </div>}
              <div>
                <dt>
                  Data path{" "}
                  <InfoTip text="The host folder mounted into the container. Worlds, mods, plugins, and configs live here." />
                </dt>
                <dd>
                  <code title={detail.dataPath}>{detail.dataPath}</code>
                </dd>
              </div>
              <div>
                <dt>
                  Game port{" "}
                  <InfoTip text="The port players connect to. Extra ports for plugins and mods are on the Overview tab." />
                </dt>
                <dd>
                  <code>{detail.gamePort} · {portProfile(detail.kind, detail.software).gameProtocol}</code>
                  {detail.extraPorts.length > 0 && <small class="advanced-facts__extra">+ {detail.extraPorts.map((entry) => entry.port).join(", ")}</small>}
                </dd>
              </div>
              <div>
                <dt>
                  Allocated memory{" "}
                  <InfoTip text="Docker and Java are both capped at this amount. Raising it republishes the container." />
                </dt>
                <dd>{formatMemoryGiB(detail.memoryLimitMb)}</dd>
              </div>
              <div>
                <dt>
                  Console{" "}
                  <InfoTip text="Loopback only means RCON listens on 127.0.0.1 on this host. The dashboard talks to Minecraft locally. That port is not opened to the LAN or internet, and it is not the game port players join." />
                </dt>
                <dd>{detail.kind === "minecraft" ? "RCON on loopback only" : detail.kind === "hytale" ? "Server input pipe" : detail.capabilities.includes("console") ? "Loopback only" : "No command console"}</dd>
              </div>
              <div>
                <dt>
                  OOM killed{" "}
                  <InfoTip text="The Linux kernel killed the process because it ran out of memory. Raise allocated memory or reduce plugins/mods if this is Yes after a crash." />
                </dt>
                <dd>
                  {detail.containerState.OOMKilled === true ? "Yes" : "No"}
                </dd>
              </div>
              <div>
                <dt>
                  Process ID{" "}
                  <InfoTip text="The current Linux PID inside the container while it is running. Blank when the container is stopped." />
                </dt>
                <dd>
                  {typeof detail.containerState.Pid === "number"
                    ? detail.containerState.Pid
                    : "—"}
                </dd>
              </div>
              <div>
                <dt>
                  Exit code{" "}
                  <InfoTip text="What the process returned last time it stopped. 0 is a clean exit. Anything else is a crash or an explicit non-zero stop." />
                </dt>
                <dd>
                  {typeof detail.containerState.ExitCode === "number"
                    ? detail.containerState.ExitCode
                    : "—"}
                </dd>
              </div>
            </dl>
          </section>
        )}
      </div>
      {pending !== null && (
        <ServerActionDialog
          server={server}
          action={pending}
          csrfToken={csrfToken}
          onClose={() => setPending(null)}
          onComplete={completePendingAction}
          onSessionExpired={onSessionExpired}
          modpack={detail.modpack}
          onViewSafetyBackup={() => {
            setPending(null);
            setTab("backups");
            setRefreshKey((value) => value + 1);
          }}
        />
      )}
      {appearanceOpen && (
        <ServerIconDialog
          server={server}
          csrfToken={csrfToken}
          onClose={() => setAppearanceOpen(false)}
          onSaved={refresh}
          onSessionExpired={onSessionExpired}
        />
      )}
      {removeOpen && (
        <RemoveNativeServerDialog
          server={server}
          csrfToken={csrfToken}
          onClose={() => setRemoveOpen(false)}
          onRemoved={async () => {
            onBack();
            await onRefresh();
          }}
          onSessionExpired={onSessionExpired}
        />
      )}
    </div>
  );
}

function ImportedServerPage({
  server,
  csrfToken,
  canManageServers,
  onBack,
  onRefresh,
  onHide,
  onCopyIntoHelix,
  onSessionExpired,
}: {
  server: ManagedServer;
  csrfToken: string;
  canManageServers: boolean;
  onBack: () => void;
  onRefresh: () => Promise<void>;
  onHide: () => void;
  onCopyIntoHelix: () => void;
  onSessionExpired: () => void;
}) {
  const [pending, setPending] = useState<ServerAction | null>(null);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [hideOpen, setHideOpen] = useState(false);
  const live = serverIsLive(server.status);
  const primaryAction = serverPrimaryLifecycleAction(server);
  const panelUrl =
    typeof window === "undefined"
      ? null
      : importedServerPanelUrl(server, window.location.hostname);
  const manageTitle = canManageServers
    ? undefined
    : "Requires games.manage permission";
  return (
    <div class="page page--server-detail">
      <button class="back-link" type="button" onClick={onBack}>
        <Icon name="back" size={16} />
        All servers
      </button>
      <header class="server-detail-head">
        <div class="server-title">
          <ServerArtwork server={server} size="detail" />
          <div>
            <span class="eyebrow">IMPORTED · AMP REMAINS SEPARATE</span>
            <h1>{server.name}</h1>
            <p>
              {server.software} {server.version} · Port{" "}
              {server.gamePort ?? "not reported"}
            </p>
          </div>
        </div>
        <div class="server-detail-actions">
          <button
            class="button button--quiet"
            type="button"
            disabled={!canManageServers}
            title={manageTitle}
            onClick={() => setAppearanceOpen(true)}
          >
            <Icon name="edit" size={15} />
            Icon
          </button>
          {primaryAction === "restart" ? (
            <>
              <button
                class="button button--quiet"
                type="button"
                disabled={!canManageServers}
                title={manageTitle}
                onClick={() => setPending("restart")}
              >
                <Icon name="restart" size={15} />
                Restart
              </button>
              {panelUrl !== null && (
                <a
                  class="button button--quiet"
                  href={panelUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open AMP
                  <Icon name="external" size={14} />
                </a>
              )}
              <button
                class="button button--quiet"
                type="button"
                disabled={!canManageServers}
                title={manageTitle}
                onClick={onCopyIntoHelix}
              >
                <Icon name="folder" size={15} />
                Copy into Helix
              </button>
              <button
                class="button button--danger-quiet"
                type="button"
                disabled={!canManageServers}
                title={manageTitle}
                onClick={() => setPending("stop")}
              >
                <Icon name="stop" size={15} />
                Stop
              </button>
            </>
          ) : (
            <>
              {primaryAction === "start" && (
                <button
                  class="button button--primary"
                  type="button"
                  disabled={!canManageServers}
                  title={manageTitle}
                  onClick={() => setPending("start")}
                >
                  <Icon name="play" size={15} />
                  Start
                </button>
              )}
              {panelUrl !== null && (
                <a
                  class="button button--quiet"
                  href={panelUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open AMP
                  <Icon name="external" size={14} />
                </a>
              )}
              <button
                class="button button--quiet"
                type="button"
                disabled={!canManageServers}
                title={manageTitle}
                onClick={onCopyIntoHelix}
              >
                <Icon name="folder" size={15} />
                Copy into Helix
              </button>
              {server.panelRunning && (
                <button
                  class="button button--danger-quiet"
                  type="button"
                  disabled={!canManageServers}
                  title={manageTitle}
                  onClick={() => setPending("stop")}
                >
                  <Icon name="stop" size={15} />
                  Stop
                </button>
              )}
            </>
          )}
          <button
            class="button button--danger-quiet"
            type="button"
            disabled={!canManageServers}
            title={manageTitle}
            onClick={() => setHideOpen(true)}
          >
            <Icon name="trash" size={15} />
            Remove from Helix
          </button>
        </div>
      </header>
      <section class="imported-notice">
        <Icon name="external" />
        <div>
          <strong>This server still belongs to AMP</strong>
          <p>
            Helix reads AMP's real instance state, including idle/sleep, and
            offers basic lifecycle shortcuts so the host is visible in one
            place. Idle means the game is sleeping; AMP's manager is often still
            running. It does not pretend this is a Helix-managed server.{" "}
            <strong>Copy into Helix</strong> makes a new native server from a
            stopped world and leaves AMP's files alone.
          </p>
        </div>
      </section>
      <div class="server-overview-grid">
        <section class="surface server-health">
          <div class="section-title">
            <div>
              <h2>Imported status</h2>
              <p>Compatibility inventory from AMP</p>
            </div>
            <span
              class={`state-label state-label--${serverStatusTone(server.status)}`}
            >
              {serverStatusLabel(server.status, server.manager)}
            </span>
          </div>
          <div class="server-health-stats">
            <div>
              <span>Players</span>
              <strong>
                {serverPlayerHeadline(server)}
              </strong>
            </div>
            <div>
              <span>CPU</span>
              <strong>{live ? formatPercent(server.cpuPercent) : "—"}</strong>
            </div>
            <div>
              <span>Memory</span>
              <strong>{formatBytes(server.memoryUsedMb * 1024 * 1024)}</strong>
              <small>of {formatBytes(server.memoryLimitMb * 1024 * 1024)}</small>
            </div>
            <div>
              <span>AMP manager</span>
              <strong>{server.panelRunning ? "Running" : "Stopped"}</strong>
            </div>
          </div>
        </section>
        <section class="surface server-facts">
          <div class="section-title">
            <div>
              <h2>AMP identity</h2>
              <p>Read-only compatibility facts</p>
            </div>
          </div>
          <dl>
            <div>
              <dt>Instance</dt>
              <dd>{server.instanceName}</dd>
            </div>
            <div>
              <dt>Path</dt>
              <dd>
                <code>{server.path}</code>
              </dd>
            </div>
            <div>
              <dt>Game port</dt>
              <dd>{server.gamePort ?? "—"}</dd>
            </div>
            <div>
              <dt>Startup</dt>
              <dd>{server.startOnBoot ? "After host boot" : "Start yourself"}</dd>
            </div>
          </dl>
        </section>
      </div>
      {pending !== null && (
        <ServerActionDialog
          server={server}
          action={pending}
          csrfToken={csrfToken}
          onClose={() => setPending(null)}
          onComplete={onRefresh}
          onSessionExpired={onSessionExpired}
        />
      )}
      {appearanceOpen && (
        <ServerIconDialog
          server={server}
          csrfToken={csrfToken}
          onClose={() => setAppearanceOpen(false)}
          onSaved={onRefresh}
          onSessionExpired={onSessionExpired}
        />
      )}
      {hideOpen && (
        <Dialog
          title={`Remove ${server.name} from Helix?`}
          onClose={() => setHideOpen(false)}
        >
          <div class="dialog-copy">
            <p>
              This hides the imported connection in this browser. It does not
              stop or delete anything in AMP.
            </p>
            <p>
              Use <strong>Open AMP</strong> for an upstream deletion. Hidden
              connections can be restored from the Servers page.
            </p>
          </div>
          <div class="dialog-actions">
            <button
              class="button button--quiet"
              type="button"
              onClick={() => setHideOpen(false)}
            >
              Cancel
            </button>
            <button
              class="button button--danger"
              type="button"
              onClick={() => {
                setHideOpen(false);
                onHide();
              }}
            >
              Hide connection
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

type ServerFilter = "all" | "helix" | "minecraft" | "vrising" | "valheim" | "terraria" | "palworld" | ManagedGameKind | "imported";

function isMinecraftServer(server: ManagedServer): boolean {
  if (server.kind !== "minecraft" && server.kind !== "imported") return false;
  if (server.kind === "minecraft") return true;
  return /minecraft|calcite|pumpkin|paper|purpur|folia|leaves|fabric|forge|spigot|bukkit|velocity|sponge|quilt|pufferfish|neoforge/iu.test(
    `${server.software} ${server.version}`,
  );
}

function isVRisingServer(server: ManagedServer): boolean {
  return server.kind === "vrising" || /v\s*rising/iu.test(server.software);
}

function isValheimServer(server: ManagedServer): boolean {
  return server.kind === "valheim" || /valheim/iu.test(server.software);
}

function isTerrariaServer(server: ManagedServer): boolean {
  return server.kind === "terraria" || /terraria|tmodloader/iu.test(server.software);
}

function isPalworldServer(server: ManagedServer): boolean {
  return server.kind === "palworld" || /palworld/iu.test(server.software);
}

function isManagedGameServer(server: ManagedServer, kind: ManagedGameKind): boolean {
  return server.kind === kind || managedGameKindFromSoftware(server.software) === kind;
}

export function NewServerChooser({
  onMinecraft,
  onVRising,
  onValheim,
  onTerraria,
  onPalworld,
  onManaged,
  onMigrate,
  onClose,
}: {
  onMinecraft: () => void;
  onVRising: () => void;
  onValheim: () => void;
  onTerraria: () => void;
  onPalworld: () => void;
  onManaged: (game: ManagedGameKind) => void;
  onMigrate: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog title="New server" onClose={onClose} wide>
      <div class="game-create-grid">
        <button type="button" onClick={onMinecraft}>
          <span class="game-create-icon game-create-icon--minecraft">
            <GameMark game="minecraft" size={32} />
          </span>
          <span>
            <strong>Minecraft: Java Edition</strong>
            <small>
              Paper, Fabric, Forge, NeoForge, Quilt, Pufferfish, and Modrinth or CurseForge packs.
            </small>
          </span>
        </button>
        <button type="button" onClick={onVRising}>
          <span class="game-create-icon game-create-icon--vrising">
            <GameMark game="vrising" size={32} />
          </span>
          <span>
            <strong>V Rising</strong>
            <small>
              Dedicated server in an isolated Helix container. Show it on the in-game list, then start it.
            </small>
          </span>
        </button>
        <button type="button" onClick={onValheim}>
          <span class="game-create-icon game-create-icon--valheim">
            <GameMark game="valheim" size={32} />
          </span>
          <span>
            <strong>Valheim</strong>
            <small>
              World settings, crossplay and Thunderstore mods with backups.
            </small>
          </span>
        </button>
        <button type="button" onClick={onTerraria}>
          <span class="game-create-icon game-create-icon--terraria">
            <GameMark game="terraria" size={32} />
          </span>
          <span>
            <strong>Terraria</strong>
            <small>
              Vanilla or tModLoader. Add .tmod files to mods/ and restart.
            </small>
          </span>
        </button>
        <button type="button" onClick={onPalworld}>
          <span class="game-create-icon game-create-icon--palworld">
            <GameMark game="palworld" size={32} />
          </span>
          <span>
            <strong>Palworld</strong>
            <small>
              SteamCMD dedicated server in an isolated Helix container. Needs 8+ GiB of memory.
            </small>
          </span>
        </button>
        {MANAGED_GAMES.map((info) => (
          <button key={info.id} type="button" onClick={() => onManaged(info.id)}>
            <span class={`game-create-icon game-create-icon--${info.id}`}>
              <GameMark game={info.id} size={32} />
            </span>
            <span>
              <strong>{info.label}</strong>
              <small>{info.blurb}</small>
            </span>
          </button>
        ))}
        <button type="button" onClick={onMigrate}>
          <span class="game-create-icon">
            <Icon name="folder" size={32} />
          </span>
          <span>
            <strong>Copy an existing server</strong>
            <small>
              Bring a stopped AMP or Pterodactyl world into a new Helix server. The old files stay put.
            </small>
          </span>
        </button>
      </div>
      <div class="server-platform-note">
        <Icon name="info" size={16} />
        <span>
          <strong>Nothing is installed on the host OS</strong>
          Helix already runs each dedicated server in a private container. You pick RAM and an optional CPU cap; Helix handles the Docker limits. Backups, start-on-boot, files, and logs work the same way across games.
        </span>
      </div>
      <div class="dialog-actions">
        <button class="button button--quiet" type="button" onClick={onClose}>
          Close
        </button>
      </div>
    </Dialog>
  );
}

export function ServersPage({
  data,
  csrfToken,
  canManageServers,
  canManageBackups,
  canManageNetwork,
  onSessionExpired,
}: {
  data: DashboardData;
  csrfToken: string;
  canManageServers: boolean;
  canManageBackups: boolean;
  canManageNetwork: boolean;
  onSessionExpired: () => void;
}) {
  const [drafts] = useState<ServerDrafts>(() => ({ commands: new Map(), settings: new Map() }));
  const [chooseGame, setChooseGame] = useState(false);
  const [creatingMinecraft, setCreatingMinecraft] = useState(false);
  const [creatingVRising, setCreatingVRising] = useState(false);
  const [creatingValheim, setCreatingValheim] = useState(false);
  const [creatingTerraria, setCreatingTerraria] = useState(false);
  const [creatingPalworld, setCreatingPalworld] = useState(false);
  const [creatingManaged, setCreatingManaged] = useState<ManagedGameKind | null>(null);
  const [creatingMigrate, setCreatingMigrate] = useState(false);
  const [migrateAmpId, setMigrateAmpId] = useState<string | null>(null);
  const [portPoolOpen, setPortPoolOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    typeof window === "undefined" ? null : serverIdFromHash(window.location.hash),
  );
  const [filter, setFilter] = useState<ServerFilter>("all");
  const [hiddenImported, setHiddenImported] = useState<string[]>(
    readHiddenImportedServers,
  );
  const [forgottenImported, setForgottenImported] = useState<string[]>(
    readForgottenImportedServers,
  );
  const [removed, setRemoved] = useState<TrashedNativeServerCatalog | null>(
    null,
  );
  const [removedError, setRemovedError] = useState<string | null>(null);
  const [busyTrash, setBusyTrash] = useState<string | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<TrashedNativeServer | null>(
    null,
  );
  const [forgetTarget, setForgetTarget] = useState<ManagedServer | null>(null);
  useEffect(() => {
    const apply = (): void => {
      setSelectedId(serverIdFromHash(window.location.hash));
    };
    window.addEventListener("hashchange", apply);
    return () => window.removeEventListener("hashchange", apply);
  }, []);
  const allServers = data.servers.data ?? [];
  const servers = allServers.filter(
    (server) =>
      !hiddenImported.includes(server.id) &&
      !forgottenImported.includes(server.id),
  );
  const hiddenServers = allServers.filter(
    (server) =>
      hiddenImported.includes(server.id) &&
      !forgottenImported.includes(server.id),
  );
  const selected =
    selectedId === null
      ? null
      : (servers.find((server) => server.id === selectedId) ?? null);
  const logicalCores = data.overview.data?.cpu.logicalCores ?? 8;
  const availableMemoryBytes = data.overview.data?.memory.availableBytes ?? null;
  const hostMemoryBytes = data.overview.data?.memory.totalBytes ?? null;
  const overcommit = memoryOvercommit(allServers, hostMemoryBytes);
  const loadRemoved = useCallback(async (): Promise<void> => {
    try {
      setRemoved(await getTrashedNativeServers(csrfToken));
      setRemovedError(null);
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setRemovedError(describeError(requestError));
    }
  }, [csrfToken, onSessionExpired]);
  useEffect(() => {
    void loadRemoved();
  }, [loadRemoved, servers.length]);

  const hideImportedServer = (id: string): void => {
    const next = [...new Set([...hiddenImported, id])];
    setHiddenImported(next);
    saveHiddenImportedServers(next);
    if (selectedId === id) window.location.hash = "#servers";
  };
  const showImportedServer = (id: string): void => {
    const next = hiddenImported.filter((item) => item !== id);
    setHiddenImported(next);
    saveHiddenImportedServers(next);
  };
  const restoreRemoved = async (trashId: string): Promise<void> => {
    if (busyTrash !== null) return;
    setBusyTrash(trashId);
    setRemovedError(null);
    try {
      await restoreTrashedNativeServer(trashId, csrfToken);
      await Promise.all([loadRemoved(), data.refresh()]);
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setRemovedError(describeError(requestError));
    } finally {
      setBusyTrash(null);
    }
  };
  const forgetHiddenImported = (id: string): void => {
    const next = forgetImportedServer(id, hiddenImported, forgottenImported);
    setHiddenImported(next.hidden);
    setForgottenImported(next.forgotten);
    setForgetTarget(null);
    if (selectedId === id) window.location.hash = "#servers";
  };

  const migrateDialog = creatingMigrate ? (
    <MigrateServerDialog
      csrfToken={csrfToken}
      servers={servers}
      canManageNetwork={canManageNetwork}
      logicalCores={logicalCores}
      initialAmpId={migrateAmpId}
      onClose={() => {
        setCreatingMigrate(false);
        setMigrateAmpId(null);
      }}
      onComplete={async () => {
        await data.refresh();
        await loadRemoved();
      }}
      onSessionExpired={onSessionExpired}
    />
  ) : null;

  if (selected !== null) {
    return (
      <>
        {selected.manager === "helix" ? (
          <NativeServerPage
            key={selected.id}
            drafts={drafts}
            server={selected}
            servers={servers}
            csrfToken={csrfToken}
            canManageServers={canManageServers}
            canManageBackups={canManageBackups}
            canManageNetwork={canManageNetwork}
            hostInventory={data.inventory.data}
            hostMemoryBytes={hostMemoryBytes}
            logicalCores={logicalCores}
            onBack={() => {
              window.location.hash = "#servers";
            }}
            onRefresh={data.refresh}
            onSessionExpired={onSessionExpired}
            refreshIntervalMs={data.refreshIntervalMs}
          />
        ) : (
          <ImportedServerPage
            key={selected.id}
            server={selected}
            csrfToken={csrfToken}
            canManageServers={canManageServers}
            onBack={() => {
              window.location.hash = "#servers";
            }}
            onRefresh={data.refresh}
            onHide={() => hideImportedServer(selected.id)}
            onCopyIntoHelix={() => {
              setMigrateAmpId(selected.id);
              setCreatingMigrate(true);
            }}
            onSessionExpired={onSessionExpired}
          />
        )}
        {migrateDialog}
      </>
    );
  }

  const visibleServers = servers.filter(
    (server) =>
      filter === "all" ||
      (filter === "helix"
        ? server.manager === "helix"
        : filter === "minecraft"
          ? isMinecraftServer(server)
          : filter === "vrising"
            ? isVRisingServer(server)
            : filter === "valheim"
              ? isValheimServer(server)
              : filter === "terraria"
                ? isTerrariaServer(server)
                : filter === "palworld"
                  ? isPalworldServer(server)
                  : isManagedGameKind(filter)
                    ? isManagedGameServer(server, filter)
                  : server.manager !== "helix"),
  );
  const online = servers.filter((server) => serverIsLive(server.status));
  const connected = online.reduce(
    (total, server) => total + (server.playerCountVerified ? server.playersOnline : 0),
    0,
  );
  const playerSummary = online.some((server) => !server.playerCountVerified)
    ? connected > 0 ? `At least ${connected} connected` : "Player count unavailable"
    : `${connected} ${connected === 1 ? "player" : "players"} connected`;
  const helixManaged = servers.filter(
    (server) => server.manager === "helix",
  ).length;
  const imported = servers.length - helixManaged;
  // Only games that have servers get a filter, so the row stays readable.
  const gameFilters: Array<{ id: typeof filter; label: string; count: number }> = [
    { id: "minecraft", label: "Minecraft", count: servers.filter(isMinecraftServer).length },
    { id: "vrising", label: "V Rising", count: servers.filter(isVRisingServer).length },
    { id: "valheim", label: "Valheim", count: servers.filter(isValheimServer).length },
    { id: "terraria", label: "Terraria", count: servers.filter(isTerrariaServer).length },
    { id: "palworld", label: "Palworld", count: servers.filter(isPalworldServer).length },
    ...MANAGED_GAMES.map((info) => ({ id: info.id as typeof filter, label: info.label, count: servers.filter((server) => isManagedGameServer(server, info.id)).length })),
  ];
  return (
    <div class="page page--servers">
      <PageHead
        title="Game servers"
        detail={
          data.servers.data === null
            ? data.servers.phase === "loading" ? "Loading server status…" : "Server status unavailable"
            : `${online.length} online · ${playerSummary}${data.servers.phase === "stale" ? " · Last known status" : ""}`
        }
        actions={
          <>
            <button
              class="button button--quiet"
              type="button"
              disabled={!canManageServers}
              title={canManageServers ? undefined : "Requires games.manage permission"}
              onPointerEnter={PortPoolDialog.preload}
              onFocus={PortPoolDialog.preload}
              onClick={() => setPortPoolOpen(true)}
            >
              <Icon name="network" />
              Port pools
            </button>
            <button
              class="button button--primary button--create"
              type="button"
              disabled={!canManageServers}
              title={
                canManageServers ? undefined : "Requires games.manage permission"
              }
              onPointerEnter={CreateServerDialog.preload}
              onFocus={CreateServerDialog.preload}
              onClick={() => setChooseGame(true)}
            >
              <Icon name="plus" />
              New server
            </button>
          </>
        }
      />
      <InlineError message={data.servers.error ?? removedError} />
      {overcommit !== null && (
        <div class="backup-capability-note memory-overcommit" role="status">
          <Icon name="warning" size={15} />
          <span>
            Servers may use {formatMemoryGiB(overcommit.allocatedMb)} of memory together, but this machine has{" "}
            {formatMemoryGiB(overcommit.hostMb)}. If several get busy at once, Linux stops one of them to free
            memory. Lower the largest allocations or keep some servers stopped.
          </span>
        </div>
      )}
      <nav class="server-game-filters" aria-label="Filter servers">
        <button
          class={filter === "all" ? "is-active" : ""}
          aria-pressed={filter === "all"}
          type="button"
          onClick={() => setFilter("all")}
        >
          All <span>{servers.length}</span>
        </button>
        <button
          class={filter === "helix" ? "is-active" : ""}
          aria-pressed={filter === "helix"}
          type="button"
          onClick={() => setFilter("helix")}
        >
          Helix <span>{helixManaged}</span>
        </button>
        {gameFilters
          .filter((entry) => entry.count > 0 || filter === entry.id)
          .map((entry) => (
            <button
              key={entry.id}
              class={filter === entry.id ? "is-active" : ""}
              aria-pressed={filter === entry.id}
              type="button"
              onClick={() => setFilter(entry.id)}
            >
              {entry.label} <span>{entry.count}</span>
            </button>
          ))}
        {(imported > 0 || filter === "imported") && (
          <button
            class={filter === "imported" ? "is-active" : ""}
            aria-pressed={filter === "imported"}
            type="button"
            onClick={() => setFilter("imported")}
          >
            Imported <span>{imported}</span>
          </button>
        )}
      </nav>
      <section class="prism-server-grid" aria-label="Server list">
        {visibleServers.map((server) => (
          <ServerCard
            key={server.id}
            server={server}
            csrfToken={csrfToken}
            canManageServers={canManageServers}
            onRefresh={data.refresh}
            onSessionExpired={onSessionExpired}
          />
        ))}
        {data.servers.phase === "loading" && (
          <div class="table-state">Loading server workloads…</div>
        )}
        {data.servers.data !== null && data.servers.phase !== "loading" && visibleServers.length === 0 && (
          <div class="empty-state">
            <Icon name="servers" size={28} />
            <strong>
              {servers.length === 0
                ? "No servers yet"
                : "No servers in this view"}
            </strong>
            <span>
              {hiddenServers.length > 0
                ? "You can show a hidden connection under Removed and hidden."
                : servers.length > 0
                  ? "Choose another filter to see your servers."
                  : canManageServers
                    ? "Choose New server to host a game in Helix or copy an existing server."
                    : "An administrator can add a game server here."}
            </span>
          </div>
        )}
      </section>
      {((removed?.servers.length ?? 0) > 0 || hiddenServers.length > 0) && (
        <details class="removed-servers surface">
          <summary>
            <span>
              <Icon name="trash" size={16} />
              <strong>Removed and hidden</strong>
            </span>
            <em>{(removed?.servers.length ?? 0) + hiddenServers.length}</em>
          </summary>
          <div class="removed-server-list">
            {removed?.servers.map((item) => (
              <article key={item.trashId}>
                <div>
                  <strong>{item.name}</strong>
                  <span>
                    {item.software} {item.minecraftVersion} · Port{" "}
                    {item.gamePort}
                  </span>
                  <small>
                    Removed {formatTimestamp(item.trashedAtUnixMs)} · data{" "}
                    {item.dataPresent ? "preserved" : "needs attention"} ·
                    backups {item.backupsPreserved ? "preserved" : "none found"}
                  </small>
                </div>
                <div class="removed-server-actions">
                  <button
                    class="button button--quiet"
                    type="button"
                    disabled={
                      !canManageServers ||
                      busyTrash !== null ||
                      !item.dataPresent
                    }
                    onClick={() => void restoreRemoved(item.trashId)}
                  >
                    {busyTrash === item.trashId
                      ? "Restoring…"
                      : "Restore stopped"}
                  </button>
                  <button
                    class="button button--danger"
                    type="button"
                    disabled={!canManageServers || busyTrash !== null}
                    title={
                      canManageServers
                        ? undefined
                        : "Requires games.manage permission"
                    }
                    onClick={() => setPurgeTarget(item)}
                  >
                    Delete forever
                  </button>
                </div>
              </article>
            ))}
            {hiddenServers.map((item) => (
              <article key={item.id}>
                <div>
                  <strong>{item.name}</strong>
                  <span>Hidden AMP connection</span>
                  <small>The upstream server was never changed.</small>
                </div>
                <div class="removed-server-actions">
                  <button
                    class="button button--quiet"
                    type="button"
                    onClick={() => showImportedServer(item.id)}
                  >
                    Show again
                  </button>
                  <button
                    class="button button--danger"
                    type="button"
                    onClick={() => setForgetTarget(item)}
                  >
                    Forget here
                  </button>
                </div>
              </article>
            ))}
          </div>
          {removed !== null && <p>{removed.policy.note}</p>}
        </details>
      )}
      {chooseGame && (
        <NewServerChooser
          onClose={() => setChooseGame(false)}
          onMinecraft={() => {
            setChooseGame(false);
            setCreatingMinecraft(true);
          }}
          onVRising={() => {
            setChooseGame(false);
            setCreatingVRising(true);
          }}
          onValheim={() => {
            setChooseGame(false);
            setCreatingValheim(true);
          }}
          onTerraria={() => {
            setChooseGame(false);
            setCreatingTerraria(true);
          }}
          onPalworld={() => {
            setChooseGame(false);
            setCreatingPalworld(true);
          }}
          onManaged={(managed) => {
            setChooseGame(false);
            setCreatingManaged(managed);
          }}
          onMigrate={() => {
            setChooseGame(false);
            setMigrateAmpId(null);
            setCreatingMigrate(true);
          }}
        />
      )}
      {creatingMinecraft && (
        <CreateServerDialog
          csrfToken={csrfToken}
          servers={servers}
          onClose={() => setCreatingMinecraft(false)}
          onComplete={async () => {
            await data.refresh();
            await loadRemoved();
          }}
          onSessionExpired={onSessionExpired}
          canManageNetwork={canManageNetwork}
          logicalCores={logicalCores}
          availableMemoryBytes={availableMemoryBytes}
        />
      )}
      {creatingVRising && (
        <CreateVRisingDialog
          csrfToken={csrfToken}
          servers={servers}
          canManageNetwork={canManageNetwork}
          logicalCores={logicalCores}
          onClose={() => setCreatingVRising(false)}
          onComplete={async () => {
            await data.refresh();
            await loadRemoved();
          }}
          onSessionExpired={onSessionExpired}
        />
      )}
      {creatingValheim && (
        <CreateValheimDialog
          csrfToken={csrfToken}
          servers={servers}
          canManageNetwork={canManageNetwork}
          logicalCores={logicalCores}
          onClose={() => setCreatingValheim(false)}
          onComplete={async () => {
            await data.refresh();
            await loadRemoved();
          }}
          onSessionExpired={onSessionExpired}
        />
      )}
      {creatingTerraria && (
        <CreateTerrariaDialog
          csrfToken={csrfToken}
          servers={servers}
          canManageNetwork={canManageNetwork}
          logicalCores={logicalCores}
          onClose={() => setCreatingTerraria(false)}
          onComplete={async () => {
            await data.refresh();
            await loadRemoved();
          }}
          onSessionExpired={onSessionExpired}
        />
      )}
      {creatingPalworld && (
        <CreatePalworldDialog
          csrfToken={csrfToken}
          servers={servers}
          canManageNetwork={canManageNetwork}
          logicalCores={logicalCores}
          onClose={() => setCreatingPalworld(false)}
          onComplete={async () => {
            await data.refresh();
            await loadRemoved();
          }}
          onSessionExpired={onSessionExpired}
        />
      )}
      {creatingManaged !== null && (
        <CreateManagedGameDialog
          info={managedGameInfo(creatingManaged)}
          csrfToken={csrfToken}
          servers={servers}
          canManageNetwork={canManageNetwork}
          logicalCores={logicalCores}
          onClose={() => setCreatingManaged(null)}
          onComplete={async () => {
            await data.refresh();
            await loadRemoved();
          }}
          onSessionExpired={onSessionExpired}
        />
      )}
      {migrateDialog}
      {portPoolOpen && (
        <PortPoolDialog
          csrfToken={csrfToken}
          canManageNetwork={canManageNetwork}
          onClose={() => setPortPoolOpen(false)}
          onSessionExpired={onSessionExpired}
        />
      )}
      {purgeTarget !== null && (
        <PurgeRemovedServerDialog
          server={purgeTarget}
          csrfToken={csrfToken}
          onClose={() => setPurgeTarget(null)}
          onPurged={async () => {
            await Promise.all([loadRemoved(), data.refresh()]);
          }}
          onSessionExpired={onSessionExpired}
        />
      )}
      {forgetTarget !== null && (
        <ForgetImportedServerDialog
          server={forgetTarget}
          onClose={() => setForgetTarget(null)}
          onForget={() => forgetHiddenImported(forgetTarget.id)}
        />
      )}
    </div>
  );
}

function managedForwardPorts(info: ReturnType<typeof managedGameInfo>, port: number): string {
  switch (info.id) {
    case "satisfactory":
      return `TCP+UDP ${port} and TCP ${port + 1}`;
    case "project_zomboid":
      return `UDP ${port}–${port + 1}`;
    case "seven_days_to_die":
      return `TCP+UDP ${port} and UDP ${port + 1}–${port + 2}`;
    case "rust":
      return `UDP ${port}–${port + 1} and TCP ${port + 2}`;
    case "sons_of_the_forest":
      return `UDP ${port}–${port + 2}`;
    default:
      return `${info.joinProtocol === "udp" ? "UDP" : "TCP"} ${port}`;
  }
}

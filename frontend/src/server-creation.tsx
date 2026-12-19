import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { minecraftVersionIsOlder, versionChoice, previewWarning } from "./minecraft-versions";
import {
  createMinecraftServer,
  createVRisingServer,
  createValheimServer,
  createTerrariaServer,
  createPalworldServer,
  createManagedGameServer,
  isManagedGameKind,
  getDirectory,
  getMinecraftVersions,
  runServerAction,
  type BrokerJob,
  type DirectoryListing,
  type GamePortPolicy,
  type GamePortRange,
  type ManagedGameCreateInput,
  type ManagedGameKind,
  type ManagedServer,
  type MinecraftCreateInput,
  type MinecraftSoftware,
  type MinecraftVersionCatalog,
} from "./control-api";
import { InlineError, ProgressBar } from "./dashboard-ui";
import { droppedTransferFiles, MAX_CUSTOM_JAR_UPLOAD_BYTES, uploadHostFile } from "./file-upload";
import { formatBytes, formatDuration } from "./format";
import { ServerReadySummary } from "./server-ready";
import { ValheimFieldsRoute as ValheimSettingsFields } from "./valheim-route";
import { defaultValheimSettings } from "./valheim-api";
import { CreateJobProgress, migrateCreateJobCopy, steamCreateJobCopy } from "./create-job-progress";
import { MANAGED_GAMES, managedGameInfo, managedGameLabel } from "./managed-games";
import { Icon } from "./icons";
import { InfoTip } from "./info-tip";
import { START_WITH_HOST_CREATE_DETAIL, START_WITH_HOST_TITLE } from "./start-with-host";
import { useJobPolling, type JobPollingController } from "./job-polling";
import { MemoryInput } from "./memory-input";
import {
  createMinecraftModpack,
  parseMinecraftModpackCreateResult,
  type MinecraftModpackCreateInput,
  type MinecraftModpackCreateResult,
  type ModpackSelection,
} from "./modpack-api";
import { ClientReview, useClientReview, ZipRelease } from "./client-review";
import { hasClientPins, localImportAllowed, type ClientPack } from "./client-pack";
import { BenchmarkExpiry } from "./minecraft-benchmark";
import { ModpackReport } from "./modpack-report";
import { ModpackRoute, preloadModpackPicker } from "./modpack-route";
import {
  getManagedGamePortPolicy,
  getMinecraftPortPolicy,
  getPalworldPortPolicy,
  getTerrariaPortPolicy,
  getValheimPortPolicy,
  getVRisingPortPolicy,
  saveManagedGamePortPolicy,
  saveMinecraftPortPolicy,
  savePalworldPortPolicy,
  saveTerrariaPortPolicy,
  saveValheimPortPolicy,
  saveVRisingPortPolicy,
} from "./port-policy-api";
import { Dialog } from "./modal";
import {
  migrateServer,
  migrateServerPreflight,
  type MigrateGame,
  type ServerMigratePreflight,
  type ServerMigrateSource,
} from "./server-migrate-api";
import { cpuLimitOptions, formatCpuLimit, cpuMillisFields } from "./container-resources";
import { getServerManagerReadiness, type InstallableMinecraftSoftware, type ServerManagerReadiness } from "./server-manager-api";
import {
  levelSeedError,
  publicAccessCopy,
  type NativeGameKind,
  migrateResultLines,
  isNativeMinecraft,
  formatMemoryGiB,
  recommendedModpackMemoryMb,
  memoryBoundsForKind,
  ServerFault,
  parseAmpPortClaim,
  minecraftCreateSoftwareOptions,
  modpackLoaderName,
  modpackCatalogName,
  isSessionError,
  describeError,
} from "./server-form-fields";

function nextMinecraftPort(servers: ManagedServer[]): number {
  const used = new Set(
    servers.flatMap((server) =>
      server.gamePort === null ? [] : [server.gamePort],
    ),
  );
  for (let port = 25_565; port <= 25_599; port += 1)
    if (!used.has(port)) return port;
  return 25_600;
}

function MinecraftSoftwarePicker({
  selected,
  readiness,
  readinessError,
  catalogOpen,
  onSelect,
  onCatalogToggle,
}: {
  selected: MinecraftSoftware;
  readiness: ServerManagerReadiness | null;
  readinessError: string | null;
  catalogOpen: boolean;
  onSelect: (software: InstallableMinecraftSoftware) => void;
  onCatalogToggle: () => void;
}) {
  const supported = new Set(
    readiness?.availability === "ready"
      ? readiness.supportedMinecraftSoftware
      : [],
  );
  const catalog =
    readiness?.availability === "ready"
      ? readiness.minecraftSoftwareCatalog
      : [];
  return (
    <>
      <fieldset class="software-picker field--wide">
        <legend>Server software</legend>
        {minecraftCreateSoftwareOptions.map((option) => {
          const available = supported.has(option.id);
          return (
            <label
              class={`${selected === option.id ? "is-selected" : ""}${available ? "" : " is-disabled"}`}
              key={option.id}
            >
              <input
                type="radio"
                name="software"
                value={option.id}
                checked={selected === option.id}
                disabled={!available}
                onChange={() => onSelect(option.id)}
              />
              <span>
                <strong>{option.name}</strong>
                <small>
                  {available
                    ? option.detail
                    : readiness === null
                      ? "Checking host support…"
                      : "Unavailable on this host"}
                </small>
              </span>
              <i />
            </label>
          );
        })}
      </fieldset>
      <div
        class={`software-readiness-note field--wide ${readinessError === null ? "" : "is-error"}`}
        role={readinessError === null ? "status" : "alert"}
      >
        <span>
          {readinessError ??
            (readiness === null
              ? "Checking the native manager before creation…"
              : `${supported.size} one-click software choices are ready on this host.`)}
        </span>
        <button
          type="button"
          disabled={catalog.length === 0}
          onClick={onCatalogToggle}
        >
          {catalogOpen ? "Close software guide" : "Explore server software"}
        </button>
      </div>
      {catalogOpen && catalog.length > 0 && (
        <section class="software-catalog-view field--wide">
          <header>
            <div>
              <strong>Server software guide</strong>
              <span>
                Helix only enables choices with a tested install and update
                path.
              </span>
            </div>
            <small>{catalog.length} explained</small>
          </header>
          <div>
            {catalog.map((entry) => {
              const option = minecraftCreateSoftwareOptions.find(
                (item) => item.id === entry.id,
              );
              const selectable =
                entry.installable &&
                ((option !== undefined && supported.has(option.id)) ||
                  (entry.id === "custom" && supported.has("custom")));
              return (
                <article class={selectable ? "is-ready" : ""} key={entry.id}>
                  <div>
                    <strong>
                      {entry.name}
                      {entry.recommended && <small>Recommended</small>}
                    </strong>
                    <span>{entry.kind.replaceAll("_", " ")}</span>
                  </div>
                  <p>{entry.appeal}</p>
                  <small>{entry.note}</small>
                  <footer>
                    <span>{entry.status.replaceAll("_", " ")}</span>
                    <button
                      type="button"
                      disabled={!selectable}
                      onClick={() => {
                        if (entry.id === "custom") onSelect("custom");
                        else if (option !== undefined) onSelect(option.id);
                      }}
                    >
                      {selectable
                        ? selected === entry.id
                          ? "Selected"
                          : "Choose"
                        : "Not available"}
                    </button>
                  </footer>
                </article>
              );
            })}
          </div>
        </section>
      )}
    </>
  );
}

type MinecraftCreateMode = "software" | "modpack" | "custom";

function MinecraftVersionField({
  version,
  catalog,
  loading,
  error,
  allowLatest,
  onChange,
  onRetry,
}: {
  version: string;
  catalog: MinecraftVersionCatalog | null;
  loading: boolean;
  error: string | null;
  allowLatest: boolean;
  onChange: (value: string) => void;
  onRetry: () => void;
}) {
  const options = catalog?.versions ?? [];
  const known = new Set(options);
  const current = version.trim();
  const isLatest = current.toLowerCase() === "latest";
  const catalogFailed = error !== null && options.length === 0 && !loading;
  const warning = previewWarning(catalog, current);
  const selectValue =
    allowLatest && (isLatest || current.length === 0)
      ? "latest"
      : known.has(current)
        ? current
        : loading
          ? ""
          : allowLatest
            ? "latest"
            : (options[0] ?? "");
  const latestLabel =
    catalog?.latestVersion !== null && catalog?.latestVersion !== undefined
      ? ` (${catalog.latestVersion})`
      : "";
  return (
    <label class="field">
      <span>Minecraft version</span>
      <select
        required
        value={selectValue}
        disabled={loading && options.length === 0}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        {loading && options.length === 0 && (
          <option value="" disabled>
            Loading published versions…
          </option>
        )}
        {allowLatest && (
          <option value="latest">{catalog?.software === "calcite" ? "Pinned nightly" : "Latest stable"}{latestLabel}</option>
        )}
        {options.map((item) => (
          <option value={item} key={item}>
            {versionChoice(catalog, item)}
          </option>
        ))}
      </select>
      <small>
        {loading
          ? "Loading published versions…"
          : catalogFailed
            ? error
            : catalog?.software === "calcite"
              ? "This experimental nightly is pinned for new worlds."
              : warning ?? (allowLatest
                ? "Pick a published release, or keep Latest so Helix uses the current stable build."
                : "Custom JARs need the exact Minecraft version they were built for.")}
      </small>
      {catalogFailed && (
        <button class="button button--quiet" type="button" onClick={onRetry}>
          Try loading versions again
        </button>
      )}
    </label>
  );
}

function CustomJarBrowser({
  csrfToken,
  selectedPath,
  onSelect,
  onClose,
  onSessionExpired,
}: {
  csrfToken: string;
  selectedPath: string;
  onSelect: (path: string) => void;
  onClose: () => void;
  onSessionExpired: () => void;
}) {
  const [path, setPath] = useState("/");
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [cursors, setCursors] = useState<Array<string | null>>([null]);
  const activeLoad = useRef<AbortController | null>(null);

  const load = useCallback(
    async (
      nextPath: string,
      cursor: string | null = null,
      nextPage = 0,
    ): Promise<void> => {
      activeLoad.current?.abort();
      const controller = new AbortController();
      activeLoad.current = controller;
      setLoading(true);
      setError(null);
      try {
        const result = await getDirectory(
          nextPath,
          csrfToken,
          cursor,
          100,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setListing(result);
        setPath(result.path);
        setPage(nextPage);
      } catch (requestError) {
        if (controller.signal.aborted) return;
        if (isSessionError(requestError)) onSessionExpired();
        else setError(describeError(requestError));
      } finally {
        if (activeLoad.current === controller) {
          activeLoad.current = null;
          setLoading(false);
        }
      }
    },
    [csrfToken, onSessionExpired],
  );

  const navigate = useCallback(
    (nextPath: string): void => {
      setCursors([null]);
      void load(nextPath);
    },
    [load],
  );

  useEffect(() => {
    void load("/");
    return () => activeLoad.current?.abort();
  }, [load]);

  const entries =
    listing?.entries.filter(
      (entry) =>
        entry.kind === "directory" ||
        (entry.kind === "file" && /\.jar$/iu.test(entry.name)),
    ) ?? [];
  const crumbs =
    path === "/" ? ["/"] : ["/", ...path.split("/").filter(Boolean)];
  const showPrevious = page > 0;
  const showNext = listing?.hasMore === true && listing.nextCursor !== null;

  const nextPage = (): void => {
    if (!showNext || listing?.nextCursor === null || listing === null) return;
    const nextCursor = listing.nextCursor;
    const nextPageIndex = page + 1;
    setCursors((current) => [
      ...current.slice(0, nextPageIndex),
      nextCursor,
    ]);
    void load(path, nextCursor, nextPageIndex);
  };

  const previousPage = (): void => {
    if (!showPrevious) return;
    const previousPageIndex = page - 1;
    void load(path, cursors[previousPageIndex] ?? null, previousPageIndex);
  };

  return (
    <section
      class="custom-jar-browser"
      aria-busy={loading}
      aria-label="Choose a server JAR from Storage"
    >
      <header>
        <div>
          <strong>Choose from Storage</strong>
          <span>Folders and runnable JAR files only</span>
        </div>
        <button
          class="icon-button"
          type="button"
          onClick={onClose}
          aria-label="Close Storage browser"
        >
          <Icon name="close" size={16} />
        </button>
      </header>
      <div class="custom-jar-browser__crumbs" aria-label="Current folder">
        {crumbs.map((crumb, index) => {
          const target =
            index === 0
              ? "/"
              : `/${crumbs.slice(1, index + 1).join("/")}`;
          return (
            <span key={`${crumb}-${index}`}>
              <button type="button" onClick={() => navigate(target)}>
                {crumb}
              </button>
              {index < crumbs.length - 1 && (
                <Icon name="chevron" size={11} />
              )}
            </span>
          );
        })}
      </div>
      <InlineError message={error} />
      <div class="custom-jar-browser__list">
        {listing?.parent !== null && listing !== null && (
          <button
            type="button"
            onClick={() =>
              listing.parent !== null && navigate(listing.parent)
            }
          >
            <Icon name="folder" size={17} />
            <span>
              <strong>..</strong>
              <small>Parent folder</small>
            </span>
            <Icon name="chevron" size={13} />
          </button>
        )}
        {entries.map((entry) =>
          entry.kind === "directory" ? (
            <button
              type="button"
              key={entry.path}
              onClick={() => navigate(entry.path)}
            >
              <Icon name="folder" size={17} />
              <span>
                <strong>{entry.name}</strong>
                <small>Folder</small>
              </span>
              <Icon name="chevron" size={13} />
            </button>
          ) : (
            <button
              class={selectedPath === entry.path ? "is-selected" : ""}
              type="button"
              key={entry.path}
              onClick={() => onSelect(entry.path)}
            >
              <Icon name="file" size={17} />
              <span>
                <strong>{entry.name}</strong>
                <small>{formatBytes(entry.sizeBytes)} · Server JAR</small>
              </span>
              <Icon
                name={selectedPath === entry.path ? "check" : "plus"}
                size={13}
              />
            </button>
          ),
        )}
        {loading && (
          <div class="custom-jar-browser__state">
            <Icon name="refresh" class="is-spinning" size={16} />
            Reading {path}…
          </div>
        )}
        {!loading && entries.length === 0 && (
          <div class="custom-jar-browser__state">
            No folders or JAR files on this page.
          </div>
        )}
      </div>
      <footer>
        <span>
          Page {page + 1} · {listing?.totalEntries.toLocaleString() ?? 0} total
          items
        </span>
        <div>
          <button
            class="button button--quiet"
            type="button"
            disabled={loading || !showPrevious}
            onClick={previousPage}
          >
            Previous
          </button>
          <button
            class="button button--quiet"
            type="button"
            disabled={loading || !showNext}
            onClick={nextPage}
          >
            Next
          </button>
        </div>
      </footer>
      <small>
        Helix still verifies the selected path against its configured Storage
        roots before copying anything.
      </small>
    </section>
  );
}

function CpuCapField({
  value,
  onChange,
  logicalCores,
  disabled,
}: {
  value: number;
  onChange: (cpuMillis: number) => void;
  logicalCores: number;
  disabled?: boolean;
}) {
  return (
    <label class="field">
      <span>
        CPU cap{" "}
        <InfoTip text="Optional Docker CPU ceiling for this container. No extra cap lets it share the host with everything else." />
      </span>
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
      >
        {cpuLimitOptions(logicalCores).map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

type Access = MinecraftCreateInput["network_exposure"];

function AccessField({ value, onChange, kind, canManageNetwork, disabled = false }: {
  value: Access;
  onChange: (next: Access) => void;
  kind: NativeGameKind | "pumpkin";
  canManageNetwork: boolean;
  disabled?: boolean;
}) {
  return <label class="field field--wide">
    <span>Player access</span>
    <select disabled={disabled} value={value} onChange={e => onChange(e.currentTarget.value as Access)}>
      <option value="private">Private / LAN</option>
      <option value="loopback">Host only · loopback</option>
      <option value="public" disabled={!canManageNetwork}>Prepare host firewall</option>
    </select>
    <small>{value === "loopback"
      ? "Bind ports to 127.0.0.1 on the server host. LAN, router forwarding and public listings stay off."
      : value === "public" ? publicAccessCopy(kind, canManageNetwork).detail
      : "Publish game ports without changing the host firewall. Existing network rules still apply."}</small>
  </label>;
}

function parsePortRanges(input: string): GamePortRange[] {
  const tokens = input.split(/[\s,]+/u).map((value) => value.trim()).filter(Boolean);
  if (tokens.length === 0) throw new Error("Add at least one port range or individual port.");
  return tokens.map((token) => {
    const match = /^(\d{1,5})(?:-(\d{1,5}))?$/u.exec(token);
    if (match === null) throw new Error(`“${token}” is not a port or range.`);
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    if (start < 1024 || end > 65535 || end < start) {
      throw new Error(`“${token}” must be an ordered range inside 1024–65535.`);
    }
    return { start, end };
  });
}

function parseIndividualPorts(input: string): number[] {
  if (input.trim().length === 0) return [];
  return input.split(/[\s,]+/u).map((token) => {
    const port = Number(token);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new Error(`“${token}” is not a port inside 1024–65535.`);
    }
    return port;
  });
}

type PortPoolGame = "minecraft" | "vrising" | "valheim" | "terraria" | "palworld" | ManagedGameKind;

const PORT_POOL_GAMES: ReadonlyArray<{ id: PortPoolGame; label: string }> = [
  { id: "minecraft", label: "Minecraft" },
  { id: "vrising", label: "V Rising" },
  { id: "valheim", label: "Valheim" },
  { id: "terraria", label: "Terraria" },
  { id: "palworld", label: "Palworld" },
  ...MANAGED_GAMES.map((info) => ({ id: info.id as PortPoolGame, label: info.label })),
];

function portPoolGameLabel(game: PortPoolGame): string {
  return isManagedGameKind(game) ? managedGameInfo(game).label
    : game === "vrising" ? "V Rising"
      : game === "minecraft" ? "Minecraft"
        : game === "valheim" ? "Valheim"
          : game === "palworld" ? "Palworld"
            : "Terraria";
}

export function PortPoolDialog({
  csrfToken,
  canManageNetwork,
  onClose,
  onSessionExpired,
}: {
  csrfToken: string;
  canManageNetwork: boolean;
  onClose: () => void;
  onSessionExpired: () => void;
}) {
  const [policy, setPolicy] = useState<GamePortPolicy | null>(null);
  const [game, setGame] = useState<PortPoolGame>("minecraft");
  const [ranges, setRanges] = useState("");
  const [ports, setPorts] = useState("");
  const [autoForward, setAutoForward] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setPolicy(null);
    setError(null);
    const load = isManagedGameKind(game)
      ? (token: string, signal?: AbortSignal) => getManagedGamePortPolicy(game, token, signal)
      : game === "minecraft"
        ? getMinecraftPortPolicy
        : game === "vrising"
          ? getVRisingPortPolicy
          : game === "valheim"
            ? getValheimPortPolicy
            : game === "palworld"
              ? getPalworldPortPolicy
              : getTerrariaPortPolicy;
    void load(csrfToken, controller.signal)
      .then((value) => {
        setPolicy(value);
        setRanges(value.ranges.map((range) => `${range.start}-${range.end}`).join(", "));
        setPorts(value.ports.join(", "));
        setAutoForward(value.autoForwardOnCreate && canManageNetwork);
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        if (isSessionError(requestError)) onSessionExpired();
        else setError(describeError(requestError));
      });
    return () => controller.abort();
  }, [canManageNetwork, csrfToken, game, onSessionExpired]);

  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const parsedRanges = ranges.trim().length === 0 ? [] : parsePortRanges(ranges);
      const parsedPorts = parseIndividualPorts(ports);
      if (parsedRanges.length === 0 && parsedPorts.length === 0) {
        throw new Error("Add at least one port or port range.");
      }
      const savePolicy = isManagedGameKind(game)
        ? (input: Pick<GamePortPolicy, "ranges" | "ports" | "autoForwardOnCreate">, token: string) =>
            saveManagedGamePortPolicy(game, input, token)
        : game === "minecraft"
          ? saveMinecraftPortPolicy
          : game === "vrising"
            ? saveVRisingPortPolicy
            : game === "valheim"
              ? saveValheimPortPolicy
              : game === "palworld"
                ? savePalworldPortPolicy
                : saveTerrariaPortPolicy;
      const saved = await savePolicy(
        {
          ranges: parsedRanges,
          ports: parsedPorts,
          autoForwardOnCreate: autoForward,
        },
        csrfToken,
      );
      setPolicy(saved);
      setRanges(saved.ranges.map((range) => `${range.start}-${range.end}`).join(", "));
      setPorts(saved.ports.join(", "));
      onClose();
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title="Port pools" onClose={onClose} wide>
      <div class="port-pool-game-tabs" role="tablist" aria-label="Game port pool">
        {PORT_POOL_GAMES.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={game === entry.id}
            class={game === entry.id ? "is-active" : ""}
            disabled={busy}
            onClick={() => setGame(entry.id)}
          >
            {entry.label}
          </button>
        ))}
      </div>
      <div class="port-pool-summary">
        <div><strong>{policy?.capacity ?? "—"}</strong><span>configured</span></div>
        <div><strong>{policy?.availableCount ?? "—"}</strong><span>unassigned</span></div>
        <div><strong>{policy?.nextAvailablePort ?? "—"}</strong><span>next port</span></div>
      </div>
      <p class="dialog-intro">
        Automatic server creation takes individual ports first, then walks each range in order. It also skips ports already assigned to Helix, ports AMP already has claimed, and ports currently bound on the host.
      </p>
      {policy !== null && policy.ampClaimedPorts.length > 0 && (
        <p class="dialog-intro">
          AMP still has {policy.ampClaimedPorts.slice(0, 8).join(", ")}
          {policy.ampClaimedPorts.length > 8 ? ", …" : ""} in this pool. Automatic create skips those. Helix will not steal them; change the port in AMP or pick a different Helix number.
        </p>
      )}
      <div class="form-grid">
        <label class="field field--wide">
          <span>Port ranges</span>
          <input
            value={ranges}
            disabled={busy || policy === null}
            onInput={(event) => setRanges(event.currentTarget.value)}
            placeholder={
              isManagedGameKind(game)
                ? managedGameInfo(game).poolRangeHint
                : game === "vrising"
                  ? "9876-9910"
                  : game === "valheim"
                    ? "2456-2490"
                    : game === "palworld"
                      ? "8211-8245"
                      : game === "terraria"
                        ? "7777-7796"
                        : "25565-25599, 25610-25619"
            }
          />
          <small>Separate ranges with commas or spaces. A single port is accepted here too.</small>
        </label>
        <label class="field field--wide">
          <span>Priority ports</span>
          <input
            value={ports}
            disabled={busy || policy === null}
            onInput={(event) => setPorts(event.currentTarget.value)}
            placeholder={
              isManagedGameKind(game)
                ? managedGameInfo(game).poolPortsHint
                : game === "vrising"
                  ? "9876, 9878"
                  : game === "valheim"
                    ? "2456, 2459"
                    : game === "palworld"
                      ? "8211, 8214"
                      : game === "terraria"
                        ? "7777, 7778"
                        : "25565, 25570, 25580"
            }
          />
          <small>Optional. These are tried before the ranges; duplicates are removed safely.</small>
        </label>
      </div>
      <label class={`check-row ${canManageNetwork ? "" : "is-disabled"}`}>
        <input
          class="toggle-input"
          type="checkbox"
          checked={autoForward}
          disabled={busy || policy === null || !canManageNetwork}
          onChange={(event) => setAutoForward(event.currentTarget.checked)}
        />
        <span>
          <strong>
            {`Prepare host ports for new ${portPoolGameLabel(game)} servers`}
          </strong>
          <small>
            {canManageNetwork
              ? game === "vrising"
                ? "Create still shows this choice. Listing on the in-game server list is separate. Helix prepares host rules only; it does not enable UFW or change your router."
                : "The creation review still shows this choice. Helix prepares host rules only; it does not enable UFW or change your router."
              : "Requires network.firewall.write permission."}
          </small>
        </span>
      </label>
      <InlineError message={error} />
      <div class="dialog-actions">
        <button class="button button--quiet" type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button class="button button--primary" type="button" disabled={busy || policy === null} onClick={() => void save()}>
          {busy ? "Saving…" : "Save port pool"}
        </button>
      </div>
    </Dialog>
  );
}

export function CreateServerDialog({
  csrfToken,
  servers,
  onClose,
  onComplete,
  onSessionExpired,
  canManageNetwork,
  logicalCores,
  availableMemoryBytes,
}: {
  csrfToken: string;
  servers: ManagedServer[];
  onClose: () => void;
  onComplete: () => Promise<void>;
  onSessionExpired: () => void;
  canManageNetwork: boolean;
  logicalCores: number;
  availableMemoryBytes: number | null;
}) {
  const [step, setStep] = useState<1 | 2>(1);
  const [mode, setMode] = useState<MinecraftCreateMode>("software");
  const [name, setName] = useState("");
  const [software, setSoftware] = useState<MinecraftSoftware>("paper");
  const [pumpkinBedrockPort, setPumpkinBedrockPort] = useState("");
  const [version, setVersion] = useState("latest");
  const [importing, setImporting] = useState(false);
  const [clientPack, setClientPack] = useState<ClientPack | null>(null);
  const [modpack, setModpack] = useState<ModpackSelection | null>(null);
  const [seed, setSeed] = useState("");
  const [offline, setOffline] = useState(false);
  const [temporary, setTemporary] = useState(false);
  const [minutes, setMinutes] = useState(30);
  const java = mode !== "software" || !isNativeMinecraft(software);
  const seedError = java ? levelSeedError(seed) : null;
  const [customJarPath, setCustomJarPath] = useState("");
  const [customBrowserOpen, setCustomBrowserOpen] = useState(false);
  const [customJavaVersion, setCustomJavaVersion] = useState<17 | 21 | 25>(21);
  const [memory, setMemory] = useState(4096);
  const [memoryManuallyChanged, setMemoryManuallyChanged] = useState(false);
  const [cpuMillis, setCpuMillis] = useState(0);
  const [players, setPlayers] = useState(20);
  const [port, setPort] = useState(() => nextMinecraftPort(servers));
  const [portMode, setPortMode] = useState<"automatic" | "manual">("automatic");
  const [portPolicy, setPortPolicy] = useState<GamePortPolicy | null>(null);
  const [access, setAccess] = useState<Access | null>(null);
  const loopback = access === "loopback";
  const [startOnBoot, setStartOnBoot] = useState(true);
  const [eula, setEula] = useState(false);
  const [job, setJob] = useState<BrokerJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [readiness, setReadiness] = useState<ServerManagerReadiness | null>(
    null,
  );
  const [readinessError, setReadinessError] = useState<string | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [versions, setVersions] = useState<MinecraftVersionCatalog | null>(null);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [versionsRetry, setVersionsRetry] = useState(0);
  const [jarDropActive, setJarDropActive] = useState(false);
  const [jarUploading, setJarUploading] = useState(false);
  const [jarUploadPercent, setJarUploadPercent] = useState(0);
  const jarInput = useRef<HTMLInputElement | null>(null);
  const selectModpack = (selection: ModpackSelection | null): void => {
    setModpack(selection);
    if (selection !== null && !memoryManuallyChanged) {
      setMemory(
        recommendedModpackMemoryMb(
          selection.loaders,
          availableMemoryBytes,
        ),
      );
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    void getServerManagerReadiness(csrfToken, controller.signal)
      .then((result) => {
        setReadiness(result);
        setReadinessError(
          result.availability === "ready"
            ? null
            : "The native manager is unavailable on this host, so creation is safely disabled.",
        );
      })
      .catch((requestError: unknown) => {
        if (isSessionError(requestError)) onSessionExpired();
        else setReadinessError(describeError(requestError));
      });
    return () => controller.abort();
  }, [csrfToken, onSessionExpired]);

  useEffect(() => {
    if (mode === "modpack") {
      setVersionsLoading(false);
      return;
    }
    const softwareId = mode === "custom" ? "custom" : software;
    const controller = new AbortController();
    setVersions(null);
    setVersionsLoading(true);
    setVersionsError(null);
    void getMinecraftVersions(softwareId, csrfToken, controller.signal)
      .then((catalog) => {
        if (controller.signal.aborted) return;
        setVersions(catalog);
        setVersion((current) => {
          if (mode === "custom") {
            if (
              current.trim().toLowerCase() === "latest" ||
              current.trim().length === 0
            ) {
              return catalog.latestVersion ?? catalog.versions[0] ?? "";
            }
            return current;
          }
          if (current.trim().toLowerCase() === "latest") return "latest";
          if (catalog.versions.includes(current.trim()) && !previewWarning(catalog, current.trim())) return current;
          return "latest";
        });
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        if (isSessionError(requestError)) onSessionExpired();
        else setVersionsError(describeError(requestError));
      })
      .finally(() => {
        if (!controller.signal.aborted) setVersionsLoading(false);
      });
    return () => controller.abort();
  }, [csrfToken, mode, onSessionExpired, software, versionsRetry]);

  useEffect(() => {
    const controller = new AbortController();
    void getMinecraftPortPolicy(csrfToken, controller.signal)
      .then((policy) => {
        setPortPolicy(policy);
        if (policy.nextAvailablePort !== null) setPort(policy.nextAvailablePort);
        setAccess(current => current ?? (canManageNetwork && policy.autoForwardOnCreate ? "public" : "private"));
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        if (isSessionError(requestError)) onSessionExpired();
        else setError(describeError(requestError));
      });
    return () => controller.abort();
  }, [canManageNetwork, csrfToken, onSessionExpired]);

  const polling = useJobPolling({
    job,
    csrfToken,
    onJob: setJob,
    onComplete,
    onSessionExpired,
  });

  const loaderReady =
    readiness?.availability === "ready" &&
    ["fabric", "forge", "neoforge", "quilt"].some((id) =>
      readiness.supportedMinecraftSoftware.includes(id as InstallableMinecraftSoftware),
    );
  const softwareReady =
    readiness?.availability === "ready" &&
    readiness.supportedMinecraftSoftware.some((id) => id === software);
  const customReady =
    readiness?.availability === "ready" &&
    readiness.supportedMinecraftSoftware.includes("custom");
  const customInputReady =
    customReady &&
    customJarPath.trim().startsWith("/") &&
    /\.jar$/iu.test(customJarPath.trim()) &&
    version.trim().length > 0 &&
    version.trim().toLowerCase() !== "latest";
  const local = mode === "modpack" && importing;
  const readyPack = clientPack && localImportAllowed(clientPack) && hasClientPins(clientPack) && readiness?.supportedMinecraftSoftware.some(id => id === clientPack.loader) ? clientPack : null;
  const review = useClientReview(local ? readyPack : null, csrfToken, onSessionExpired);
  const benchmark = java && loopback && offline && temporary;
  const validLifetime = Number.isInteger(minutes) && minutes >= 5 && minutes <= 180;
  const worldOptions = {
    ...(benchmark ? { benchmark_minutes: minutes } : {}),
    ...(java && seed ? { level_seed: seed } : {}),
    ...(java && loopback && offline ? { online_mode: false } : {}),
  };
  const canReview =
    (!benchmark || validLifetime) &&
    seedError === null &&
    name.trim().length >= 2 &&
    (mode === "modpack"
      ? loaderReady && (local ? readyPack !== null : modpack !== null)
      : mode === "custom"
        ? customInputReady
        : softwareReady && version.trim().length > 0) &&
    (portMode === "automatic"
      ? portPolicy?.nextAvailablePort !== null && portPolicy?.nextAvailablePort !== undefined
      : Number.isInteger(port) && port >= 1024 && port <= 65535);

  const selectMode = (next: MinecraftCreateMode): void => {
    setMode(next);
    setError(null);
    if (next === "modpack") preloadModpackPicker();
    if (next === "custom") {
      setVersion((current) =>
        current.trim().toLowerCase() === "latest" ? "" : current,
      );
    } else if (next === "software") {
      setVersion((current) =>
        current.trim().length === 0 ? "latest" : current,
      );
    }
  };

  const uploadCustomJar = async (file: File): Promise<void> => {
    setJarUploading(true);
    setJarUploadPercent(0);
    setError(null);
    try {
      const uploaded = await uploadHostFile({
        file,
        purpose: "custom_jar",
        csrfToken,
        onProgress: setJarUploadPercent,
      });
      setCustomJarPath(uploaded.path);
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      setJarUploading(false);
      setJarUploadPercent(0);
      setJarDropActive(false);
      if (jarInput.current !== null) jarInput.current.value = "";
    }
  };

  const submit = async (): Promise<void> => {
    if (!canReview || !eula) return;
    setSubmitting(true);
    setError(null);
    try {
      if (mode === "modpack") {
        let source: Pick<MinecraftModpackCreateInput, "project_id" | "version_id" | "client_import" | "provider">;
        if (local && readyPack) {
          if (!review.approved || !review.selection || !hasClientPins(readyPack)) throw new Error("Review the files before creating the server.");
          source = {
            project_id: "", version_id: "",
            client_import: {
              source_path: review.selection.source, review_id: review.selection.report.id,
              minecraft_version: readyPack.minecraft, loader: readyPack.loader, loader_version: readyPack.version,
            },
          };
        } else if (!local && modpack) {
          source = { project_id: modpack.projectId, version_id: modpack.versionId, provider: modpack.provider };
        } else throw new Error("Choose an installable modpack first.");
        const result = await createMinecraftModpack(
          {
            name: name.trim(),
            memory_mb: memory,
            max_players: players,
            ...(portMode === "manual" ? { game_port: port } : {}),
            network_exposure: access ?? "private",
            start_on_boot: !benchmark && startOnBoot,
            eula_accepted: eula,
            ...source,
            ...worldOptions,
            ...cpuMillisFields(cpuMillis),
          },
          csrfToken,
        );
        setJob({
          id: result.jobId,
          kind: "minecraft_modpack_create",
          status: "queued",
          stage: "Queued",
          progressPercent: 0,
          createdAtUnixMs: Date.now(),
          updatedAtUnixMs: Date.now(),
          result: null,
          error: null,
        });
      } else {
        if (mode === "software" && !softwareReady)
          throw new Error(
            "This server software is not installable on this host.",
          );
        if (mode === "custom" && !customInputReady)
          throw new Error(
            "Choose an existing .jar inside a Helix Storage root, an explicit Minecraft version, and a supported Java runtime.",
          );
        const input: MinecraftCreateInput = {
          ...(mode === "software" && software === "pumpkin" && pumpkinBedrockPort.trim() ? { pumpkin_bedrock_port: Number(pumpkinBedrockPort) } : {}),
          name: name.trim(),
          software: mode === "custom" ? "custom" : software,
          version: version.trim(),
          ...worldOptions,
          memory_mb: memory,
          max_players: players,
          ...(portMode === "manual" ? { game_port: port } : {}),
          network_exposure: access ?? "private",
          start_on_boot: !benchmark && startOnBoot,
          eula_accepted: eula,
          ...(mode === "custom" ? {
            custom_jar: {
              source_path: customJarPath.trim(),
              java_version: customJavaVersion,
            },
          } : {}),
          ...cpuMillisFields(cpuMillis),
        };
        const result = await createMinecraftServer(input, csrfToken);
        setJob({
          id: result.jobId,
          kind: "minecraft_create",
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
      setSubmitting(false);
    }
  };

  if (job !== null) {
    const active = job.status === "running" || job.status === "queued";
    const canClose = !active || polling.paused;
    let modpackResult: MinecraftModpackCreateResult | null = null;
    if (job.status === "complete" && mode === "modpack") {
      try {
        modpackResult = parseMinecraftModpackCreateResult(job.result);
      } catch {
        modpackResult = null;
      }
    }
    const resultRecord =
      typeof job.result === "object" && job.result !== null
        ? (job.result as Record<string, unknown>)
        : null;
    const networkResult =
      typeof resultRecord?.network_exposure === "object" && resultRecord.network_exposure !== null
        ? (resultRecord.network_exposure as Record<string, unknown>)
        : null;
    const publicSetupError = typeof networkResult?.error === "string" ? networkResult.error : null;
    if (job.status === "complete") {
      const actualPort = typeof resultRecord?.game_port === "number" ? resultRecord.game_port : port;
      const host = typeof networkResult?.private_ipv4 === "string" ? networkResult.private_ipv4 : "";
      return <Dialog title="Server ready" onClose={onClose} wide>
        <ServerReadySummary name={name} host={host} port={actualPort}
          elapsed={formatDuration(Math.max(0, Math.floor((job.updatedAtUnixMs - job.createdAtUnixMs) / 1000)))}
          pack={modpackResult === null ? null : `${modpackResult.projectTitle} ${modpackResult.versionNumber}`}
          runtime={modpackResult === null ? software : `Minecraft ${modpackResult.minecraftVersion} · ${modpackLoaderName(modpackResult.loader)} ${modpackResult.loaderVersion}`}
          loopback={loopback} hostRequested={access === "public"} firewallState={typeof networkResult?.firewall_state === "string" ? networkResult.firewall_state : null}
          hostError={publicSetupError} pumpkin={mode === "software" && software === "pumpkin"}
          bedrockPort={typeof resultRecord?.query_port === "number" ? resultRecord.query_port : undefined} />
        {typeof resultRecord?.benchmark_expires_at_unix_ms === "number" && <BenchmarkExpiry expires={resultRecord.benchmark_expires_at_unix_ms} />}
        <ModpackReport value={resultRecord?.modpack} />
        <div class="dialog-actions"><button class="button button--primary" type="button" onClick={onClose}>Done</button></div>
      </Dialog>;
    }
    return (
      <Dialog
        title={
          job.status === "failed"
              ? "Creation stopped safely"
              : mode === "modpack"
                ? "Installing the modpack"
                : "Building your server"
        }
        onClose={() => canClose && onClose()}
      >
        <CreateJobProgress
          job={job}
          copy={
            active
              ? mode === "modpack"
                ? local ? "Helix is checking the uploaded files and starting your server with the selected loader."
                : `Helix is validating the ${modpackCatalogName(modpack?.provider ?? "modrinth")} release, preparing its dedicated-server files, and starting the pinned ${modpackLoaderName(modpack?.loaders[0] ?? "Minecraft")} runtime.`
                : "Helix is downloading a verified build, creating the workload, and starting Minecraft."
              : parseAmpPortClaim(job.error ?? "") !== null
                  ? "That port is still held by AMP."
                  : (job.error ?? "Helix rolled back the incomplete server.")
          }
        >
        </CreateJobProgress>
        <ServerFault
          message={polling.error ?? error ?? (job.status === "failed" && parseAmpPortClaim(job.error ?? "") !== null ? job.error : null) ?? publicSetupError}
          csrfToken={csrfToken}
          servers={servers}
          canManageNetwork={canManageNetwork}
          onSessionExpired={onSessionExpired}
        />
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
    <Dialog title="New Minecraft server" onClose={onClose} wide>
      <div class="wizard-steps">
        <span class={step === 1 ? "is-current" : "is-done"}>
          1 <b>Server</b>
        </span>
        <i />
        <span class={step === 2 ? "is-current" : ""}>
          2 <b>Review</b>
        </span>
      </div>
      {step === 1 && (
        <div
          class="create-mode-switch"
          role="tablist"
          aria-label="Server starting point"
        >
          <button
            class={mode === "software" ? "is-selected" : ""}
            type="button"
            role="tab"
            aria-selected={mode === "software"}
            onClick={() => selectMode("software")}
          >
            <span class="create-mode-icon">
              <Icon name="servers" size={18} />
            </span>
            <span class="create-mode-copy">
              <strong>Choose server software</strong>
              <small>Paper, Purpur, Leaves, Folia, Fabric, or Vanilla</small>
            </span>
          </button>
          <button
            class={mode === "modpack" ? "is-selected" : ""}
            type="button"
            role="tab"
            aria-selected={mode === "modpack"}
            onClick={() => selectMode("modpack")}
          >
            <span class="create-mode-icon">
              <Icon name="plus" size={18} />
            </span>
            <span class="create-mode-copy">
              <strong>Start with a modpack</strong>
              <small>A server-ready pack from Modrinth or CurseForge</small>
            </span>
          </button>
          <button
            class={mode === "custom" ? "is-selected" : ""}
            type="button"
            role="tab"
            aria-selected={mode === "custom"}
            onClick={() => selectMode("custom")}
          >
            <span class="create-mode-icon">
              <Icon name="file" size={18} />
            </span>
            <span class="create-mode-copy">
              <strong>Use your own JAR</strong>
              <small>Drop a JAR here or choose one already in Storage</small>
            </span>
          </button>
        </div>
      )}
      <ServerFault
        message={error}
        csrfToken={csrfToken}
        servers={servers}
        canManageNetwork={canManageNetwork}
        onSessionExpired={onSessionExpired}
      />
      {step === 1 ? (
        <form
          class="server-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (canReview) setStep(2);
          }}
        >
          <div class="form-grid">
            <label class="field field--wide">
              <span>Server name</span>
              <input
                autofocus
                required
                minlength={2}
                maxlength={64}
                value={name}
                onInput={(event) => setName(event.currentTarget.value)}
                placeholder="Survival"
              />
            </label>
            {mode === "software" ? (
              <>
                <MinecraftSoftwarePicker
                  selected={software}
                  readiness={readiness}
                  readinessError={readinessError}
                  catalogOpen={catalogOpen}
                  onSelect={(id) => {
                    if (id === "custom") {
                      selectMode("custom");
                      setCatalogOpen(false);
                      return;
                    }
                    if (software !== id || mode !== "software") setVersion("latest");
                    setSoftware(id);
                    if (mode !== "software") setMode("software");
                    setCatalogOpen(false);
                  }}
                  onCatalogToggle={() => setCatalogOpen((open) => !open)}
                />
                {software === "calcite" && (
                  <p class="field--wide settings-port-note">
                    The experimental build from calcitemc.com starts a fresh Java Edition 26.4 world.
                    Use Calcite plugins and compatible data packs. Paper plugins and Java mods won’t load.
                  </p>
                )}
                {software === "pumpkin" && <><p class="field--wide settings-port-note">Pumpkin is an early-development Rust server, not a Java mod loader. Choose a versioned release below. Java uses the game TCP port; Bedrock NetherNet needs a separate TCP/UDP port. No Paper/Fabric/Forge mods or modpacks; native plugins must match Pumpkin’s build. Test existing worlds separately before importing.</p>
                  <label class="field"><span>Bedrock TCP/UDP port</span><input type="number" min={1024} max={65535} placeholder="Automatic from Minecraft port pool" value={pumpkinBedrockPort} onInput={(event) => setPumpkinBedrockPort(event.currentTarget.value)} /><small>Leave blank to reserve a second free port. This stays separate from the Java port.</small></label></>}
                <MinecraftVersionField
                  key={`software-${software}`}
                  version={version}
                  catalog={versions}
                  loading={versionsLoading}
                  error={versionsError}
                  allowLatest
                  onChange={setVersion}
                  onRetry={() => setVersionsRetry((value) => value + 1)}
                />
              </>
            ) : mode === "custom" ? (
              <>
                <div
                  class={`software-readiness-note field--wide ${customReady ? "" : "is-error"}`}
                  role="status"
                >
                  <Icon name={customReady ? "check" : "warning"} size={16} />
                  <span>
                    {readiness === null
                      ? "Checking the protected local import path…"
                      : customReady
                        ? "Custom JAR import is ready. Helix copies the file into a private container workspace; the original stays untouched."
                        : "Custom JAR import is unavailable because the native manager is not ready."}
                  </span>
                </div>
                <div
                  class={`field field--wide custom-jar-import${jarDropActive ? " is-drop-target" : ""}`}
                  onDragEnter={(event) => {
                    event.preventDefault();
                    if (customReady && !jarUploading) setJarDropActive(true);
                  }}
                  onDragOver={(event) => {
                    event.preventDefault();
                    if (event.dataTransfer !== null) {
                      event.dataTransfer.dropEffect =
                        customReady && !jarUploading ? "copy" : "none";
                    }
                  }}
                  onDragLeave={(event) => {
                    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                    setJarDropActive(false);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    setJarDropActive(false);
                    if (!customReady || jarUploading) return;
                    try {
                      const files = droppedTransferFiles(event.dataTransfer);
                      const jar = files.find((file) => /\.jar$/iu.test(file.name));
                      if (jar === undefined) {
                        throw new Error("Drop a .jar file.");
                      }
                      void uploadCustomJar(jar);
                    } catch (dropError) {
                      setError(describeError(dropError));
                    }
                  }}
                >
                  <div class="field-heading">
                    <label for="custom-server-jar">Server JAR</label>
                    <button
                      class="field-inline-action"
                      type="button"
                      disabled={!customReady}
                      onClick={() => setCustomBrowserOpen((open) => !open)}
                    >
                      <Icon name="folder" size={14} />
                      {customBrowserOpen ? "Close browser" : "Browse Storage"}
                    </button>
                  </div>
                  <label
                    class={`custom-jar-drop${jarDropActive ? " is-active" : ""}${jarUploading ? " is-busy" : ""}`}
                  >
                    <Icon name="file" size={22} />
                    <strong>
                      {jarUploading
                        ? `Uploading… ${jarUploadPercent}%`
                        : customJarPath.length > 0
                          ? customJarPath.split("/").at(-1)
                          : "Drop a server JAR here"}
                    </strong>
                    <span>
                      {customJarPath.length > 0
                        ? customJarPath
                        : `Up to ${Math.round(MAX_CUSTOM_JAR_UPLOAD_BYTES / (1024 * 1024))} MiB · or browse Storage`}
                    </span>
                    {jarUploading && <ProgressBar value={jarUploadPercent} />}
                    <input
                      ref={jarInput}
                      type="file"
                      accept=".jar,application/java-archive"
                      disabled={!customReady || jarUploading}
                      onChange={(event) => {
                        const file = event.currentTarget.files?.[0];
                        if (file !== undefined) void uploadCustomJar(file);
                      }}
                    />
                  </label>
                  <input
                    id="custom-server-jar"
                    required
                    value={customJarPath}
                    onInput={(event) =>
                      setCustomJarPath(event.currentTarget.value)
                    }
                    placeholder="/path/visible/in/helix/server.jar"
                    autocomplete="off"
                    autocapitalize="none"
                    spellcheck={false}
                  />
                  <small>
                    Drop a <code>.jar</code> from this computer or use an
                    absolute path inside Storage. Helix copies the file into a
                    private workspace, rejects folders/symlinks, and caps
                    imports at 768 MiB.
                  </small>
                {customBrowserOpen && customReady && (
                  <CustomJarBrowser
                    csrfToken={csrfToken}
                    selectedPath={customJarPath}
                    onSelect={(path) => {
                      setCustomJarPath(path);
                      setCustomBrowserOpen(false);
                    }}
                    onClose={() => setCustomBrowserOpen(false)}
                    onSessionExpired={onSessionExpired}
                  />
                )}
                </div>
                <MinecraftVersionField
                  key="custom-jar"
                  version={version}
                  catalog={versions}
                  loading={versionsLoading}
                  error={versionsError}
                  allowLatest={false}
                  onChange={setVersion}
                  onRetry={() => setVersionsRetry((value) => value + 1)}
                />
                <label class="field">
                  <span>Java runtime</span>
                  <select
                    value={customJavaVersion}
                    onChange={(event) =>
                      setCustomJavaVersion(
                        Number(event.currentTarget.value) as 17 | 21 | 25,
                      )
                    }
                  >
                    <option value="17">Java 17</option>
                    <option value="21">Java 21</option>
                    <option value="25">Java 25</option>
                  </select>
                  <small>Match the requirement published with your server JAR.</small>
                </label>
              </>
            ) : (
              <>
                <div
                  class={`software-readiness-note field--wide ${loaderReady ? "" : "is-error"}`}
                  role="status"
                >
                  <span>
                    {readiness === null
                      ? "Checking Fabric lifecycle readiness…"
                      : loaderReady
                        ? "Modpack creation is ready on this host."
                        : "No installable mod loader is ready on this host, so modpack creation is disabled."}
                  </span>
                </div>
                <ModpackRoute
                  csrfToken={csrfToken}
                  selection={modpack}
                  supported={readiness?.supportedMinecraftSoftware ?? []}
                  importing={importing}
                  onImporting={setImporting}
                  pack={clientPack}
                  onPack={next => {
                    setClientPack(next);
                    if (next?.loader && !memoryManuallyChanged) setMemory(recommendedModpackMemoryMb([next.loader], availableMemoryBytes));
                  }}
                  onSelectionChange={selectModpack}
                  onSessionExpired={onSessionExpired}
                />
              </>
            )}
            {java && <label class="field field--wide">
              <span>World seed · optional</span>
              <input type="text" placeholder="Random" value={seed} aria-invalid={seedError !== null}
                onInput={event => setSeed(event.currentTarget.value)} />
              <small role={seedError ? "alert" : undefined}>{seedError ?? "Enter a number or text to reproduce world generation."}</small>
            </label>}
            <fieldset class="port-choice field--wide">
              <legend>Game port</legend>
              <label class={portMode === "automatic" ? "is-selected" : ""}>
                <input
                  type="radio"
                  name="port-mode"
                  checked={portMode === "automatic"}
                  onChange={() => setPortMode("automatic")}
                />
                <span>
                  <strong>Automatic from Minecraft pool</strong>
                  <small>
                    {portPolicy?.nextAvailablePort === null
                      ? "No free port remains in the current pool."
                      : portPolicy === null
                        ? "Checking the configured pool…"
                        : `Next available: ${portPolicy.nextAvailablePort} · ${portPolicy.availableCount} of ${portPolicy.capacity} unassigned`}
                  </small>
                </span>
              </label>
              <label class={portMode === "manual" ? "is-selected" : ""}>
                <input
                  type="radio"
                  name="port-mode"
                  checked={portMode === "manual"}
                  onChange={() => setPortMode("manual")}
                />
                <span>
                  <strong>Choose a specific port</strong>
                  <small>Helix will reject a port already assigned to Helix, claimed by AMP, or bound on the host.</small>
                </span>
                <input
                  aria-label="Specific game port"
                  type="number"
                  min="1024"
                  max="65535"
                  disabled={portMode !== "manual"}
                  required={portMode === "manual"}
                  value={port}
                  onInput={(event) => setPort(event.currentTarget.valueAsNumber)}
                />
              </label>
            </fieldset>
            <label class="field">
              <span>Memory</span>
              <MemoryInput
                id="create-minecraft-memory"
                value={memory}
                {...memoryBoundsForKind("minecraft")}
                onChange={(value) => {
                  setMemoryManuallyChanged(true);
                  setMemory(value);
                }}
              />
              {mode === "modpack" && (local ? !!clientPack?.loader : modpack !== null) && (
                <small>
                  {memoryManuallyChanged
                    ? "Helix will keep your choice. Large Forge and NeoForge packs can need more than 4 GiB."
                    : `Helix selected ${formatMemoryGiB(memory)} from the loader and current host headroom. You can change it.`}
                </small>
              )}
            </label>
            <CpuCapField
              value={cpuMillis}
              onChange={setCpuMillis}
              logicalCores={logicalCores}
            />
            <label class="field">
              <span>Maximum players</span>
              <input
                type="number"
                min="1"
                max="10000"
                value={players}
                onInput={(event) =>
                  setPlayers(event.currentTarget.valueAsNumber)
                }
              />
            </label>
          </div>
          <div class="dialog-actions">
            <button
              class="button button--quiet"
              type="button"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              class="button button--primary"
              type="submit"
              disabled={!canReview}
            >
              Review server
            </button>
          </div>
        </form>
      ) : (
        <div class="server-review">
          <dl>
            <div>
              <dt>Name</dt>
              <dd>{name.trim()}</dd>
            </div>
            <div>
              <dt>Starting point</dt>
              <dd>
                {mode === "modpack"
                  ? local && readyPack ? `Smart import · Minecraft ${readyPack.minecraft} · ${modpackLoaderName(readyPack.loader)} ${readyPack.version}`
                  : `${modpack?.projectTitle ?? ""} ${modpack?.versionNumber ?? ""}`
                  : mode === "custom"
                    ? `Custom JAR · Minecraft ${version} · Java ${customJavaVersion}`
                    : `${minecraftCreateSoftwareOptions.find((option) => option.id === software)?.name ?? software} ${version}`}
              </dd>
            </div>
            <div>
              <dt>Resources</dt>
              <dd>
                {formatMemoryGiB(memory)} · {formatCpuLimit(cpuMillis)} · {players} players
              </dd>
            </div>
            <div>
              <dt>Port</dt>
              <dd>
                {portMode === "automatic"
                  ? `${portPolicy?.nextAvailablePort ?? "Next free"} · automatic`
                  : `${port} · specific`}
              </dd>
            </div>
            {java && seed && <div><dt>World seed</dt><dd style={{ overflowWrap: "anywhere" }}>{seed}</dd></div>}
          </dl>
          {local && readyPack && <div class="modpack-compatibility-note">
            <Icon name="info" size={16} />
            <span><strong>{readyPack.name} · {formatBytes(readyPack.bytes)}</strong>
              {readyPack.zip ? "The entire ZIP goes to this host." : "Only selected mods and settings go to this host."} Mods run code on your server. Only import files you trust. This pack uses manual updates.
            </span>
          </div>}
          {local && review.selection?.report.release && <ZipRelease review={review} csrfToken={csrfToken} locked={submitting}
            onSessionExpired={onSessionExpired} onSelect={release => {
              setImporting(false);
              selectModpack(release);
              setStep(1);
            }} />}
          {local && readyPack && <ClientReview review={review} pack={readyPack} locked={submitting} />}
          {mode === "modpack" && !local && modpack !== null && (
            <div class="modpack-compatibility-note">
              <Icon name="info" size={16} />
              <span>
                <strong>
                  {modpackCatalogName(modpack.provider)} {modpackLoaderName(modpack.loaders[0] ?? "Minecraft")} pack
                </strong>
                {modpack.provider === "curseforge"
                  ? "Helix will verify the selected CurseForge archive, prefer the publisher's dedicated server pack when one exists, validate every extracted path and catalog SHA-1, pin the matching loader, and roll back the new server if installation or startup fails."
                  : "Helix will require the exact listed release, verify its Modrinth-declared SHA-512, validate every path and declared file hash, exclude server-optional and client-only files, pin the matching loader, and roll back the new server if installation or startup fails."}
              </span>
            </div>
          )}
          {mode === "custom" && (
            <div class="modpack-compatibility-note">
              <Icon name="info" size={16} />
              <span>
                <strong>Local artifact, isolated runtime</strong>
                Helix verifies the path and size, hashes a private copy, pins
                the chosen Java container, and rolls back a failed first boot.
                The JAR publisher and Minecraft compatibility cannot be
                verified automatically, so future JAR updates stay manual.
              </span>
            </div>
          )}
          <label class="check-row">
            <input
              class="toggle-input"
              type="checkbox"
              checked={!benchmark && startOnBoot}
              disabled={benchmark}
              onChange={(event) => setStartOnBoot(event.currentTarget.checked)}
            />
            <span>
              <strong>{START_WITH_HOST_TITLE}</strong>
              <small>{START_WITH_HOST_CREATE_DETAIL}</small>
            </span>
          </label>
          <AccessField kind={software === "pumpkin" && mode === "software" ? "pumpkin" : "minecraft"}
            canManageNetwork={canManageNetwork} value={access ?? "private"}
            onChange={next => { setAccess(next); setOffline(false); setTemporary(false); }} />
          {java && <label class={`check-row ${loopback ? "" : "is-disabled"}`}>
            <input type="checkbox" class="toggle-input" checked={loopback && offline} disabled={!loopback}
              onChange={event => { setOffline(event.currentTarget.checked); setTemporary(false); }} />
            <span><strong>Allow offline test clients</strong>
              <small>{loopback ? "Disables player authentication. Anyone who connects can impersonate another player. Use a disposable test world." : "Choose Host only to test without player authentication."}</small>
            </span>
          </label>}
          {java && loopback && offline && <label class="check-row">
            <input type="checkbox" class="toggle-input" checked={temporary} onChange={event => setTemporary(event.currentTarget.checked)} />
            <span><strong>Temporary benchmark server</strong>
              <small>Disable host auto-start. Simulated players support Java 1.20–1.21.11 and 26.1–26.1.2. At expiry Helix stops this server and moves it to Removed servers.</small>
            </span>
          </label>}
          {benchmark && <label class="field">
            <span>Lifetime after startup (minutes)</span>
            <input type="number" min={5} max={180} value={minutes} aria-invalid={!validLifetime} onInput={event => setMinutes(event.currentTarget.valueAsNumber)} />
            <small>{validLifetime ? "Allow time for the first player simulation to prepare its client." : "Choose a whole number from 5 to 180."}</small>
          </label>}
          <label class="check-row">
            <input
              type="checkbox"
              checked={eula}
              onChange={(event) => setEula(event.currentTarget.checked)}
            />
            <span>
              <strong>I accept the Minecraft EULA</strong>
              <small>
                Required to run a Minecraft server.{" "}
                <a
                  href="https://aka.ms/MinecraftEULA"
                  target="_blank"
                  rel="noreferrer"
                >
                  Read the EULA <Icon name="external" size={12} />
                </a>
              </small>
            </span>
          </label>
          <div class="creation-note">
            <Icon name="activity" />
            <span>
              {mode === "modpack"
                ? local ? "After approval Helix tests startup in isolation. Your originals stay on this device. Compatibility checks cannot detect malicious mods."
                : `Only opaque ${modpackCatalogName(modpack?.provider ?? "modrinth")} project and version IDs leave the browser. The broker re-resolves ${modpackCatalogName(modpack?.provider ?? "modrinth")} metadata, pins a supported loader, and refuses client-only files, unsafe archive paths, and unverified downloads.`
                : mode === "custom"
                  ? "Helix will import a private copy, pin its SHA-256 and Java runtime, isolate it as an unprivileged container, reserve the ports, write the Minecraft configuration, and start it. Your source file is never modified."
                  : isNativeMinecraft(software)
                    ? "Helix will use the pinned server image, reserve the ports, write the configuration, and start Minecraft without a JVM."
                    : "Helix will resolve a supported build and Java runtime, verify the download, isolate the workload, write the configuration, reserve the ports, and start Minecraft."}
            </span>
          </div>
          <div class="dialog-actions">
            <button
              class="button button--quiet"
              type="button"
              disabled={submitting || review.progress !== null}
              onClick={() => setStep(1)}
            >
              Back
            </button>
            <button
              class="button button--primary"
              type="button"
              disabled={!eula || submitting || !canReview || (local && !review.approved)}
              onClick={() => void submit()}
            >
              {submitting ? "Starting…" : "Create and start server"}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function migrateGameLabel(game: MigrateGame): string {
  switch (game) {
    case "minecraft":
      return "Minecraft";
    case "vrising":
      return "V Rising";
    case "valheim":
      return "Valheim";
    case "terraria":
      return "Terraria";
    case "palworld":
      return "Palworld";
    default:
      return managedGameLabel(game);
  }
}

function migratePlayerMax(game: MigrateGame): number {
  switch (game) {
    case "minecraft":
      return 10_000;
    case "vrising":
      return 128;
    case "valheim":
      return 64;
    case "terraria":
      return 255;
    case "palworld":
      return 32;
    default:
      return managedGameInfo(game).players.max;
  }
}

function migrateSupportsBrowserListing(game: MigrateGame): boolean {
  return game === "vrising" || game === "palworld"
    || (isManagedGameKind(game) && managedGameInfo(game).listOnBrowser);
}

function migrateMemoryKind(
  game: MigrateGame,
): NativeGameKind {
  return game;
}

export function MigrateServerDialog({
  csrfToken,
  servers,
  canManageNetwork,
  logicalCores,
  initialAmpId,
  onClose,
  onComplete,
  onSessionExpired,
}: {
  csrfToken: string;
  servers: ManagedServer[];
  canManageNetwork: boolean;
  logicalCores: number;
  initialAmpId: string | null;
  onClose: () => void;
  onComplete: () => Promise<void>;
  onSessionExpired: () => void;
}) {
  const ampServers = servers.filter((server) => server.manager === "amp_import");
  const [sourceMode, setSourceMode] = useState<"amp" | "folder">(
    initialAmpId !== null || ampServers.length > 0 ? "amp" : "folder",
  );
  const [ampId, setAmpId] = useState(
    initialAmpId ?? ampServers[0]?.id ?? "",
  );
  const [folderPath, setFolderPath] = useState("");
  const [preflight, setPreflight] = useState<ServerMigratePreflight | null>(null);
  const [name, setName] = useState("");
  const [software, setSoftware] = useState<MinecraftSoftware>("paper");
  const [version, setVersion] = useState("latest");
  const [memory, setMemory] = useState(4_096);
  const [cpuMillis, setCpuMillis] = useState(0);
  const [players, setPlayers] = useState(20);
  const [publicAccess, setPublicAccess] = useState(false);
  const [startOnBoot, setStartOnBoot] = useState(true);
  const [listOnBrowser, setListOnBrowser] = useState(true);
  const [eula, setEula] = useState(false);
  const [sourceStopped, setSourceStopped] = useState(false);
  const [copyAcknowledged, setCopyAcknowledged] = useState(false);
  const [keepPort, setKeepPort] = useState(true);
  const [inspecting, setInspecting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [job, setJob] = useState<BrokerJob | null>(null);

  const source = (): ServerMigrateSource | null => {
    if (sourceMode === "amp") {
      const id = ampId.trim();
      return id.length === 0 ? null : { kind: "amp", instance_id: id };
    }
    const path = folderPath.trim();
    return path.length === 0 ? null : { kind: "folder", path };
  };

  const autoName = useRef("");
  const inspect = async (): Promise<void> => {
    const next = source();
    if (next === null || inspecting) return;
    setInspecting(true);
    setError(null);
    try {
      const result = await migrateServerPreflight(next, csrfToken);
      setPreflight(result);
      // Follow the chosen source unless the name was typed by hand.
      setName((current) =>
        current.trim().length === 0 || current === autoName.current ? result.sourceName : current,
      );
      autoName.current = result.sourceName;
      setMemory(result.memoryMb);
      setPlayers(result.maxPlayers);
      if (result.software !== null) setSoftware(result.software);
      setVersion(result.versionUsedLatest ? "" : result.version);
      setKeepPort(result.sourceGamePort !== null && (result.running || result.sourcePortAvailable));
      if (!result.running) setSourceStopped(true);
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      setInspecting(false);
    }
  };

  const autoInspected = useRef(false);
  useEffect(() => {
    if (initialAmpId === null || autoInspected.current) return;
    autoInspected.current = true;
    void inspect();
  }, [initialAmpId]);

  const polling = useJobPolling({
    job,
    csrfToken,
    onJob: setJob,
    onComplete,
    onSessionExpired,
  });

  const stopSource = async (): Promise<void> => {
    if (sourceMode !== "amp" || ampId.trim().length === 0 || stopping) return;
    setStopping(true);
    setError(null);
    try {
      await runServerAction(ampId, "stop", csrfToken);
      await inspect();
    } catch (requestError) {
      if (isSessionError(requestError)) onSessionExpired();
      else setError(describeError(requestError));
    } finally {
      setStopping(false);
    }
  };

  const submit = async (): Promise<void> => {
    const next = source();
    if (next === null || submitting || preflight === null) return;
    setSubmitting(true);
    setError(null);
    try {
      const payload: Parameters<typeof migrateServer>[0] = {
        source: next,
        name: name.trim(),
        game: preflight.game,
        memory_mb: memory,
        max_players: players,
        network_exposure: publicAccess ? "public" : "private",
        start_on_boot: startOnBoot,
        eula_accepted: preflight.game === "minecraft" ? eula : false,
        source_stopped: sourceStopped,
        copy_acknowledged: copyAcknowledged,
        ...cpuMillisFields(cpuMillis),
        ...(keepPort && preflight.sourceGamePort !== null ? { game_port: preflight.sourceGamePort } : {}),
      };
      if (preflight.game === "minecraft") {
        payload.software = software;
        payload.version = version.trim();
      }
      if (migrateSupportsBrowserListing(preflight.game)) {
        payload.list_on_browser = listOnBrowser;
      }
      const result = await migrateServer(payload, csrfToken);
      setJob({
        id: result.jobId,
        kind: "server_migrate",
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
      setSubmitting(false);
    }
  };

  const installing = job !== null && (job.status === "queued" || job.status === "running");
  const busy = submitting || inspecting || stopping || installing;
  const blocked = preflight !== null && preflight.blockers.length > 0;
  // Installing "latest" over an existing world upgrades it for good, so copies always pin a version.
  const needsExactVersion = preflight?.game === "minecraft";
  const olderThanWorld =
    preflight?.detectedVersion != null && minecraftVersionIsOlder(version.trim(), preflight.detectedVersion);
  const canCopy =
    preflight !== null &&
    !blocked &&
    name.trim().length > 0 &&
    copyAcknowledged &&
    sourceStopped &&
    (preflight.game !== "minecraft" || eula) &&
    (!needsExactVersion || (version.trim().length > 0 && version.trim().toLowerCase() !== "latest")) &&
    !olderThanWorld;

  return (
    <Dialog
      title={
        job === null || job.status === "failed"
          ? "Copy an existing server"
          : job.status === "complete"
            ? "Server ready"
            : `Copying ${preflight === null ? "server" : migrateGameLabel(preflight.game)}`
      }
      onClose={() => !installing && onClose()}
      wide
    >
      {job !== null && job.status !== "failed" ? (
        <>
          <CreateJobProgress
            job={job}
            copy={migrateCreateJobCopy(
              preflight === null ? "server" : migrateGameLabel(preflight.game),
              job,
            )}
          />
          {job.status === "complete" && (
            <ul class="dialog-points migrate-result">
              {migrateResultLines(job.result, preflight?.sourceStartOnBoot === true).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
          {polling.error !== null && (
            <ServerFault
              message={polling.error}
              csrfToken={csrfToken}
              servers={servers}
              canManageNetwork={canManageNetwork}
              onSessionExpired={onSessionExpired}
            />
          )}
          <div class="dialog-actions">
            {polling.paused && (
              <button class="button button--quiet" type="button" onClick={polling.resume}>
                Resume status check
              </button>
            )}
            <button
              class="button button--primary"
              type="button"
              disabled={installing && !polling.paused}
              onClick={onClose}
            >
              {job.status === "complete" ? "View servers" : "Close"}
            </button>
          </div>
        </>
      ) : (
        <>
          <p>
            Helix copies worlds, plugins, mods, and saves into a <strong>new native server</strong> and
            starts it. It keeps the same Minecraft version, settings, and (if you choose) the same port,
            so players join exactly as before. AMP and Pterodactyl keep their files untouched.
          </p>
          <div class="form-grid">
            <label class="field">
              <span>Source</span>
              <select
                value={sourceMode}
                disabled={busy}
                onChange={(event) => {
                  setSourceMode(event.currentTarget.value === "folder" ? "folder" : "amp");
                  setPreflight(null);
                }}
              >
                <option value="amp" disabled={ampServers.length === 0}>
                  Imported AMP connection
                </option>
                <option value="folder">Folder on this host</option>
              </select>
            </label>
            {sourceMode === "amp" ? (
              <label class="field">
                <span>AMP server</span>
                <select
                  value={ampId}
                  disabled={busy || ampServers.length === 0}
                  onChange={(event) => {
                    setAmpId(event.currentTarget.value);
                    setPreflight(null);
                  }}
                >
                  {ampServers.length === 0 && <option value="">No AMP connections</option>}
                  {ampServers.map((server) => (
                    <option key={server.id} value={server.id}>
                      {server.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label class="field field--wide">
                <span>Absolute folder</span>
                <input
                  type="text"
                  value={folderPath}
                  disabled={busy}
                  spellcheck={false}
                  placeholder="/var/lib/pterodactyl/volumes/…"
                  onInput={(event) => {
                    setFolderPath(event.currentTarget.value);
                    setPreflight(null);
                  }}
                />
              </label>
            )}
          </div>
          <p>
            AMP Minecraft can use the imported connection. Pterodactyl volumes and AMP V Rising,
            Valheim, or Terraria need a folder under Storage — usually{" "}
            <code>/var/lib/pterodactyl/volumes/&lt;uuid&gt;</code> or{" "}
            <code>/home/amp/.ampdata/instances/Name</code>. Add that parent to helix-privd{" "}
            <code>managed_roots</code> if Inspect says the folder is outside Storage.
          </p>
          <div class="dialog-actions">
            <button
              class="button button--quiet"
              type="button"
              disabled={busy || source() === null}
              onClick={() => void inspect()}
            >
              {inspecting ? "Inspecting…" : "Inspect"}
            </button>
          </div>
          {preflight !== null && (
            <>
              <section class="imported-notice">
                <Icon name="info" />
                <div>
                  <strong>
                    {migrateGameLabel(preflight.game)}
                    {preflight.software !== null ? ` · ${preflight.software}` : ""}
                    {preflight.terrariaSoftware === "tmodloader" ? " · tModLoader" : ""}
                    {` · ${preflight.files} files · ${formatBytes(preflight.bytes)}`}
                  </strong>
                  <p>
                    From {preflight.gameRoot}. Helix will skip AMP kvp, Java, logs, and backups.
                    {preflight.running ? " This source is still running." : " Helix does not see this source as running."}
                  </p>
                </div>
              </section>
              {preflight.notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
              {preflight.warning !== null && <p>{preflight.warning}</p>}
              {preflight.blockers.map((blocker) => (
                <InlineError key={blocker} message={blocker} />
              ))}
              {preflight.copies.length > 0 && (
                <p>Will copy: {preflight.copies.join(", ")}</p>
              )}
              {(preflight.sourceGamePort !== null || preflight.pluginPorts.length > 0) && (
                <section class="migrate-ports" aria-label="Ports">
                  {preflight.sourceGamePort !== null && (
                    <label class="check-row">
                      <input
                        class="toggle-input"
                        type="checkbox"
                        checked={keepPort}
                        disabled={busy || (!preflight.running && !preflight.sourcePortAvailable)}
                        onChange={(event) => setKeepPort(event.currentTarget.checked)}
                      />
                      <span>
                        <strong>Keep port {preflight.sourceGamePort}</strong>
                        <small>
                          {!preflight.running && !preflight.sourcePortAvailable && preflight.sourcePortProblem !== null
                            ? `Not available: ${preflight.sourcePortProblem} Helix will pick a free port instead.`
                            : "Players and router forwarding keep working with the same address. Do not start the AMP copy again afterwards."}
                        </small>
                      </span>
                    </label>
                  )}
                  {preflight.pluginPorts.length > 0 && (
                    <div class="migrate-ports__addons">
                      <strong>Add-on ports opened too</strong>
                      <ul class="dialog-points">
                        {preflight.pluginPorts.map((entry) => (
                          <li key={entry.port}>
                            {entry.label} · {entry.port} {entry.protocol === "both" ? "TCP+UDP" : entry.protocol.toUpperCase()}
                            {!entry.available && entry.reason !== null && <small> — skipped: {entry.reason}</small>}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </section>
              )}
              {preflight.running && sourceMode === "amp" && (
                <div class="dialog-actions">
                  <button
                    class="button button--danger-quiet"
                    type="button"
                    disabled={busy}
                    onClick={() => void stopSource()}
                  >
                    {stopping ? "Stopping…" : "Stop in AMP"}
                  </button>
                </div>
              )}
              <label class="field">
                <span>New Helix name</span>
                <input
                  type="text"
                  value={name}
                  disabled={busy}
                  maxlength={80}
                  onInput={(event) => setName(event.currentTarget.value)}
                />
              </label>
              <div class="form-grid">
                {preflight.game === "minecraft" && (
                  <>
                    <label class="field">
                      <span>Software</span>
                      <select
                        value={software}
                        disabled={busy}
                        onChange={(event) =>
                          setSoftware(event.currentTarget.value as MinecraftSoftware)
                        }
                      >
                        {minecraftCreateSoftwareOptions.map((option) => (
                          <option key={option.id} value={option.id}>
                            {option.name}
                          </option>
                        ))}
                        <option value="custom">Custom JAR from the source folder</option>
                      </select>
                    </label>
                    <label class="field">
                      <span>Minecraft version</span>
                      <input
                        type="text"
                        value={version}
                        disabled={busy}
                        placeholder="1.21.8"
                        onInput={(event) => setVersion(event.currentTarget.value)}
                      />
                      <small class={olderThanWorld ? "field-error" : "field-hint"}>
                        {olderThanWorld
                          ? `This world last ran ${preflight.detectedVersion}. An older version would damage it.`
                          : preflight.detectedVersion !== null
                            ? version.trim() === preflight.detectedVersion
                              ? "Same version the server last ran."
                              : `The server last ran ${preflight.detectedVersion}. A newer version upgrades the world permanently.`
                            : "Enter the exact version the world last ran."}
                      </small>
                    </label>
                  </>
                )}
                <label class="field">
                  <span>Memory</span>
                  <MemoryInput
                    id="migrate-memory"
                    value={memory}
                    {...memoryBoundsForKind(migrateMemoryKind(preflight.game))}
                    disabled={busy}
                    onChange={setMemory}
                  />
                </label>
                <CpuCapField
                  value={cpuMillis}
                  onChange={setCpuMillis}
                  logicalCores={logicalCores}
                  disabled={busy}
                />
                <label class="field">
                  <span>Players</span>
                  <input
                    type="number"
                    min={1}
                    max={migratePlayerMax(preflight.game)}
                    value={players}
                    disabled={busy}
                    onInput={(event) => setPlayers(Number(event.currentTarget.value))}
                  />
                </label>
              </div>
              {migrateSupportsBrowserListing(preflight.game) && (
                <label class="check-row">
                  <input
                    class="toggle-input"
                    type="checkbox"
                    checked={listOnBrowser}
                    disabled={busy}
                    onChange={(event) => setListOnBrowser(event.currentTarget.checked)}
                  />
                  <span>
                    <strong>{preflight.game === "vrising" ? "Show on the V Rising server list" : `Show on the ${migrateGameLabel(preflight.game)} server list`}</strong>
                    <small>{preflight.game === "vrising" ? "Turns on EOS and Steam listing. Direct Connect to a public IP is separate." : "Advertises the server in the public or community server browser. Direct IP joins still work either way."}</small>
                  </span>
                </label>
              )}
              <label class={`check-row ${canManageNetwork ? "" : "is-disabled"}`}>
                <input
                  class="toggle-input"
                  type="checkbox"
                  checked={publicAccess}
                  disabled={busy || !canManageNetwork}
                  onChange={(event) => setPublicAccess(event.currentTarget.checked)}
                />
                <span>
                  <strong>
                    {publicAccessCopy(migrateMemoryKind(preflight.game), canManageNetwork).title}
                  </strong>
                  <small>
                    {publicAccessCopy(migrateMemoryKind(preflight.game), canManageNetwork).detail}
                  </small>
                </span>
              </label>
              <label class="check-row">
                <input
                  class="toggle-input"
                  type="checkbox"
                  checked={startOnBoot}
                  disabled={busy}
                  onChange={(event) => setStartOnBoot(event.currentTarget.checked)}
                />
                <span>
                  <strong>{START_WITH_HOST_TITLE}</strong>
                  <small>{START_WITH_HOST_CREATE_DETAIL}</small>
                </span>
              </label>
              {preflight.game === "minecraft" && (
                <label class="check-row">
                  <input
                    class="toggle-input"
                    type="checkbox"
                    checked={eula}
                    disabled={busy}
                    onChange={(event) => setEula(event.currentTarget.checked)}
                  />
                  <span>
                    <strong>Minecraft EULA</strong>
                    <small>
                      I accept the{" "}
                      <a href="https://www.minecraft.net/eula" target="_blank" rel="noreferrer">
                        Minecraft EULA
                      </a>
                    </small>
                  </span>
                </label>
              )}
              <label class="check-row">
                <input
                  class="toggle-input"
                  type="checkbox"
                  checked={sourceStopped}
                  disabled={busy}
                  onChange={(event) => setSourceStopped(event.currentTarget.checked)}
                />
                <span>
                  <strong>The source server is stopped</strong>
                  <small>Do not copy a live world. Stop AMP or Pterodactyl first.</small>
                </span>
              </label>
              <label class="check-row">
                <input
                  class="toggle-input"
                  type="checkbox"
                  checked={copyAcknowledged}
                  disabled={busy}
                  onChange={(event) => setCopyAcknowledged(event.currentTarget.checked)}
                />
                <span>
                  <strong>Copy into a new Helix server</strong>
                  <small>AMP and Pterodactyl files stay put. Helix will not delete the old instance.</small>
                </span>
              </label>
            </>
          )}
          {error !== null && (
            <ServerFault
              message={error}
              csrfToken={csrfToken}
              servers={servers}
              canManageNetwork={canManageNetwork}
              onSessionExpired={onSessionExpired}
            />
          )}
          <div class="dialog-actions">
            <button class="button button--quiet" type="button" disabled={installing} onClick={onClose}>
              Cancel
            </button>
            <button
              class="button button--primary"
              type="button"
              disabled={busy || !canCopy}
              onClick={() => void submit()}
            >
              {submitting ? "Starting…" : "Copy into Helix"}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}

function NativeCreateJobView({
  game,
  job,
  polling,
  csrfToken,
  servers,
  canManageNetwork,
  onClose,
  onSessionExpired,
}: {
  game: string;
  job: BrokerJob;
  polling: JobPollingController;
  csrfToken: string;
  servers: ManagedServer[];
  canManageNetwork: boolean;
  onClose: () => void;
  onSessionExpired: () => void;
}) {
  const active = job.status === "queued" || job.status === "running";
  return (
    <>
      <CreateJobProgress job={job} copy={steamCreateJobCopy(game, job)} />
      {polling.error !== null && (
        <ServerFault
          message={polling.error}
          csrfToken={csrfToken}
          servers={servers}
          canManageNetwork={canManageNetwork}
          onSessionExpired={onSessionExpired}
        />
      )}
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
          type="button"
          disabled={active && !polling.paused}
          onClick={onClose}
        >
          {job.status === "complete" ? "View servers" : "Close"}
        </button>
      </div>
    </>
  );
}

export function CreateVRisingDialog({
  csrfToken,
  servers,
  canManageNetwork,
  logicalCores,
  onClose,
  onComplete,
  onSessionExpired,
}: {
  csrfToken: string;
  servers: ManagedServer[];
  canManageNetwork: boolean;
  logicalCores: number;
  onClose: () => void;
  onComplete: () => Promise<void>;
  onSessionExpired: () => void;
}) {
  const [name, setName] = useState("");
  const [memory, setMemory] = useState(4096);
  const [cpuMillis, setCpuMillis] = useState(0);
  const [players, setPlayers] = useState(40);
  const [portMode, setPortMode] = useState<"automatic" | "manual">("automatic");
  const [gamePort, setGamePort] = useState(9876);
  const [queryPort, setQueryPort] = useState(9877);
  const [startOnBoot, setStartOnBoot] = useState(true);
  const [listOnBrowser, setListOnBrowser] = useState(true);
  const [access, setAccess] = useState<Access | null>(null);
  const loopback = access === "loopback";
  const [job, setJob] = useState<BrokerJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [portPolicy, setPortPolicy] = useState<GamePortPolicy | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void getVRisingPortPolicy(csrfToken, controller.signal)
      .then((policy) => {
        setPortPolicy(policy);
        if (policy.nextAvailablePort !== null) {
          setGamePort(policy.nextAvailablePort);
          setQueryPort(policy.nextAvailablePort + 1);
        }
        setAccess(current => current ?? (canManageNetwork && policy.autoForwardOnCreate ? "public" : "private"));
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        if (isSessionError(requestError)) onSessionExpired();
        else setError(describeError(requestError));
      });
    return () => controller.abort();
  }, [canManageNetwork, csrfToken, onSessionExpired]);

  const polling = useJobPolling({
    job,
    csrfToken,
    onJob: setJob,
    onComplete,
    onSessionExpired,
  });

  const submit = async (): Promise<void> => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const payload: Parameters<typeof createVRisingServer>[0] = {
        name: name.trim(),
        memory_mb: memory,
        max_players: players,
        start_on_boot: startOnBoot,
        wine_runtime_acknowledged: true,
        network_exposure: access ?? "private",
        list_on_browser: !loopback && listOnBrowser,
        ...cpuMillisFields(cpuMillis),
      };
      if (portMode === "manual") {
        payload.game_port = gamePort;
        payload.query_port = queryPort;
      }
      const result = await createVRisingServer(payload, csrfToken);
      setJob({
        id: result.jobId,
        kind: "vrising_create",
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
      setSubmitting(false);
    }
  };

  const installing = job !== null && (job.status === "queued" || job.status === "running");
  const busy = submitting || installing;
  return (
    <Dialog
      title={
        job === null || job.status === "failed"
          ? "New V Rising server"
          : job.status === "complete"
            ? "Server ready"
            : "Installing V Rising"
      }
      onClose={() => !installing && onClose()}
      wide
    >
      {job !== null && job.status !== "failed" ? (
        <NativeCreateJobView
          game="V Rising"
          job={job}
          polling={polling}
          csrfToken={csrfToken}
          servers={servers}
          canManageNetwork={canManageNetwork}
          onClose={onClose}
          onSessionExpired={onSessionExpired}
        />
      ) : (
        <>
          <p class="dialog-intro">
            Helix installs the dedicated server in an isolated container. Listing on the in-game browser is on by default. Public Direct Connect is optional and needs UDP game plus query forwarded, which you configure in your router. When you uninstall the last V Rising server, that runtime is removed so the host looks like it was never there.
          </p>
          <div class="form-grid">
            <label class="field field--wide">
              <span>Server name</span>
              <input value={name} disabled={busy} onInput={(event) => setName(event.currentTarget.value)} maxlength={80} />
            </label>
            <label class="field">
              <span>Memory</span>
              <MemoryInput value={memory} min={2048} max={24576} disabled={busy} onChange={setMemory} />
            </label>
            <CpuCapField value={cpuMillis} onChange={setCpuMillis} logicalCores={logicalCores} disabled={busy} />
            <label class="field">
              <span>Player limit</span>
              <input type="number" min={1} max={128} value={players} disabled={busy} onInput={(event) => setPlayers(Number(event.currentTarget.value))} />
            </label>
            <label class="field field--wide">
              <span>Ports</span>
              <select value={portMode} disabled={busy} onChange={(event) => setPortMode(event.currentTarget.value as "automatic" | "manual")}>
                <option value="automatic">Automatic from the V Rising pool{portPolicy?.nextAvailablePort ? ` (next ${portPolicy.nextAvailablePort})` : ""}</option>
                <option value="manual">Specific UDP ports</option>
              </select>
            </label>
            {portMode === "manual" && (
              <>
                <label class="field">
                  <span>Game UDP</span>
                  <input type="number" min={1024} max={65535} value={gamePort} disabled={busy} onInput={(event) => setGamePort(Number(event.currentTarget.value))} />
                </label>
                <label class="field">
                  <span>Query UDP</span>
                  <input type="number" min={1024} max={65535} value={queryPort} disabled={busy} onInput={(event) => setQueryPort(Number(event.currentTarget.value))} />
                </label>
              </>
            )}
          </div>
          <label class="check-row">
            <input class="toggle-input" type="checkbox" checked={startOnBoot} disabled={busy} onChange={(event) => setStartOnBoot(event.currentTarget.checked)} />
            <span>
              <strong>{START_WITH_HOST_TITLE}</strong>
              <small>{START_WITH_HOST_CREATE_DETAIL}</small>
            </span>
          </label>
          <label class="check-row">
            <input class="toggle-input" type="checkbox" checked={!loopback && listOnBrowser} disabled={busy || loopback} onChange={(event) => setListOnBrowser(event.currentTarget.checked)} />
            <span>
              <strong>Show on the V Rising server list</strong>
              <small>Turns on EOS and Steam listing. Friends can join from the in-game browser. Hide IP stays on while listed, so Direct Connect to a public IP is separate.</small>
            </span>
          </label>
          <AccessField kind={"vrising"} canManageNetwork={canManageNetwork} value={access ?? "private"} disabled={busy} onChange={setAccess} />
          <ServerFault
            message={error ?? (job?.error ?? null)}
            csrfToken={csrfToken}
            servers={servers}
            canManageNetwork={canManageNetwork}
            onSessionExpired={onSessionExpired}
          />
          <div class="dialog-actions">
            <button class="button button--quiet" type="button" disabled={busy} onClick={onClose}>Cancel</button>
            <button class="button button--primary" type="button" disabled={busy || name.trim().length === 0} onClick={() => void submit()}>
              {submitting ? "Starting…" : "Create V Rising server"}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}

export function CreateValheimDialog({
  csrfToken,
  servers,
  canManageNetwork,
  logicalCores,
  onClose,
  onComplete,
  onSessionExpired,
}: {
  csrfToken: string;
  servers: ManagedServer[];
  canManageNetwork: boolean;
  logicalCores: number;
  onClose: () => void;
  onComplete: () => Promise<void>;
  onSessionExpired: () => void;
}) {
  const [name, setName] = useState("");
  const [memory, setMemory] = useState(4096);
  const [cpuMillis, setCpuMillis] = useState(0);
  const [settings, setSettings] = useState(defaultValheimSettings);
  const [portMode, setPortMode] = useState<"automatic" | "manual">("automatic");
  const [gamePort, setGamePort] = useState(2456);
  const [startOnBoot, setStartOnBoot] = useState(true);
  const [access, setAccess] = useState<Access | null>(null);
  const loopback = access === "loopback";
  const [job, setJob] = useState<BrokerJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [portPolicy, setPortPolicy] = useState<GamePortPolicy | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void getValheimPortPolicy(csrfToken, controller.signal)
      .then((policy) => {
        setPortPolicy(policy);
        if (policy.nextAvailablePort !== null) setGamePort(policy.nextAvailablePort);
        setAccess(current => current ?? (canManageNetwork && policy.autoForwardOnCreate ? "public" : "private"));
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        if (isSessionError(requestError)) onSessionExpired();
        else setError(describeError(requestError));
      });
    return () => controller.abort();
  }, [canManageNetwork, csrfToken, onSessionExpired]);

  const polling = useJobPolling({
    job,
    csrfToken,
    onJob: setJob,
    onComplete,
    onSessionExpired,
  });

  const submit = async (): Promise<void> => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await createValheimServer({
        name: name.trim(),
        memory_mb: memory,
        max_players: 10,
        settings: loopback ? { ...settings, crossplay: false, public: false } : settings,
        start_on_boot: startOnBoot,
        network_exposure: access ?? "private",
        ...(portMode === "manual" ? { game_port: gamePort } : {}),
        ...cpuMillisFields(cpuMillis),
      }, csrfToken);
      setJob({
        id: result.jobId,
        kind: "valheim_create",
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
      setSubmitting(false);
    }
  };

  const installing = job !== null && (job.status === "queued" || job.status === "running");
  const busy = submitting || installing;
  return (
    <Dialog
      title={
        job === null || job.status === "failed"
          ? "New Valheim server"
          : job.status === "complete"
            ? "Server ready"
            : "Installing Valheim"
      }
      onClose={() => !installing && onClose()}
      wide
    >
      {job !== null && job.status !== "failed" ? (
        <NativeCreateJobView
          game="Valheim"
          job={job}
          polling={polling}
          csrfToken={csrfToken}
          servers={servers}
          canManageNetwork={canManageNetwork}
          onClose={onClose}
          onSessionExpired={onSessionExpired}
        />
      ) : (
        <>
          <p class="dialog-intro">A private Valheim world on your Linux server. Steam installs once; updates are manual. Add mods and their dependencies from the Mods tab after setup.</p>
          <div class="form-grid">
            <label class="field field--wide"><span>Server name</span><input value={name} disabled={busy} onInput={(event) => setName(event.currentTarget.value)} maxlength={80} /></label>
            <label class="field"><span>Memory</span><MemoryInput value={memory} min={1024} max={16384} disabled={busy} onChange={setMemory} /></label>
            <CpuCapField value={cpuMillis} onChange={setCpuMillis} logicalCores={logicalCores} disabled={busy} />
            <div class="field"><span>Players</span><strong>Up to 10</strong><small>Vanilla Valheim’s limit. Higher limits need a compatible mod on the server and clients.</small></div>
            <label class="field field--wide"><span>Ports</span><select value={portMode} disabled={busy} onChange={(event) => setPortMode(event.currentTarget.value as "automatic" | "manual")}><option value="automatic">Automatic from the Valheim pool{portPolicy?.nextAvailablePort ? ` (next ${portPolicy.nextAvailablePort})` : ""}</option><option value="manual">Specific UDP game port (also uses the next port)</option></select></label>
            {portMode === "manual" && <label class="field"><span>Game UDP</span><input type="number" min={1024} max={65534} value={gamePort} disabled={busy} onInput={(event) => setGamePort(Number(event.currentTarget.value))} /></label>}
          </div>
          <ValheimSettingsFields value={settings} onChange={setSettings} disabled={busy} creating loopback={loopback} />
          <label class="check-row"><input class="toggle-input" type="checkbox" checked={startOnBoot} disabled={busy} onChange={(event) => setStartOnBoot(event.currentTarget.checked)} /><span><strong>{START_WITH_HOST_TITLE}</strong><small>{START_WITH_HOST_CREATE_DETAIL}</small></span></label>
          <AccessField kind={"valheim"} canManageNetwork={canManageNetwork} value={access ?? "private"} disabled={busy} onChange={setAccess} />
          <ServerFault
            message={error ?? (job?.error ?? null)}
            csrfToken={csrfToken}
            servers={servers}
            canManageNetwork={canManageNetwork}
            onSessionExpired={onSessionExpired}
          />
          <div class="dialog-actions">
            <button class="button button--quiet" type="button" disabled={busy} onClick={onClose}>Cancel</button>
            <button class="button button--primary" type="button" disabled={busy || name.trim().length === 0} onClick={() => void submit()}>{submitting ? "Starting…" : "Create Valheim server"}</button>
          </div>
        </>
      )}
    </Dialog>
  );
}

export function CreateTerrariaDialog({
  csrfToken,
  servers,
  canManageNetwork,
  logicalCores,
  onClose,
  onComplete,
  onSessionExpired,
}: {
  csrfToken: string;
  servers: ManagedServer[];
  canManageNetwork: boolean;
  logicalCores: number;
  onClose: () => void;
  onComplete: () => Promise<void>;
  onSessionExpired: () => void;
}) {
  const [name, setName] = useState("");
  const [software, setSoftware] = useState<"vanilla" | "tmodloader">("vanilla");
  const [memory, setMemory] = useState(2048);
  const [cpuMillis, setCpuMillis] = useState(0);
  const [players, setPlayers] = useState(8);
  const [portMode, setPortMode] = useState<"automatic" | "manual">("automatic");
  const [gamePort, setGamePort] = useState(7777);
  const [startOnBoot, setStartOnBoot] = useState(true);
  const [access, setAccess] = useState<Access | null>(null);
  const [job, setJob] = useState<BrokerJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [portPolicy, setPortPolicy] = useState<GamePortPolicy | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void getTerrariaPortPolicy(csrfToken, controller.signal)
      .then((policy) => {
        setPortPolicy(policy);
        if (policy.nextAvailablePort !== null) setGamePort(policy.nextAvailablePort);
        setAccess(current => current ?? (canManageNetwork && policy.autoForwardOnCreate ? "public" : "private"));
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        if (isSessionError(requestError)) onSessionExpired();
        else setError(describeError(requestError));
      });
    return () => controller.abort();
  }, [canManageNetwork, csrfToken, onSessionExpired]);

  const polling = useJobPolling({
    job,
    csrfToken,
    onJob: setJob,
    onComplete,
    onSessionExpired,
  });

  const submit = async (): Promise<void> => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await createTerrariaServer({
        name: name.trim(),
        software,
        memory_mb: memory,
        max_players: players,
        start_on_boot: startOnBoot,
        network_exposure: access ?? "private",
        ...(portMode === "manual" ? { game_port: gamePort } : {}),
        ...cpuMillisFields(cpuMillis),
      }, csrfToken);
      setJob({
        id: result.jobId,
        kind: "terraria_create",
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
      setSubmitting(false);
    }
  };

  const installing = job !== null && (job.status === "queued" || job.status === "running");
  const busy = submitting || installing;
  return (
    <Dialog
      title={
        job === null || job.status === "failed"
          ? "New Terraria server"
          : job.status === "complete"
            ? "Server ready"
            : "Installing Terraria"
      }
      onClose={() => !installing && onClose()}
      wide
    >
      {job !== null && job.status !== "failed" ? (
        <NativeCreateJobView
          game="Terraria"
          job={job}
          polling={polling}
          csrfToken={csrfToken}
          servers={servers}
          canManageNetwork={canManageNetwork}
          onClose={onClose}
          onSessionExpired={onSessionExpired}
        />
      ) : (
        <>
          <p class="dialog-intro">Vanilla uses the official dedicated zip. tModLoader installs from Steam. Edit `serverconfig.txt` in Files. Place `.tmod` files in the mods folder, then restart. This runs in a Helix container.</p>
          <div class="form-grid">
            <label class="field field--wide"><span>Server name</span><input value={name} disabled={busy} onInput={(event) => setName(event.currentTarget.value)} maxlength={80} /></label>
            <label class="field field--wide"><span>Software</span><select value={software} disabled={busy} onChange={(event) => setSoftware(event.currentTarget.value as "vanilla" | "tmodloader")}><option value="vanilla">Vanilla dedicated</option><option value="tmodloader">tModLoader</option></select></label>
            <label class="field"><span>Memory</span><MemoryInput value={memory} min={512} max={8192} disabled={busy} onChange={setMemory} /></label>
            <CpuCapField value={cpuMillis} onChange={setCpuMillis} logicalCores={logicalCores} disabled={busy} />
            <label class="field"><span>Player limit</span><input type="number" min={1} max={255} value={players} disabled={busy} onInput={(event) => setPlayers(Number(event.currentTarget.value))} /></label>
            <label class="field field--wide"><span>Port</span><select value={portMode} disabled={busy} onChange={(event) => setPortMode(event.currentTarget.value as "automatic" | "manual")}><option value="automatic">Automatic from the Terraria pool{portPolicy?.nextAvailablePort ? ` (next ${portPolicy.nextAvailablePort})` : ""}</option><option value="manual">Specific TCP port</option></select></label>
            {portMode === "manual" && <label class="field"><span>Game TCP</span><input type="number" min={1024} max={65535} value={gamePort} disabled={busy} onInput={(event) => setGamePort(Number(event.currentTarget.value))} /></label>}
          </div>
          <label class="check-row"><input class="toggle-input" type="checkbox" checked={startOnBoot} disabled={busy} onChange={(event) => setStartOnBoot(event.currentTarget.checked)} /><span><strong>{START_WITH_HOST_TITLE}</strong><small>{START_WITH_HOST_CREATE_DETAIL}</small></span></label>
          <AccessField kind={"terraria"} canManageNetwork={canManageNetwork} value={access ?? "private"} disabled={busy} onChange={setAccess} />
          <ServerFault
            message={error ?? (job?.error ?? null)}
            csrfToken={csrfToken}
            servers={servers}
            canManageNetwork={canManageNetwork}
            onSessionExpired={onSessionExpired}
          />
          <div class="dialog-actions">
            <button class="button button--quiet" type="button" disabled={busy} onClick={onClose}>Cancel</button>
            <button class="button button--primary" type="button" disabled={busy || name.trim().length === 0} onClick={() => void submit()}>{submitting ? "Starting…" : "Create Terraria server"}</button>
          </div>
        </>
      )}
    </Dialog>
  );
}

export function CreatePalworldDialog({
  csrfToken,
  servers,
  canManageNetwork,
  logicalCores,
  onClose,
  onComplete,
  onSessionExpired,
}: {
  csrfToken: string;
  servers: ManagedServer[];
  canManageNetwork: boolean;
  logicalCores: number;
  onClose: () => void;
  onComplete: () => Promise<void>;
  onSessionExpired: () => void;
}) {
  const [name, setName] = useState("");
  const [memory, setMemory] = useState(8192);
  const [cpuMillis, setCpuMillis] = useState(0);
  const [players, setPlayers] = useState(32);
  const [serverPassword, setServerPassword] = useState("");
  const [portMode, setPortMode] = useState<"automatic" | "manual">("automatic");
  const [gamePort, setGamePort] = useState(8211);
  const [queryPort, setQueryPort] = useState(8212);
  const [startOnBoot, setStartOnBoot] = useState(true);
  const [listOnBrowser, setListOnBrowser] = useState(true);
  const [access, setAccess] = useState<Access | null>(null);
  const loopback = access === "loopback";
  const [job, setJob] = useState<BrokerJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [portPolicy, setPortPolicy] = useState<GamePortPolicy | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void getPalworldPortPolicy(csrfToken, controller.signal)
      .then((policy) => {
        setPortPolicy(policy);
        if (policy.nextAvailablePort !== null) {
          setGamePort(policy.nextAvailablePort);
          setQueryPort(policy.nextAvailablePort + 1);
        }
        setAccess(current => current ?? (canManageNetwork && policy.autoForwardOnCreate ? "public" : "private"));
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        if (isSessionError(requestError)) onSessionExpired();
        else setError(describeError(requestError));
      });
    return () => controller.abort();
  }, [canManageNetwork, csrfToken, onSessionExpired]);

  const polling = useJobPolling({
    job,
    csrfToken,
    onJob: setJob,
    onComplete,
    onSessionExpired,
  });

  const submit = async (): Promise<void> => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const payload: Parameters<typeof createPalworldServer>[0] = {
        name: name.trim(),
        memory_mb: memory,
        max_players: players,
        start_on_boot: startOnBoot,
        network_exposure: access ?? "private",
        list_on_browser: !loopback && listOnBrowser,
        ...cpuMillisFields(cpuMillis),
      };
      if (portMode === "manual") {
        payload.game_port = gamePort;
        payload.query_port = queryPort;
      }
      if (serverPassword.trim().length > 0) {
        payload.server_password = serverPassword.trim();
      }
      const result = await createPalworldServer(payload, csrfToken);
      setJob({
        id: result.jobId,
        kind: "palworld_create",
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
      setSubmitting(false);
    }
  };

  const installing = job !== null && (job.status === "queued" || job.status === "running");
  const busy = submitting || installing;
  return (
    <Dialog
      title={
        job === null || job.status === "failed"
          ? "New Palworld server"
          : job.status === "complete"
            ? "Server ready"
            : "Installing Palworld"
      }
      onClose={() => !installing && onClose()}
      wide
    >
      {job !== null && job.status !== "failed" ? (
        <NativeCreateJobView
          game="Palworld"
          job={job}
          polling={polling}
          csrfToken={csrfToken}
          servers={servers}
          canManageNetwork={canManageNetwork}
          onClose={onClose}
          onSessionExpired={onSessionExpired}
        />
      ) : (
        <>
          <p class="dialog-intro">
            Helix installs the Palworld dedicated server from Steam in an isolated container. Listing on the community server browser is on by default. Public Direct Connect needs the UDP game and query ports forwarded in your router. Palworld needs 8 GiB of memory or more to run well.
          </p>
          <div class="form-grid">
            <label class="field field--wide">
              <span>Server name</span>
              <input value={name} disabled={busy} onInput={(event) => setName(event.currentTarget.value)} maxlength={80} />
            </label>
            <label class="field">
              <span>Memory</span>
              <MemoryInput value={memory} min={4096} max={32768} disabled={busy} onChange={setMemory} />
            </label>
            <CpuCapField value={cpuMillis} onChange={setCpuMillis} logicalCores={logicalCores} disabled={busy} />
            <label class="field">
              <span>Player limit</span>
              <input type="number" min={1} max={32} value={players} disabled={busy} onInput={(event) => setPlayers(Number(event.currentTarget.value))} />
            </label>
            <label class="field field--wide">
              <span>Join password</span>
              <input type="password" value={serverPassword} disabled={busy} placeholder="Optional" autocomplete="new-password" onInput={(event) => setServerPassword(event.currentTarget.value)} />
            </label>
            <label class="field field--wide">
              <span>Ports</span>
              <select value={portMode} disabled={busy} onChange={(event) => setPortMode(event.currentTarget.value as "automatic" | "manual")}>
                <option value="automatic">Automatic from the Palworld pool{portPolicy?.nextAvailablePort ? ` (next ${portPolicy.nextAvailablePort})` : ""}</option>
                <option value="manual">Specific UDP ports</option>
              </select>
            </label>
            {portMode === "manual" && (
              <>
                <label class="field">
                  <span>Game UDP</span>
                  <input type="number" min={1024} max={65535} value={gamePort} disabled={busy} onInput={(event) => setGamePort(Number(event.currentTarget.value))} />
                </label>
                <label class="field">
                  <span>Query UDP</span>
                  <input type="number" min={1024} max={65535} value={queryPort} disabled={busy} onInput={(event) => setQueryPort(Number(event.currentTarget.value))} />
                </label>
              </>
            )}
          </div>
          <label class="check-row">
            <input class="toggle-input" type="checkbox" checked={startOnBoot} disabled={busy} onChange={(event) => setStartOnBoot(event.currentTarget.checked)} />
            <span>
              <strong>{START_WITH_HOST_TITLE}</strong>
              <small>{START_WITH_HOST_CREATE_DETAIL}</small>
            </span>
          </label>
          <label class="check-row">
            <input class="toggle-input" type="checkbox" checked={!loopback && listOnBrowser} disabled={busy || loopback} onChange={(event) => setListOnBrowser(event.currentTarget.checked)} />
            <span>
              <strong>Show on the Palworld community list</strong>
              <small>Advertises the server in the in-game community server browser. Players can still join by direct IP when this is off.</small>
            </span>
          </label>
          <AccessField kind={"palworld"} canManageNetwork={canManageNetwork} value={access ?? "private"} disabled={busy} onChange={setAccess} />
          <ServerFault
            message={error ?? (job?.error ?? null)}
            csrfToken={csrfToken}
            servers={servers}
            canManageNetwork={canManageNetwork}
            onSessionExpired={onSessionExpired}
          />
          <div class="dialog-actions">
            <button class="button button--quiet" type="button" disabled={busy} onClick={onClose}>Cancel</button>
            <button class="button button--primary" type="button" disabled={busy || name.trim().length === 0} onClick={() => void submit()}>{submitting ? "Starting…" : "Create Palworld server"}</button>
          </div>
        </>
      )}
    </Dialog>
  );
}

export function CreateManagedGameDialog({
  info,
  csrfToken,
  servers,
  canManageNetwork,
  logicalCores,
  onClose,
  onComplete,
  onSessionExpired,
}: {
  info: ReturnType<typeof managedGameInfo>;
  csrfToken: string;
  servers: ManagedServer[];
  canManageNetwork: boolean;
  logicalCores: number;
  onClose: () => void;
  onComplete: () => Promise<void>;
  onSessionExpired: () => void;
}) {
  const [name, setName] = useState("");
  const [memory, setMemory] = useState(info.memory.default);
  const [cpuMillis, setCpuMillis] = useState(0);
  const [players, setPlayers] = useState(info.players.default);
  const [serverPassword, setServerPassword] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [clusterToken, setClusterToken] = useState("");
  const [caves, setCaves] = useState(false);
  const [worldSeed, setWorldSeed] = useState("");
  const [worldSize, setWorldSize] = useState(3_500);
  const [worldName, setWorldName] = useState("");
  const [wineAcknowledged, setWineAcknowledged] = useState(false);
  const [portMode, setPortMode] = useState<"automatic" | "manual">("automatic");
  const [gamePort, setGamePort] = useState(info.defaultGamePort);
  const [queryPort, setQueryPort] = useState(info.defaultGamePort + 1);
  const [startOnBoot, setStartOnBoot] = useState(true);
  const [listOnBrowser, setListOnBrowser] = useState(true);
  const [access, setAccess] = useState<Access | null>(null);
  const loopback = access === "loopback";
  const [job, setJob] = useState<BrokerJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [portPolicy, setPortPolicy] = useState<GamePortPolicy | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void getManagedGamePortPolicy(info.id, csrfToken, controller.signal)
      .then((policy) => {
        setPortPolicy(policy);
        if (policy.nextAvailablePort !== null) {
          setGamePort(policy.nextAvailablePort);
          setQueryPort(policy.nextAvailablePort + 1);
        }
        setAccess(current => current ?? (canManageNetwork && policy.autoForwardOnCreate ? "public" : "private"));
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        if (isSessionError(requestError)) onSessionExpired();
        else setError(describeError(requestError));
      });
    return () => controller.abort();
  }, [canManageNetwork, csrfToken, info.id, onSessionExpired]);

  const polling = useJobPolling({
    job,
    csrfToken,
    onJob: setJob,
    onComplete,
    onSessionExpired,
  });

  const submit = async (): Promise<void> => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const payload: ManagedGameCreateInput = {
        name: name.trim(),
        memory_mb: memory,
        max_players: players,
        start_on_boot: startOnBoot,
        network_exposure: access ?? "private",
        list_on_browser: !loopback && (!info.listOnBrowser || listOnBrowser),
        ...cpuMillisFields(cpuMillis),
      };
      if (portMode === "manual") {
        payload.game_port = gamePort;
        if (info.manualQueryPort) payload.query_port = queryPort;
      }
      if (info.serverPassword && serverPassword.trim().length > 0) {
        payload.server_password = serverPassword.trim();
      }
      if (info.adminPassword && adminPassword.trim().length > 0) {
        payload.admin_password = adminPassword.trim();
      }
      if (info.clusterToken && clusterToken.trim().length > 0) {
        payload.cluster_token = clusterToken.trim();
      }
      if (info.caves && caves) payload.caves = true;
      if (info.worldSeed && worldSeed.trim().length > 0) {
        payload.world_seed = Number(worldSeed);
      }
      if (info.worldSize) payload.world_size = worldSize;
      if (info.worldName && worldName.trim().length > 0) {
        payload.world_name = worldName.trim();
      }
      if (info.wineNotice) payload.wine_runtime_acknowledged = wineAcknowledged;
      const result = await createManagedGameServer(info.id, payload, csrfToken);
      setJob({
        id: result.jobId,
        kind: `${info.id}_create`,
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
      setSubmitting(false);
    }
  };

  const installing = job !== null && (job.status === "queued" || job.status === "running");
  const busy = submitting || installing;
  const portCount = 1 + info.extraPorts + (info.caves && caves ? 1 : 0);
  return (
    <Dialog
      title={
        job === null || job.status === "failed"
          ? `New ${info.label} server`
          : job.status === "complete"
            ? "Server ready"
            : `Installing ${info.label}`
      }
      onClose={() => !installing && onClose()}
      wide
    >
      {job !== null && job.status !== "failed" ? (
        <NativeCreateJobView
          game={info.label}
          job={job}
          polling={polling}
          csrfToken={csrfToken}
          servers={servers}
          canManageNetwork={canManageNetwork}
          onClose={onClose}
          onSessionExpired={onSessionExpired}
        />
      ) : (
        <>
          <p class="dialog-intro">{info.intro}</p>
          {info.wineNotice && (
            <section class="imported-notice">
              <Icon name="info" />
              <div>
                <strong>Runs the Windows server under Wine</strong>
                <p>
                  Sons of the Forest only ships a Windows dedicated server. Helix runs it under an
                  isolated Wine runtime in its container, so first start takes longer and the server
                  needs the extra memory headroom.
                </p>
              </div>
            </section>
          )}
          <div class="form-grid">
            <label class="field field--wide">
              <span>Server name</span>
              <input value={name} disabled={busy} onInput={(event) => setName(event.currentTarget.value)} maxlength={80} />
            </label>
            <label class="field">
              <span>Memory</span>
              <MemoryInput value={memory} min={info.memory.min} max={info.memory.max} disabled={busy} onChange={setMemory} />
            </label>
            <CpuCapField value={cpuMillis} onChange={setCpuMillis} logicalCores={logicalCores} disabled={busy} />
            <label class="field">
              <span>Player limit</span>
              <input type="number" min={info.players.min} max={info.players.max} value={players} disabled={busy} onInput={(event) => setPlayers(Number(event.currentTarget.value))} />
            </label>
            {info.serverPassword && (
              <label class="field field--wide">
                <span>Join password</span>
                <input type="password" value={serverPassword} disabled={busy} placeholder="Optional" autocomplete="new-password" onInput={(event) => setServerPassword(event.currentTarget.value)} />
              </label>
            )}
            {info.adminPassword && (
              <label class="field field--wide">
                <span>Admin password</span>
                <input type="password" value={adminPassword} disabled={busy} placeholder="Blank: Helix generates one" autocomplete="new-password" onInput={(event) => setAdminPassword(event.currentTarget.value)} />
              </label>
            )}
            {info.clusterToken && (
              <label class="field field--wide">
                <span>Klei cluster token</span>
                <input type="password" value={clusterToken} disabled={busy} placeholder="Optional — required for public listing" autocomplete="off" onInput={(event) => setClusterToken(event.currentTarget.value)} />
              </label>
            )}
            {info.worldName && (
              <label class="field">
                <span>World name</span>
                <input value={worldName} disabled={busy} placeholder="Helix" maxlength={64} onInput={(event) => setWorldName(event.currentTarget.value)} />
              </label>
            )}
            {info.worldSeed && (
              <label class="field">
                <span>World seed</span>
                <input type="number" min={0} value={worldSeed} disabled={busy} placeholder="Random" onInput={(event) => setWorldSeed(event.currentTarget.value)} />
              </label>
            )}
            {info.worldSize && (
              <label class="field">
                <span>World size</span>
                <input type="number" min={1000} max={6000} step={100} value={worldSize} disabled={busy} onInput={(event) => setWorldSize(Number(event.currentTarget.value))} />
              </label>
            )}
            <label class="field field--wide">
              <span>Ports</span>
              <select value={portMode} disabled={busy} onChange={(event) => setPortMode(event.currentTarget.value as "automatic" | "manual")}>
                <option value="automatic">Automatic from the {info.label} pool{portPolicy?.nextAvailablePort ? ` (next ${portPolicy.nextAvailablePort})` : ""}</option>
                <option value="manual">Specific ports</option>
              </select>
              <small>
                {info.extraPorts === 0 && !info.caves
                  ? "This game uses a single port."
                  : `Helix reserves ${portCount} consecutive port${portCount === 1 ? "" : "s"} starting at the game port.`}
              </small>
            </label>
            {portMode === "manual" && (
              <>
                <label class="field">
                  <span>Game port</span>
                  <input type="number" min={1024} max={65535} value={gamePort} disabled={busy} onInput={(event) => setGamePort(Number(event.currentTarget.value))} />
                </label>
                {info.manualQueryPort && (
                  <label class="field">
                    <span>{info.queryPortLabel}</span>
                    <input type="number" min={1024} max={65535} value={queryPort} disabled={busy} onInput={(event) => setQueryPort(Number(event.currentTarget.value))} />
                  </label>
                )}
              </>
            )}
          </div>
          {info.caves && (
            <label class="check-row">
              <input class="toggle-input" type="checkbox" checked={caves} disabled={busy} onChange={(event) => setCaves(event.currentTarget.checked)} />
              <span>
                <strong>Include the Caves shard</strong>
                <small>Runs the caves world as a second shard on the next port. Migrated clusters with a Caves folder enable this automatically.</small>
              </span>
            </label>
          )}
          <label class="check-row">
            <input class="toggle-input" type="checkbox" checked={startOnBoot} disabled={busy} onChange={(event) => setStartOnBoot(event.currentTarget.checked)} />
            <span>
              <strong>{START_WITH_HOST_TITLE}</strong>
              <small>{START_WITH_HOST_CREATE_DETAIL}</small>
            </span>
          </label>
          {info.listOnBrowser && (
            <label class="check-row">
              <input class="toggle-input" type="checkbox" checked={!loopback && listOnBrowser} disabled={busy || loopback} onChange={(event) => setListOnBrowser(event.currentTarget.checked)} />
              <span>
                <strong>Show on the {info.label} server list</strong>
                <small>Advertises the server in the public or community server browser. Players can still join by direct IP when this is off.</small>
              </span>
            </label>
          )}
          {info.wineNotice && (
            <label class="check-row">
              <input class="toggle-input" type="checkbox" checked={wineAcknowledged} disabled={busy} onChange={(event) => setWineAcknowledged(event.currentTarget.checked)} />
              <span>
                <strong>I understand this runs under Wine</strong>
                <small>The isolated Wine runtime adds startup time and some overhead. Native Windows-only features still work.</small>
              </span>
            </label>
          )}
          <AccessField kind={info.id} canManageNetwork={canManageNetwork} value={access ?? "private"} disabled={busy} onChange={setAccess} />
          <ServerFault
            message={error ?? (job?.error ?? null)}
            csrfToken={csrfToken}
            servers={servers}
            canManageNetwork={canManageNetwork}
            onSessionExpired={onSessionExpired}
          />
          <div class="dialog-actions">
            <button class="button button--quiet" type="button" disabled={busy} onClick={onClose}>Cancel</button>
            <button
              class="button button--primary"
              type="button"
              disabled={busy || name.trim().length === 0 || (info.wineNotice && !wineAcknowledged)}
              onClick={() => void submit()}
            >
              {submitting ? "Starting…" : `Create ${info.label} server`}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}

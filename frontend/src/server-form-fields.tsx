import { ApiError } from "./api";
import { isManagedGameKind, type ManagedGameKind, type ManagedServer } from "./control-api";
import { InlineError } from "./dashboard-ui";
import { managedGameInfo } from "./managed-games";
import { Icon } from "./icons";
import { type InstallableMinecraftSoftware } from "./server-manager-api";

export function levelSeedError(seed: string): string | null {
  if (!seed) return null;
  if (seed.length > 64 || seed !== seed.trim() || /[^ -~]|\\/u.test(seed)) {
    return "Use up to 64 printable ASCII characters without backslashes or surrounding spaces.";
  }
  if (/^[+-]?[0-9]+$/u.test(seed)) {
    const value = BigInt(seed);
    if (BigInt.asIntN(64, value) !== value) return "Numeric seeds must fit a signed 64-bit integer.";
  }
  return null;
}

export function publicAccessCopy(
  kind: NativeGameKind | "pumpkin", canManageNetwork: boolean,
): { title: string; detail: string } {
  const noun = isManagedGameKind(kind)
    ? managedGameInfo(kind).portNoun
    : kind === "pumpkin"
      ? "the Java TCP port and separate Bedrock TCP/UDP port"
      : kind === "valheim" || kind === "vrising" || kind === "palworld"
        ? "UDP game ports"
        : "the TCP game port";
  return {
    title: "Prepare host firewall",
    detail: canManageNetwork
      ? `Allow ${noun} when UFW is active. Helix will show the forwarding details for your router; it will not change router settings or enable UFW.`
      : "Requires network.firewall.write permission. You can still create the server and manage host rules in Network.",
  };
}

export type NativeGameKind =
  | "minecraft"
  | "vrising"
  | "valheim"
  | "terraria"
  | "palworld"
  | ManagedGameKind;

export function migrateResultLines(result: unknown, sourceStartsOnBoot: boolean): string[] {
  const record = result !== null && typeof result === "object" ? (result as Record<string, unknown>) : {};
  const lines: string[] = [];
  if (typeof record.game_port === "number") {
    lines.push(
      record.port_allocated_automatically === true
        ? `Running on port ${record.game_port}. This is a new port, so update router forwarding and tell players the new address.`
        : `Running on port ${record.game_port}, the same address players used before.`,
    );
  }
  const ports = (key: string) =>
    Array.isArray(record[key])
      ? (record[key] as Array<Record<string, unknown>>).filter((entry) => typeof entry?.port === "number")
      : [];
  const opened = ports("extra_ports");
  if (opened.length > 0) {
    lines.push(`Also opened: ${opened.map((entry) => `${typeof entry.label === "string" && entry.label ? entry.label : "Port"} ${entry.port}`).join(", ")}.`);
  }
  for (const entry of ports("extra_ports_skipped")) {
    lines.push(`Not opened: ${typeof entry.label === "string" && entry.label ? entry.label : "Port"} ${entry.port}${typeof entry.reason === "string" ? ` (${entry.reason})` : ""}. Add it later from Overview → Ports.`);
  }
  lines.push(
    sourceStartsOnBoot
      ? "In AMP, turn off autostart for the old instance and leave it stopped so it does not take these ports back."
      : "Leave the old AMP instance stopped so it does not take these ports back.",
  );
  return lines;
}

export function isNativeMinecraft(software: string): boolean {
  return /^(?:pumpkin|calcite)$/iu.test(software.trim());
}

export function formatMemoryGiB(memoryMb: number): string {
  const gib = memoryMb / 1024;
  if (Number.isInteger(gib)) return `${gib} GiB`;
  return gib >= 1 ? `${Number(gib.toFixed(1))} GiB` : `${memoryMb} MiB`;
}

export function recommendedModpackMemoryMb(
  loaders: string[],
  availableMemoryBytes: number | null,
): number {
  const normalizedLoaders = loaders.map((loader) => loader.trim().toLowerCase());
  const desired = normalizedLoaders.some(
    (loader) => loader === "forge" || loader === "neoforge",
  )
    ? 8_192
    : 6_144;
  if (
    availableMemoryBytes === null ||
    !Number.isFinite(availableMemoryBytes) ||
    availableMemoryBytes <= 0
  ) {
    return desired;
  }
  const availableMb = Math.floor(availableMemoryBytes / (1024 * 1024));
  const safeLimit = availableMb - 4_096;
  return [8_192, 6_144, 4_096].find(
    (candidate) => candidate <= desired && candidate <= safeLimit,
  ) ?? 4_096;
}

export function memoryBoundsForKind(
  kind: NativeGameKind,
): { min: number; max: number } {
  switch (kind) {
    case "vrising":
      return { min: 2_048, max: 24_576 };
    case "valheim":
      return { min: 1_024, max: 16_384 };
    case "terraria":
      return { min: 512, max: 8_192 };
    case "palworld":
      return { min: 4_096, max: 32_768 };
    case "minecraft":
      return { min: 1_024, max: 65_536 };
    default:
      return managedGameInfo(kind).memory;
  }
}

export function ServerFault({
  message,
  csrfToken,
  servers,
  canManageNetwork,
  onSessionExpired,
}: {
  message: string | null;
  csrfToken: string;
  servers: ManagedServer[];
  canManageNetwork: boolean;
  onSessionExpired: () => void;
}) {
  if (message === null) return null;
  const claim = parseAmpPortClaim(message);
  if (claim === null) return <InlineError message={message} />;
  return (
    <AmpPortClaimHelp
      message={message}
      claim={claim}
      csrfToken={csrfToken}
      servers={servers}
      canManageNetwork={canManageNetwork}
      onSessionExpired={onSessionExpired}
    />
  );
}

function AmpPortClaimHelp({ message, claim, servers }: {
  message: string; claim: { port: number; leftover: boolean }; servers: ManagedServer[];
  csrfToken: string; canManageNetwork: boolean; onSessionExpired: () => void;
}) {
  const panelUrl = ampHelpPanelUrl(message, servers, globalThis.location?.hostname ?? "");
  return <div class="amp-port-help" role="alert"><Icon name="warning" size={15} /><div>
    <strong>{claim.leftover ? "Check the rule in your router" : `AMP already uses port ${claim.port}`}</strong>
    <p>{claim.leftover ? `Review port ${claim.port} in your router's forwarding settings. Helix does not change router rules or AMP files.` : message}</p>
    {panelUrl !== null && <a class="button button--quiet" href={panelUrl} target="_blank" rel="noreferrer">Open AMP</a>}
  </div></div>;
}

export function ampHelpPanelUrl(
  message: string,
  servers: ManagedServer[],
  hostname: string,
): string | null {
  const named = servers.find((server) => {
    if (server.manager !== "amp_import") return false;
    return (
      (server.instanceName.length > 0 && message.includes(server.instanceName))
      || (server.name.length > 0 && message.includes(server.name))
    );
  });
  if (named !== undefined) {
    const url = importedServerPanelUrl(named, hostname);
    if (url !== null) return url;
  }
  for (const server of servers) {
    const url = importedServerPanelUrl(server, hostname);
    if (url !== null) return url.replace(/\/instances\/[0-9a-f]+$/iu, "");
  }
  return null;
}

export function importedServerPanelUrl(
  server: ManagedServer,
  hostname: string,
): string | null {
  if (
    server.manager !== "amp_import" ||
    !Number.isInteger(server.managerPanelPort) ||
    server.managerPanelPort < 1 ||
    server.managerPanelPort > 65_535
  )
    return null;
  const match = /^amp:([0-9a-f]{8})(?:-[0-9a-f-]+)?$/iu.exec(server.id);
  if (
    match === null ||
    hostname.length === 0 ||
    hostname.length > 253 ||
    /[\s/?#@\\]/u.test(hostname)
  )
    return null;
  const address =
    hostname.includes(":") && !hostname.startsWith("[")
      ? `[${hostname}]`
      : hostname;
  return `http://${address}:${server.managerPanelPort}/instances/${match[1]?.toLowerCase()}`;
}

export function parseAmpPortClaim(message: string): { port: number; leftover: boolean } | null {
  const leftover = /^Leftover AMP router mapping on port (\d+)\b/u.exec(message);
  if (leftover) {
    const port = Number(leftover[1]);
    if (Number.isInteger(port) && port >= 1 && port <= 65_535) return { port, leftover: true };
  }
  const live = /^AMP already has port (\d+) claimed/u.exec(message);
  if (live) {
    const port = Number(live[1]);
    if (Number.isInteger(port) && port >= 1 && port <= 65_535) return { port, leftover: false };
  }
  return null;
}

export const minecraftCreateSoftwareOptions: ReadonlyArray<{
  id: InstallableMinecraftSoftware;
  name: string;
  detail: string;
}> = [
  { id: "paper", name: "Paper", detail: "Fast, plugin-ready, best default" },
  { id: "calcite", name: "Calcite", detail: "Calx · Java Edition 26.4 · no JVM" },
  { id: "pumpkin", name: "Pumpkin", detail: "Native Rust · no Java · Java and Bedrock clients" },
  { id: "purpur", name: "Purpur", detail: "Paper with deeper gameplay tuning" },
  {
    id: "folia",
    name: "Folia",
    detail: "Region-threaded Paper for compatible high-concurrency worlds",
  },
  {
    id: "leaves",
    name: "Leaves",
    detail: "Paper-compatible fork with extra world and gameplay controls",
  },
  {
    id: "fabric",
    name: "Fabric",
    detail: "Lightweight mod loader for Fabric server mods",
  },
  {
    id: "neoforge",
    name: "NeoForge",
    detail: "Modern Forge-family loader for current modpacks",
  },
  {
    id: "forge",
    name: "Forge",
    detail: "Classic mod loader for 1.17+ dedicated servers",
  },
  {
    id: "quilt",
    name: "Quilt",
    detail: "Fabric-derived loader with its own mod ecosystem",
  },
  {
    id: "pufferfish",
    name: "Pufferfish",
    detail: "Paper-based performance fork from the Pufferfish CI",
  },
  { id: "vanilla", name: "Vanilla", detail: "Official Mojang server" },
];

export function modpackLoaderName(loader: string): string {
  const normalized = loader.trim().toLowerCase();
  if (normalized === "neoforge") return "NeoForge";
  if (normalized === "forge") return "Forge";
  if (normalized === "quilt") return "Quilt";
  if (normalized === "fabric") return "Fabric";
  return loader.trim() || "Minecraft loader";
}

export function modpackCatalogName(provider: "modrinth" | "curseforge"): string {
  return provider === "curseforge" ? "CurseForge" : "Modrinth";
}

export function isSessionError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 401 || error.code === "csrf_rejected")
  );
}

export function describeError(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "Helix could not complete that request.";
}

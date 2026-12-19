// Match bounded, recognizable signatures. Only fixed evidence labels, numeric
// positions and narrowly validated mod IDs ever leave the analysis worker.
const rules = {
  'host-memory': ['Failure', 'The container ran out of memory', 'Docker recorded an out-of-memory kill',
    'Check the memory limit and leave room above the Java heap for native memory. Compare memory growth with player count before raising limits.'],
  heap: ['Failure', 'Java exhausted its heap', 'OutOfMemoryError · heap or GC limit',
    'Check heap usage under normal load. Reduce simulation distance or the most recent memory-heavy additions. Keep headroom inside the container limit.'],
  native: ['Failure', 'Java could not allocate memory', 'OutOfMemoryError',
    'Check process, native memory and thread limits as well as the heap. Increasing the heap can leave less memory for threads and direct buffers.'],
  disk: ['Failure', 'Storage is full', 'No space left or quota exceeded',
    'Check free space and inodes on the game and backup drives. Free space safely and verify a recovery copy before restarting.'],
  client: ['Failure', 'Client code loaded on a server', 'Dedicated server rejected a client class',
    'Use the matching publisher server pack first. Check the named mod and its dependencies against that pack. Test changes with Smart Import on a stopped server.'],
  dependency: ['Failure', 'Required dependency mismatch', 'Loader reported an unmet requirement',
    'Check the versions on the indicated line. Match Minecraft, the loader and each required mod to the same pack release. Prefer the publisher’s server files.'],
  incompatible: ['Failure', 'Incompatible mods', 'Loader reported a conflict',
    'Check the conflicting pair against the same game and loader release. Use the publisher’s compatible build or test with one optional mod removed from a copy.'],
  duplicate: ['Failure', 'Duplicate mods', 'Loader found a duplicate mod ID',
    'Check the mods folder for two versions of one mod. Back up before moving an obsolete JAR out of the folder and check dependent mods.'],
  java: ['Failure', 'Java version mismatch', 'UnsupportedClassVersionError or unsupported class version',
    'Compare the runtime with the Java version required by the game, loader and mods. Use builds targeting the same runtime.'],
  archive: ['Failure', 'Unreadable archive', 'Invalid ZIP structure or corrupt JAR',
    'Find the archive named near this line. Verify its size and checksum and download a replacement from the original publisher.'],
  port: ['Failure', 'Server port unavailable', 'Bind failure',
    'Check the address and port against other running servers. Resolve the conflict before starting again.'],
  lock: ['Failure', 'World already in use', 'World session lock failed',
    'Check for a second process using this world. Stop the duplicate cleanly before opening the world again. Never delete a lock while a server may be using it.'],
  eula: ['Failure', 'Minecraft agreement required', 'EULA acceptance required',
    'Review the Minecraft EULA and confirm it yourself if you agree before trying to start this server.'],
  datapack: ['Failure', 'Data packs failed to load', 'World data pack load failure',
    'Check the recently changed data packs and their required Minecraft versions. Test changes on a backup before loading the real world.'],
  watchdog: ['Failure', 'A server tick stalled', 'Server watchdog or single tick timeout',
    'Inspect the server thread in the watchdog report for repeated mod, world or disk calls. Profile a test world before changing timeouts.'],
  permissions: ['Review', 'A file operation was denied', 'Access denied or read-only filesystem',
    'Check the path and ownership in Files. During a Smart Import trial, a mod may be writing to a protected location. Keep the protection enabled.'],
  mixin: ['Review', 'Mod integration failed', 'Mixin application or injection failed',
    'Check the mod supplying the mixin and any mods changing the same feature. Verify the game, mod and loader builds before changing anything.'],
  linkage: ['Review', 'Missing or incompatible code', 'Missing class, field or method',
    'Inspect the first caused-by section for the missing symbol. Look for a missing dependency or two incompatible builds. A class name alone cannot identify the faulty mod.'],
  network: ['Review', 'A host name did not resolve', 'UnknownHostException',
    'Check whether this was an offline trial. Otherwise, check DNS and the download provider before retrying.'],
  lag: ['Performance', 'The server fell behind', 'Can’t keep up warning',
    'A single warning during startup can be temporary. If it repeats, compare tick time, CPU, player count and disk activity. Test a lower simulation distance on a copy.'],
} as const;

export type Signal = keyof typeof rules;
export interface Finding {
  code: Signal;
  kind: 'Failure' | 'Review' | 'Performance';
  title: string;
  evidence: string;
  advice: string;
  mods: string[];
  versions: string | null;
  line: number | null;
  occurrences: number;
}

export interface CrashScan {
  lines: number;
  limited: boolean;
  findings: Finding[];
}

export const REPORT_LIMIT = 1024 * 1024;
const MAX_LINES = 10000;
const MAX_LINE = 2048;
const MAX_FINDINGS = 16;

function modId(id: string | undefined) {
  return id && /^[a-z][a-z0-9_-]{1,63}$/iu.test(id) ? id : null;
}

// Show only the dependency range and installed version. Free-form loader
// messages can contain paths, account details, or untrusted chat.
function versions(line: string) {
  const range = /\bExpected range:\s*'([\d.,()[\] *-]{1,48})'/iu.exec(line)?.[1]
    ?? /\b(?:requires|depends on) ((?:version )?[\d.*]+(?: or (?:later|earlier))?) of /iu.exec(line)?.[1]
    ?? /\brequires [\w-]+ ([\d.]+(?: or (?:above|below))?)(?:\s|$)/iu.exec(line)?.[1];
  const present = /(?:Actual version:|wrong version is present:)\s*'?([\d.]{1,32})(?:'|!|\s|$)/iu.exec(line)?.[1];
  const missing = /(?:which is missing!|Actual version:\s*'\[MISSING\]'|is not installed)/iu.test(line);
  const fields = [];
  if (range && range.length <= 48 && /\d/u.test(range)) fields.push('Requires ' + range);
  if (missing) fields.push('Missing');
  else if (present) fields.push('Installed ' + present);
  return fields.length ? fields.join(' · ') : null;
}

function matchLine(line: string, previous: string): [Signal, ...Array<string | undefined>] | null {
  if (/No space left on device|disk quota exceeded/iu.test(line)) return ['disk'];
  if (/OutOfMemoryError/iu.test(line)) {
    return [/Java heap space|GC overhead limit exceeded/iu.test(line) ? 'heap' : 'native'];
  }
  if (/invalid dist DEDICATED_SERVER|Cannot load class [\w.$/]+ in environment type SERVER|(?:NoClassDefFoundError|ClassNotFoundException): net[./]minecraft[./]client[./]/iu.test(line)) {
    const culprit = /\(([\w-]+)\) has failed to load correctly/iu;
    const id = culprit.exec(line)?.[1] ?? culprit.exec(previous)?.[1];
    return ['client', id];
  }
  // Fabric reports human names followed by parenthesized IDs. Forge and
  // NeoForge also emit structured dependency lines containing two quoted IDs.
  const fabric = /\bMod '[^']{1,128}' \(([\w-]+)\) .{1,128}? (requires|depends on|is incompatible with|breaks) (.{1,512})/iu.exec(line);
  if (fabric) {
    const target = /'[^']{1,128}' \(([\w-]+)\)/u.exec(fabric[3]!)?.[1];
    return [/incompatible|breaks/iu.test(fabric[2]!) ? 'incompatible' : 'dependency', fabric[1], target];
  }
  const forge = /Mod ID:\s*'([\w-]+)',\s*Requested by:\s*'([\w-]+)'/iu.exec(line);
  if (forge && /Expected range|Actual version/iu.test(line)) return ['dependency', forge[2], forge[1]];
  const requires = /\bMod\s+['"]?([\w-]+)['"]?\s+requires\s+['"]?([\w-]+)\b/iu.exec(line);
  if (requires && !/^(?:version|a|the|any|an)$/iu.test(requires[2]!)) return ['dependency', requires[1], requires[2]];
  if (/Missing (?:or unsupported )?mandatory dependencies|missing required mods/iu.test(line)) return ['dependency'];
  if (/Incompatible mods (?:found|set)|ModResolutionException: .{0,100}incompatible/iu.test(line)) return ['incompatible'];
  if (/DuplicateMods?FoundException|found duplicate mods|duplicate mod(?:s)? (?:detected|found|id)/iu.test(line)) {
    return ['duplicate', /duplicate mod id[:= ]+['"]?([\w-]+)/iu.exec(line)?.[1]];
  }
  if (/UnsupportedClassVersionError|Unsupported class file major version/iu.test(line)) return ['java'];
  if (/zip END header not found|invalid (?:CEN|LOC) header|invalid or corrupt jarfile|zip file is empty/iu.test(line)) return ['archive'];
  if (/FAILED TO BIND TO PORT|BindException: (?:Address already in use|Cannot assign requested address)/iu.test(line)) return ['port'];
  if (/session\.lock: already locked|already locked \(possibly by other Minecraft instance|Failed to check session lock/iu.test(line)) return ['lock'];
  if (/You need to agree to the EULA/iu.test(line)) return ['eula'];
  if (/Failed to load datapacks|Failed to load data packs/iu.test(line)) return ['datapack'];
  if (/A single server tick took|Description: Watching Server|ServerHangWatchdog detected/iu.test(line)) return ['watchdog'];
  if (/AccessDeniedException|Permission denied|Read-only file system/iu.test(line)) return ['permissions'];
  if (/MixinApplyError|InjectionError|Mixin .{0,140}(?:apply failed|failed injection check)|Critical injection failure/iu.test(line)) {
    return ['mixin', /from mod ([\w-]{2,64})\b/iu.exec(line)?.[1]];
  }
  if (/NoClassDefFoundError|NoSuchMethodError|NoSuchFieldError|ClassNotFoundException/iu.test(line)) return ['linkage'];
  if (/UnknownHostException/iu.test(line)) return ['network'];
  if (/Can['’]t keep up! Is the server overloaded/iu.test(line)) return ['lag'];
  return null;
}

function normalize(line: string) {
  if (line.length > MAX_LINE) return '';
  // eslint-disable-next-line no-control-regex -- remove ANSI SGR codes before matching loader output
  const clean = line.replace(/\u001b\[[0-9;]{0,64}m|§[0-9a-fklmnor]/giu, '');
  if (/<[^>\r\n]{1,64}> |(?:^|\s)\[CHAT\]|issued server command:|\[helix \d+\] [<>]|(?:authorization|password|bearer|token|secret|api[-_]?key)\b\s*[:= ]/iu.test(clean)) return '';
  return clean;
}

export function analyzeCrash(text: string, oomKilled = false): CrashScan {
  if (text.length > REPORT_LIMIT || new TextEncoder().encode(text).length > REPORT_LIMIT) {
    throw new Error('Report is larger than 1 MiB.');
  }
  if (text.includes('\0')) throw new Error('A plain text report is required.');
  const raw = text.split(/\r\n?|\n/u, MAX_LINES + 1);
  const count = Math.min(raw.length, MAX_LINES);
  let limited = raw.length > MAX_LINES;
  const found = new Map<string, Finding>();
  function add(code: Signal, line: number | null, ids: Array<string | undefined>, details: string | null = null) {
    const mods = ids.map(modId).filter((id): id is string => id !== null);
    const key = [code, ...mods].join(':');
    const existing = found.get(key);
    if (existing) {
      existing.occurrences++;
      return;
    }
    const [kind, title, evidence, advice] = rules[code];
    found.set(key, { code, kind, title, evidence, advice, mods, versions: details, line, occurrences: 1 });
  }
  if (oomKilled) add('host-memory', null, []);
  let previous = '';
  for (let index = 0; index < count; index++) {
    const source = raw[index]!;
    if (source.length > MAX_LINE) limited = true;
    const line = normalize(source);
    const match = line && matchLine(line, previous);
    if (match) add(match[0], index + 1, match.slice(1), match[0] === 'dependency' ? versions(line) : null);
    previous = line;
  }
  const all = [...found.values()];
  const namedProblem = all.some(item => item.mods.length && (item.code === 'incompatible' || item.code === 'dependency'));
  const findings = all.filter(item => !namedProblem || item.mods.length || (item.code !== 'incompatible' && item.code !== 'dependency'));
  const order = { Failure: 0, Review: 1, Performance: 2 };
  findings.sort((a, b) => order[a.kind] - order[b.kind] || b.mods.length - a.mods.length);
  return { lines: text ? count : 0, limited: limited || findings.length > MAX_FINDINGS, findings: findings.slice(0, MAX_FINDINGS) };
}

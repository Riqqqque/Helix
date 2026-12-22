# Roadmap and Status

Helix keeps plans and evidence separate:

- [`PROGRESS.md`](https://github.com/Riqqqque/Helix/blob/main/PROGRESS.md) records
  what is implemented and how well it is verified.
- [`CHANGELOG.md`](https://github.com/Riqqqque/Helix/blob/main/CHANGELOG.md) and
  the [Releases](https://github.com/Riqqqque/Helix/releases) page list every
  change by version.
- [`NEXT.md`](https://github.com/Riqqqque/Helix/blob/main/NEXT.md) lists the next
  concrete validation work.
- [`ROADMAP.md`](https://github.com/Riqqqque/Helix/blob/main/ROADMAP.md) describes
  dependency order, not promises or dates.

## Where Helix is today

Helix is a private-LAN release: an authenticated dashboard, a typed Linux
broker, native game servers in Docker, storage and host tools, network and UFW
management, guarded package updates, Hooks, an optional non-root terminal,
installable Strands, scoped server API tokens, and a SHA-256-pinned updater.

Public-internet release remains blocked on supported-host lifecycle matrices,
an independent security review, recovery and fault drills, independently signed
artifacts, accessibility and mobile review, and broad game-version matrices.

## Changes in the 1.18.1 source

- Simulated player tests connect again. Before, every test stopped within
  seconds because the player client could not read its own files.
- If the player client itself stops, the error says so instead of pointing at
  the server's version, slots and whitelist.

## Changes in the 1.18.0 source

- Open Recovery to review Home history, export an encrypted copy or verify a
  game backup while the server runs.
- Use Crash Doctor to inspect Minecraft logs locally. Test a modpack update
  or boot a temporary clone in isolation before changing your server.
- Review recent sign-ins, host trends and local alerts. Pause an upload and
  resume it in the same tab.

## Changes in the 1.17.0 source

The [latest published release](https://github.com/Riqqqque/Helix/releases/latest) determines what
the standard installer fetches. The source tree can be ahead of that tag.
Check the installed version before relying on these features.

- The dashboard uses HTTPS on the existing private port.
  [Verify the certificate](https://github.com/Riqqqque/Helix/wiki/Installation-and-Configuration#verify-the-gateway-certificate)
  before signing in again or updating scripts.
- [Smart import](https://github.com/Riqqqque/Helix/wiki/Servers-and-Marketplace#smart-import)
  reviews client mods and configuration files for new and existing Minecraft servers.
- [Automation](https://github.com/Riqqqque/Helix/wiki/Automation-API) can create servers,
  retrieve pending creation results after job history rotates, and run bounded
  player simulations on temporary Java benchmarks with explicit permissions.
- Live console updates pause while you read older entries.

### Job progress in 1.16.1 and 1.16.2

- The modpack update dialog shows the current step, including recovery if
  the new version fails to start.
- The [bell menu](https://github.com/Riqqqque/Helix/wiki/Dashboard-and-Home#the-bell-menu)
  shows how long a job has run, when it reported progress and when the
  dashboard last heard from Helix.
- Backup jobs report the growing archive size and the verification step.
  The dialog explains that a stopped server stays stopped.

### Backup and recovery in 1.16.0

- [Modpack updates](https://github.com/Riqqqque/Helix/wiki/Servers-and-Marketplace#updating-a-modpack)
  check the target server and protect the safety backup while validating
  startup. Helix skips the client-only Euphoria Patcher mod in server packs.
- [Game backups](https://github.com/Riqqqque/Helix/wiki/Backups) can use
  Zstandard per server. Gzip remains the default. Check off-drive copies
  and recovery tools before switching.
- Minecraft world saving resumes before archive verification. Restore
  extracts files before stopping the game and keeps the original folder
  available for rollback.
- The [Python clients](https://github.com/Riqqqque/Helix/wiki/Backups#download-a-backup)
  can resume interrupted archive downloads and verify the finished file.

### Prism fixes in 1.15.1

- Switching servers keeps unsent commands and unsaved Minecraft settings
  with their original server.
- Console switches leave their labels visible. Narrow Home widgets keep
  editing controls within reach.
- Notifications disappear automatically. The
  [bell menu](https://github.com/Riqqqque/Helix/wiki/Dashboard-and-Home#the-bell-menu) shows job progress and results.

### Prism in 1.15.0

- [Quick switch](https://github.com/Riqqqque/Helix/wiki/Dashboard-and-Home#quick-switch)
  opens a page or game server by name.
- Home shows host readings above your widgets. You can expand a note or
  add a shortcut without entering layout mode.
- [Server cards](https://github.com/Riqqqque/Helix/wiki/Servers-and-Marketplace#reading-a-server-card)
  show recent CPU activity. Host and Storage use the same Prism layout as
  the rest of the dashboard.

### Upgrading from 1.13 or earlier

- [Calcite](https://github.com/Riqqqque/Helix/wiki/Calcite) adds the Calx server from
  [calcitemc.com](https://calcitemc.com/), pinned to `nightly-2026-12-17`
  for new Minecraft Java Edition 26.4 worlds and Modrinth data packs.
- [Home](https://github.com/Riqqqque/Helix/wiki/Dashboard-and-Home#how-preferences-sync) separates conflicting edits
  when space permits and offers an export when sync stalls.
- Game artwork ships with the dashboard. The [source list](https://github.com/Riqqqque/Helix/blob/main/docs/game-icons.md)
  identifies the artwork and its sources.
- [Development and Testing](https://github.com/Riqqqque/Helix/wiki/Development-and-Testing) lists the updated
  Rust and frontend toolchains.

## Release history

| Release | Highlights |
| --- | --- |
| 1.18.1 | Simulated player tests connect again |
| 1.18.0 | Recovery, Crash Doctor, isolated trials, activity and installer fixes |
| 1.17.0 | Private HTTPS, Smart import, server creation and benchmark automation |
| 1.16.2 | Accurate backup confirmations and readable progress counters |
| 1.16.1 | Modpack update steps, backup progress and the time since Helix last replied |
| 1.16.0 | Modpack update safeguards, per-server compression, staged restores and resumable downloads |
| 1.15.1 | Separate drafts per server, console and Home layout fixes, and timed notifications |
| 1.15.0 | Prism dashboard, Quick switch, Home summary, expanded notes and server CPU charts |
| 1.14.1 | [Updater fix](https://github.com/Riqqqque/Helix/wiki/Network-Host-and-Updates) for “No such image” during rollback preparation |
| 1.14.0 | Home recovery, bundled game icons and Calcite support |
| 1.13.0 | Player analytics for Minecraft servers |
| 1.12.0 | Custom Java flags and single add or remove port operations through the API |
| 1.11.2 | Stopping a Minecraft server that is still starting works |
| 1.11.1 | Every Fabric loader a pack pins installs, Forge modpacks before 1.17, NeoForge 1.20.1 |
| 1.11.0 | Your own copyable address per server, colored console, typed memory sizes, containers sized for many players, Minecraft up to 64 GiB |
| 1.10.2 | Marketplace installs can restart and verify the server, the installer refuses accidental downgrades, OpenAPI covers every route, security updates |
| 1.10.1 | `job_wait` works through the gateway, the installer adds pigz, the Python client waits and deploys, the wiki is rewritten |
| 1.10.0 | Backups without stopping Minecraft, faster and smaller backups, the backup trash empties itself, file changes staged while a server runs, one-call deploy with rollback, queued jobs, memory overcommit warning |
| 1.9.0 | [One-command installer](https://github.com/Riqqqque/Helix/wiki/Getting-Started) for headless servers, tested on fresh Ubuntu 22.04 and 24.04; fresh gateway builds fixed |
| 1.8.0 | Home layout editor rebuilt: drag anywhere, resize from the corner, tiles keep their size while editing |
| 1.7.2 | Copy buttons work over plain HTTP on a LAN |
| 1.7.1 | The broker keeps running when a configured storage folder was removed, such as after uninstalling AMP |
| 1.7.0 | [Copy a setup between servers](https://github.com/Riqqqque/Helix/wiki/Copying-Between-Servers) from the dashboard or API, with backup and automatic rollback |
| 1.6.0 | **View token** with password check and encrypted copies, **Full access** tokens, marketplace/network/removal permissions for tokens, dashboard preferences sync again |
| 1.5.2 | Ports added on the Ports card no longer disappear when the page refreshes |
| 1.5.1 | Tidier server copy dialog, rounded memory sizes, loose launcher JARs skipped |
| 1.5.0 | [Server imports](https://github.com/Riqqqque/Helix/wiki/Server-Migration) keep the Minecraft version, the port, and add-on ports; panel `server-ip` cleared |
| 1.4.0 | Ports that match each game and software, three-choice software updates, backup trash size and **Empty trash**, marketplace caching, GUI polish across every page |
| 1.3.0 | Extra container ports with presets for voice chat, web maps, and Geyser |
| 1.2.0 | [Hytale](https://github.com/Riqqqque/Helix/wiki/Hytale) servers with sign-in, CurseForge mods, and updates; a security and stability review |
| 1.1.1 | The in-app updater works on real hosts |
| 1.1.0 | Server API tokens with expiry and rotation, server file APIs and OpenAPI, safe Docker cleanup, Valheim, Pumpkin, runtime repair and version choice |
| 1.0.0 | First private-LAN release |

## Being considered next

These are ideas under consideration, not promises or dates:

- Incremental backups and quick backups of a single folder, such as one plugin.
- SHA-256 hashes in file listings and downloading a folder as one archive.
- Larger upload chunks and more than one upload per server at a time.
- A `patch_text` file action for small edits without resending a whole file.
- Helix-run maintenance jobs on the host, such as fixing permissions.
- Off-disk snapshots and server clones.

## What is intentionally not there

- Broad or unattended package upgrades and package rollback. Exact selected APT
  candidates can be applied after strict preflight and confirmation.
- Public exposure of the dashboard.
- A full client modpack copy. Modpack servers are a server-safe subset from
  Modrinth or CurseForge (CurseForge needs your own API key and a normal ISP
  exit on this host).
- Portable Wasm Strands, native sidecars, Strand signatures, or a Helix-operated
  store. Owners install UI-only Strands from a zip after reviewing the exact host
  calls they declare.

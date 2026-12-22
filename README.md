<p align="center">
  <img src="docs/assets/helix-mark.png" width="104" height="104" alt="Helix">
</p>

<h1 align="center">Helix</h1>

<p align="center">
  <strong>A private dashboard for your Linux server, storage and games.</strong><br>
  Check the host, run a game night and keep your notes and shortcuts in one place.
</p>

<p align="center">
  <a href="https://github.com/Riqqqque/Helix/releases/latest"><img alt="Latest published release" src="https://img.shields.io/github/v/release/Riqqqque/Helix?color=5277f5&amp;label=release"></a>
  <a href="https://github.com/Riqqqque/Helix/actions/workflows/ci.yml"><img alt="CI on main" src="https://github.com/Riqqqque/Helix/actions/workflows/ci.yml/badge.svg?branch=main&amp;event=push"></a>
  <a href="docs/SECURITY.md"><img alt="Private LAN" src="https://img.shields.io/badge/access-private%20LAN-547ad9"></a>
  <a href="LICENSE"><img alt="License AGPL-3.0-or-later" src="https://img.shields.io/badge/license-AGPL--3.0--or--later-704ed5"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#game-servers">Games</a> ·
  <a href="#backups-and-recovery">Backups</a> ·
  <a href="#automation">API</a> ·
  <a href="https://github.com/Riqqqque/Helix/wiki">Wiki</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

> [!CAUTION]
> The private gateway now uses HTTPS. Verify its certificate before signing
> in. Never forward the dashboard port to the internet. For remote access,
> use a [private VPN](https://github.com/Riqqqque/Helix/wiki/Getting-Started#using-helix-away-from-home).

## Start here

| I want to… | Open |
| --- | --- |
| Put shortcuts, notes and live graphs on my start page | [Home → Customize](https://github.com/Riqqqque/Helix/wiki/Dashboard-and-Home) |
| Find what filled a drive | [Storage → Analyze space](https://github.com/Riqqqque/Helix/wiki/Storage-and-Files) |
| Start a game server or bring one over from AMP or Pterodactyl | [Servers → New server](#game-servers) · [Migration guide](https://github.com/Riqqqque/Helix/wiki/Server-Migration) |
| Check service health, ports and Linux updates | [Overview, Network and Host](https://github.com/Riqqqque/Helix/wiki/Network-Host-and-Updates) |
| Connect services or open an optional non-root shell | [Hooks and Terminal](https://github.com/Riqqqque/Helix/wiki/Hooks-and-Terminal) |
| Recover a world or protect my dashboard | [Backups and recovery](#backups-and-recovery) |

## What’s new in 1.18.1

- Simulated player tests connect again. Before, every test stopped within
  seconds because the player client could not read its own files.
- If the player client itself stops, the error says so instead of pointing at
  the server's version, slots and whitelist.

## Previously in 1.18.0

- Open Recovery to review Home history, export an encrypted copy or verify a
  game backup while the server runs.
- Use Crash Doctor to inspect Minecraft logs locally. Test a modpack update
  or boot a temporary clone in isolation before changing your server.
- Review recent sign-ins, host trends and local alerts. Pause an upload and
  resume it in the same tab.

## Previously in 1.17.0

- **HTTPS on your existing port.** Before upgrading, save unfinished edits.
  [Verify the new certificate](https://github.com/Riqqqque/Helix/wiki/Installation-and-Configuration#verify-the-gateway-certificate)
  and sign in again. Switch scripts and bookmarks to `https://`.
- **[Smart import](https://github.com/Riqqqque/Helix/wiki/Servers-and-Marketplace#smart-import).**
  Review a Minecraft client folder or ZIP before creating a server or changing a
  stopped one. Helix checks the pack on a temporary world and backs up existing
  files before replacing them. Prefer a publisher server pack for tracked updates.
- **[Benchmark servers](https://github.com/Riqqqque/Helix/wiki/Automation-API#temporary-minecraft-benchmarks).**
  Test a fixed seed with local simulated players. Separate permissions control
  creation and load testing. Pending creation results survive job history rotation.
- **Dashboard and console.** Panels refresh independently. Load older console
  output without live updates moving your place, then choose **Jump to latest**.

### Backup progress in 1.16.2

Backup confirmations explain when a server stays stopped. Watch backup
and download sizes in KiB, MiB or GiB as the job progresses.

### Job progress in 1.16.1

Follow a [modpack update](https://github.com/Riqqqque/Helix/wiki/Servers-and-Marketplace#updating-a-modpack)
from download through backup and startup checks. See how long the job has
run, when progress last changed and when Helix last replied. After the
notification disappears, open the [bell menu](https://github.com/Riqqqque/Helix/wiki/Dashboard-and-Home#the-bell-menu)
to check the job or read its result.

### Backup and recovery in 1.16.0

[Modpack updates](https://github.com/Riqqqque/Helix/wiki/Servers-and-Marketplace#updating-a-modpack)
keep the safety backup protected while Helix checks startup. Helix also
skips the client-only Euphoria Patcher mod when preparing server packs.
Upgrading Helix leaves your installed game versions alone.

Choose [Zstandard or gzip](https://github.com/Riqqqque/Helix/wiki/Backups#compression-and-checks)
for each game server. Minecraft can resume saving while Helix checks the
archive. Restore unpacks the selected files before stopping the game, so a
broken archive can be caught while players are still connected.

Gzip remains the default. Before enabling Zstandard, check that your off-drive
copies include `.tar.zst` files and the matching private `.json` definitions.

### Prism dashboard

**Prism** gives Home, Servers, Storage and Host a new layout. Keep your
saved widgets, shortcuts, notes and colors.

- **Jump to a server.** Press **Ctrl+K** (**Cmd+K** on macOS) or open
  [Quick switch](https://github.com/Riqqqque/Helix/wiki/Dashboard-and-Home#quick-switch).
  Type a page or server name and select a result.
- **Check the host from Home.** See CPU, memory and root disk usage above
  your widgets. Add a shortcut or expand a note without opening the editor.
- **Compare game servers.** See recent CPU activity, memory use and player
  counts on each card when the readings are available.

The installer uses the [latest published release](https://github.com/Riqqqque/Helix/releases/latest).
See the [changelog](CHANGELOG.md) for earlier changes, including Home
recovery, the updater fix and [Calcite support](#calcite-nightly).

## Install

Use a 64-bit Linux host (x86-64 or ARM64) with systemd, a private IPv4 address
and sudo access. Allow about 10 GB of free disk space and 4 GB of RAM for the
first build, plus room for your games. Docker Engine and the Compose plugin
build Helix on the host. The installer can add them if needed.

From an SSH session, run the [installer](scripts/install.sh) on the server.

```bash
curl -fsSL https://raw.githubusercontent.com/Riqqqque/Helix/main/scripts/install.sh | sudo bash
```

1. Confirm the private address and the network allowed to open Helix. The
   dashboard uses port `3100` by default.
2. Wait for **Helix is running**. [Verify the gateway certificate](docs/CONTAINER-DEPLOYMENT.md#verify-the-gateway-certificate)
   and open the exact HTTPS address printed by the installer.
3. Use the one-time token within 15 minutes to create the owner account.
   Save the password in a password manager. There’s no password reset.

The installer checks downloaded release archives against the published
SHA-256 checksum. Release files do not carry an independent signature.

<details>
<summary><strong>Installation options and troubleshooting</strong></summary>

Pass options after `sudo bash -s --`. For example, to diagnose an existing
installation without starting an upgrade, run the health check.

```bash
curl -fsSL https://raw.githubusercontent.com/Riqqqque/Helix/main/scripts/install.sh | sudo bash -s -- --check
```

The check reports Docker, the broker, both containers and the dashboard
address. If the owner token expired before setup, replace `--check` with
`--new-token`.

| Option | Purpose |
| --- | --- |
| `--version vX.Y.Z` | Choose a published release |
| `--lan-ip`, `--cidr`, `--port` | Choose the bind address, allowed network and port |
| `--storage DIR` | Allow file management in an extra directory. Repeat for each directory |
| `--terminal-user USER` | Enable the terminal for an existing non-root user |

For other configurations, see [installation options](https://github.com/Riqqqque/Helix/wiki/Installation-and-Configuration),
[manual container deployment](docs/CONTAINER-DEPLOYMENT.md) and
[troubleshooting](https://github.com/Riqqqque/Helix/wiki/Troubleshooting-and-FAQ).

</details>

## Game servers

Choose **Servers → New server**, select the game and set memory and ports.
Each Helix-managed game runs in its own Docker container and keeps running
when you close the browser. Share the game’s address and port with players.
Keep the dashboard address private.

| Game | Setup notes |
| --- | --- |
| <img src="frontend/public/game-icons/minecraft.png" width="20" alt=""> Minecraft | Vanilla, Paper and forks, Fabric, Quilt, Forge, NeoForge, custom JARs, [Pumpkin](https://github.com/Riqqqque/Helix/wiki/Pumpkin) or [Calcite](#calcite-nightly) |
| <img src="frontend/public/game-icons/hytale.png" width="20" alt=""> [Hytale](https://github.com/Riqqqque/Helix/wiki/Hytale) | Official dedicated server with device sign-in |
| <img src="frontend/public/game-icons/valheim.jpg" width="20" alt=""> [Valheim](https://github.com/Riqqqque/Helix/wiki/Valheim) | Dedicated server with Thunderstore mods |
| <img src="frontend/public/game-icons/vrising.jpg" width="20" alt=""> V Rising | Windows server under Wine, with separate game and query ports |
| <img src="frontend/public/game-icons/terraria.jpg" width="20" alt=""> Terraria | Vanilla or tModLoader |
| <img src="frontend/public/game-icons/palworld.jpg" width="20" alt=""> Palworld | Steam dedicated server with community listing |
| <img src="frontend/public/game-icons/satisfactory.jpg" width="20" alt=""> Satisfactory | TCP and UDP game traffic plus a beacon port |
| <img src="frontend/public/game-icons/project_zomboid.jpg" width="20" alt=""> Project Zomboid | Helix generates an admin password if you leave it blank |
| <img src="frontend/public/game-icons/seven_days_to_die.jpg" width="20" alt=""> 7 Days to Die | Game port and two additional UDP ports |
| <img src="frontend/public/game-icons/rust.jpg" width="20" alt=""> Rust | Game, query and RCON ports |
| <img src="frontend/public/game-icons/sons_of_the_forest.jpg" width="20" alt=""> Sons of the Forest | Windows server under Wine |
| <img src="frontend/public/game-icons/factorio.jpg" width="20" alt=""> Factorio | Official headless server. Public listing requires a Factorio account token |
| <img src="frontend/public/game-icons/dont_starve_together.jpg" width="20" alt=""> Don’t Starve Together | Separate Caves port and Klei cluster token for public listing |
| <img src="frontend/public/game-icons/vintage_story.png" width="20" alt=""> Vintage Story | Official .NET dedicated server |

The [server guide](https://github.com/Riqqqque/Helix/wiki/Servers-and-Marketplace)
covers port choices, Minecraft player analytics, Modrinth and CurseForge.
To move a tested configuration to another server, choose which files to
[copy between servers](https://github.com/Riqqqque/Helix/wiki/Copying-Between-Servers).

### Calcite nightly

Choose **Servers → New server → Minecraft → Calcite**. Helix runs
[ellipog/Calcite](https://github.com/ellipog/calcite), written in Calx,
using the official Linux x86-64 and ARM64 container image pinned to
[nightly-2026-12-17](https://github.com/ellipog/calcite/releases/tag/nightly-2026-12-17).
Players join with Minecraft Java Edition 26.4 over TCP. The server runs
without a JVM.

Use a fresh world for this experimental build. The **Add-ons** tab can
install compatible Modrinth data packs while the server is stopped.
Java mods, Bukkit and Paper plugins, modpacks and automatic world migration
are unavailable. See [Calcite setup and recovery](https://github.com/Riqqqque/Helix/wiki/Calcite).

## Backups and recovery

Keep an independent copy off the host and test restoring it. Choose the
backup that covers the data you need.

| What to protect | How to save it |
| --- | --- |
| A Home layout, including notes and shortcuts | **Home → Homes → Export** saves a private JSON file for the selected Home. Repeat for each layout. |
| A game world and its server files | Open the server’s **Backups → Back up now**. [Backup modes](https://github.com/Riqqqque/Helix/wiki/Backups) explain when players can stay connected and when the game must stop. |
| Accounts, sessions, preferences and token records | Take a verified dashboard database snapshot with the command below. |
| The complete installation | Preserve configuration, keys, game definitions, worlds and backups separately. Follow the [recovery inventory](https://github.com/Riqqqque/Helix/wiki/Security-and-Recovery). |

For the standard container installation, run this on the Linux host.

```bash
sudo docker exec server-dashboard /app/bin/helixctl --config /app/config/helix.toml \
  backup-state "/var/lib/helix-backups/helix-state-$(date -u +%Y%m%dT%H%M%SZ).db"
```

Look for **Verified state snapshot written**. The host file is under
`/srv/helix/dashboard/backups/`. A snapshot excludes the token vault key
and game data. Restrict access to the snapshot and protect the key separately.
Full recovery still requires manual steps.

To upgrade, save a snapshot first, then use **Host → Update Helix**.
The dashboard restarts during the update. Review the
[update and rollback procedure](https://github.com/Riqqqque/Helix/wiki/Network-Host-and-Updates)
and check the new version in **Overview**.

## Automation

Create a [server API token](https://github.com/Riqqqque/Helix/wiki/Server-API-Tokens)
for the servers and operations a script needs. A deployment can stage files
while players are online, back up the server, apply the changes and check
readiness. The Python client’s `wait_for_job()` follows the job until it
finishes or the timeout expires.

[Deployment walkthrough](https://github.com/Riqqqque/Helix/wiki/Deploying-File-Changes)
· [API reference](https://github.com/Riqqqque/Helix/wiki/Automation-API)
· [OpenAPI](docs/openapi.json)
· [Python client](examples/integrations/helix_client.py)

## Development

The Preact dashboard calls `helixd`, an unprivileged Rust service that stores
dashboard state in SQLite. A separate Linux broker, `helix-privd`, handles
host controls through a fixed set of operations. Read the
[architecture](https://github.com/Riqqqque/Helix/wiki/How-Helix-Works)
and [security model](docs/SECURITY.md) before changing those boundaries.

<details>
<summary><strong>How requests reach the host</strong></summary>

```mermaid
flowchart LR
  Browser[Dashboard] --> Gateway[Private gateway]
  Script[Automation] -->|Server token| Gateway
  Gateway --> API[helixd]
  API --> State[(SQLite)]
  API -->|Local socket| Broker[helix-privd]
  API -->|Optional| Shell[Non-root terminal]
  Broker --> Host[Host controls]
  Broker --> Games[Game containers]
```

The [frontend](frontend) calls the [HTTP API](crates/helix-api).
The [state crate](crates/helix-state) manages migrations and database
snapshots. The [broker](crates/helix-privd) owns the game runtimes,
file operations and host integrations.

</details>

For the full workspace, use Linux, the [pinned Rust toolchain](rust-toolchain.toml)
and Node.js 22.12 or newer. From the repository root, run the checks below.

```bash
cargo fmt --all -- --check
cargo build --locked --workspace --all-targets
cargo clippy --locked --workspace --all-targets --all-features -- -D warnings
cargo test --locked --workspace --all-targets --all-features
(cd frontend && npm ci --no-audit --no-fund && npm run check)
```

To try this checkout on a disposable Linux host, run
`sudo bash scripts/install.sh --source "$PWD"` from the repository root.
This installs services and builds from the local tree. Use separate test data.

[Development guide](docs/DEVELOPMENT.md)
· [Build a Strand](https://github.com/Riqqqque/Helix/wiki/Building-Strands)
· [Verification history](PROGRESS.md)
· [Roadmap](ROADMAP.md)
· [Report a security issue](SECURITY.md)

## License

Helix is licensed under the
[GNU Affero General Public License v3.0 or later](LICENSE).
If you modify Helix and let users interact with that modified version over a
network, the AGPL requires offering those users the corresponding source under
the same terms.

[Game icons](docs/game-icons.md) belong to their respective rights holders.

Copyright © 2026 Rique.

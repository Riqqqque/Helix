<p align="center">
  <img src="https://raw.githubusercontent.com/Riqqqque/Helix/main/docs/assets/helix-mark.png" width="104" height="104" alt="Helix">
</p>

<h1 align="center">Helix</h1>

<p align="center">
  Run game servers, manage storage, and monitor a Linux host on your private network.
</p>

<p align="center">
  <a href="https://github.com/Riqqqque/Helix/wiki/Getting-Started"><strong>Get started</strong></a> ·
  <a href="https://github.com/Riqqqque/Helix/releases/latest">Latest release</a> ·
  <a href="https://github.com/Riqqqque/Helix/wiki/Troubleshooting-and-FAQ">Troubleshooting</a>
</p>

> [!IMPORTANT]
> Keep the dashboard on a network you control. Never forward its port on your router.
> Game ports have [separate controls](https://github.com/Riqqqque/Helix/wiki/Servers-and-Marketplace#ports).

## Choose a task

| I want to… | Start here |
| --- | --- |
| Install on a headless server | [First login](https://github.com/Riqqqque/Helix/wiki/Getting-Started) · [Installer options](https://github.com/Riqqqque/Helix/wiki/Installation-and-Configuration) |
| Set up shortcuts, notes and widgets | [Customize Home](https://github.com/Riqqqque/Helix/wiki/Dashboard-and-Home#home) · [Recover conflicting edits](https://github.com/Riqqqque/Helix/wiki/Dashboard-and-Home#how-preferences-sync) |
| Host a game | [Choose a server](https://github.com/Riqqqque/Helix/wiki/Servers-and-Marketplace) · [Plan memory and CPU](https://github.com/Riqqqque/Helix/wiki/Game-Hosting-and-Capacity) |
| Bring an existing server into Helix | [Migrate from another manager](https://github.com/Riqqqque/Helix/wiki/Server-Migration) · [Copy between Helix servers](https://github.com/Riqqqque/Helix/wiki/Copying-Between-Servers) |
| Diagnose a failed Minecraft launch | [Crash Doctor](https://github.com/Riqqqque/Helix/wiki/Crash-Doctor) |
| Check resource trends and configure alerts | [Health and Activity](https://github.com/Riqqqque/Helix/wiki/Health) |
| Protect my data | [Recovery](https://github.com/Riqqqque/Helix/wiki/Recovery) · [Back up game worlds](https://github.com/Riqqqque/Helix/wiki/Backups) · [Back up the dashboard](https://github.com/Riqqqque/Helix/wiki/Security-and-Recovery#backing-up-helixs-own-state) |
| Find what is filling a drive | [Storage and Files](https://github.com/Riqqqque/Helix/wiki/Storage-and-Files) |
| Manage services and updates | [Network, Host and Updates](https://github.com/Riqqqque/Helix/wiki/Network-Host-and-Updates) · [Hooks and Terminal](https://github.com/Riqqqque/Helix/wiki/Hooks-and-Terminal) |
| Deploy a plugin from a script | [Create a scoped token](https://github.com/Riqqqque/Helix/wiki/Server-API-Tokens) · [Stage and deploy files](https://github.com/Riqqqque/Helix/wiki/Deploying-File-Changes) |

## Which version do I have?

This wiki tracks the **1.18.1 source**. The installer normally downloads the
[latest published release](https://github.com/Riqqqque/Helix/releases/latest). A change can appear in the
source and the wiki before your installation has it. Compare the version on
your host with [release history](https://github.com/Riqqqque/Helix/wiki/Roadmap-and-Status) before following a
new procedure.

### In the 1.18.1 source

- Simulated player tests connect again. Before, every test stopped within
  seconds because the player client could not read its own files.
- If the player client itself stops, the error says so instead of pointing at
  the server's version, slots and whitelist.
- Open Recovery to review Home history, export an encrypted copy or verify a
  game backup while the server runs.
- Use Crash Doctor to inspect Minecraft logs locally. Test a modpack update
  or boot a temporary clone in isolation before changing your server.
- Review recent sign-ins, host trends and local alerts. Pause an upload and
  resume it in the same tab.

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

- The backup confirmation explains when a server stays stopped. Size
  counters switch units as the archive or download grows.

- Follow the current step of a [modpack update](https://github.com/Riqqqque/Helix/wiki/Servers-and-Marketplace#updating-a-modpack)
  and see how long the job has run. Check the [bell menu](https://github.com/Riqqqque/Helix/wiki/Dashboard-and-Home#the-bell-menu)
  to see when Helix last replied, even during a long startup check.
- Backup jobs show the size of the archive as it grows and report when
  Helix starts checking it.

### Backup and recovery in 1.16.0

- [Modpack updates](https://github.com/Riqqqque/Helix/wiki/Servers-and-Marketplace#updating-a-modpack)
  protect the safety backup during startup checks. Helix skips Euphoria
  Patcher when preparing server packs. Players can keep it on their clients.
- Choose [Zstandard or gzip for each server](https://github.com/Riqqqque/Helix/wiki/Backups#compression-and-checks).
  Restore prepares the files before stopping the game, then takes a safety
  backup and swaps in the restored files.

### Earlier changes

- Use [Quick switch](https://github.com/Riqqqque/Helix/wiki/Dashboard-and-Home#quick-switch)
  to find a page or game server. The Prism dashboard also puts host readings
  above your widgets, adds a larger view for notes and shows recent CPU
  activity on server cards.
- In 1.15.1, each server keeps its own console and Minecraft settings drafts
  as you switch servers. Check the [bell menu](https://github.com/Riqqqque/Helix/wiki/Dashboard-and-Home#the-bell-menu)
  for running jobs after a notification disappears.
- [Home](https://github.com/Riqqqque/Helix/wiki/Dashboard-and-Home#how-preferences-sync) can keep a recovered copy
  when two browsers edit the same layout. An export includes notes and links.
- [Calcite](https://github.com/Riqqqque/Helix/wiki/Calcite) runs Java Edition 26.4 on
  the December 17 Calx nightly. Start a fresh world and use Modrinth data
  packs with the default world folder.
- The server picker uses bundled artwork. See the
  [icon sources and rights holders](https://github.com/Riqqqque/Helix/blob/main/docs/game-icons.md).
- The [build guide](https://github.com/Riqqqque/Helix/wiki/Development-and-Testing) covers the pinned Rust toolchain,
  Preact 11 and the frontend checks.

## Game guides

| Game | What the guide covers |
| --- | --- |
| [Minecraft](https://github.com/Riqqqque/Helix/wiki/Servers-and-Marketplace#minecraft) | JVM servers, custom JARs, loaders, modpacks and plugins |
| [Calcite](https://github.com/Riqqqque/Helix/wiki/Calcite) | Calx nightly, Java Edition clients and data packs |
| [Pumpkin](https://github.com/Riqqqque/Helix/wiki/Pumpkin) | Native Rust server with separate Java and Bedrock ports |
| [Hytale](https://github.com/Riqqqque/Helix/wiki/Hytale) | Authentication, first boot and mods |
| [Valheim](https://github.com/Riqqqque/Helix/wiki/Valheim) | Worlds, crossplay and BepInEx mods |

For V Rising, Terraria, Palworld, Factorio and the rest of the catalog, see
[all supported games](https://github.com/Riqqqque/Helix/wiki/Servers-and-Marketplace#supported-games).

## Build and integrate

- [API and Integrations](https://github.com/Riqqqque/Helix/wiki/API-and-Integrations) explains which credentials
  to use. The [Automation API](https://github.com/Riqqqque/Helix/wiki/Automation-API) covers server tokens. The
  [Dashboard API Reference](https://github.com/Riqqqque/Helix/wiki/Dashboard-API-Reference) covers owner sessions.
- [Building Strands](https://github.com/Riqqqque/Helix/wiki/Building-Strands) walks through a custom page or widget.
- [How Helix works](https://github.com/Riqqqque/Helix/wiki/How-Helix-Works) follows a request through the dashboard,
  service and Linux broker. [Architecture](https://github.com/Riqqqque/Helix/wiki/Architecture) maps code and data.
- Look up a [term](https://github.com/Riqqqque/Helix/wiki/Glossary), check [verification status](https://github.com/Riqqqque/Helix/blob/main/PROGRESS.md)
  or read the [roadmap](https://github.com/Riqqqque/Helix/wiki/Roadmap-and-Status).

Keep a separate, tested copy of important data off the host. Local backups
share the host's failure risks. Report security concerns through the
[private reporting form](https://github.com/Riqqqque/Helix/security/advisories/new).

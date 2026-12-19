# Calcite for Minecraft Java Edition

[Calcite](https://calcitemc.com/) is a Minecraft Java Edition server written in
[Calx](https://github.com/ellipog/calx). Helix 1.18.0 uses the official
[ellipog/Calcite nightly from December 17, 2026](https://github.com/ellipog/calcite/releases/tag/nightly-2026-12-17).
Players connect with **Minecraft Java Edition 26.4**. The server runs without
a JVM.

> [!WARNING]
> This is an experimental nightly. Start a fresh world and keep a separate
> backup outside the host. Helix blocks automatic migration and transfers
> into or out of Calcite. Leave your existing server intact.

## Create a server

1. Choose **Servers → New server → Minecraft → Calcite**. If Calcite is
   missing, check that both the dashboard and the broker have been updated.
2. Select **26.4**, name the server and choose a free game port. Allow
   enough memory for world generation. The memory setting caps the entire
   container.
3. Keep player access private for the first test. Review the Minecraft EULA.
   If you agree, accept it in the form and create the server. Helix records
   acceptance in `eula.txt`.
4. Watch the creation job and **Console**. Docker needs access to GitHub
   Container Registry, and the first start downloads game data from Mojang.
5. Join from a 26.4 client using the address shown in **Overview**.
   Make a small change in the world, restart the server and check that the
   change persisted.

The game uses TCP and Query uses UDP on the same port number. RCON stays
on the host's loopback address. For a separate Bedrock listener, see
[Pumpkin](https://github.com/Riqqqque/Helix/wiki/Pumpkin).

## Add a data pack

The **Add-ons** tab installs Modrinth data packs in `world/datapacks/`.
Helix requires the default `level-name=world`. Installation leaves the
server stopped and does **not** create a world backup.

1. Stop Calcite. Open **Backups → Back up now** and wait for success.
   Copy the backup off the host before making changes to an important world.
2. Open **Add-ons** and choose a trusted Modrinth project with a release
   marked for 26.4 and the `datapack` loader.
3. Install the pack. Once the job succeeds, start the server manually.
4. Check **Console** for loading errors and test the pack in game before
   inviting players.

The download must use a lowercase `.zip` extension. Helix checks its
SHA-512 digest, paths, sizes and metadata. The archive must contain
`pack.mcmeta` at the root and namespaced files under `data/`. The
declared format range must include **129.0**. A compatible archive can
still change the world or conflict with another pack.

## Plugins and mods

Helix does not install Java mods, modpacks, Paper plugins or Bukkit plugins
on Calcite. The [Calcite plugin project](https://calcitemc.com/plugins)
uses its own format. This nightly has no integrated plugin store. Native
plugins require explicit trust in their code. WebAssembly plugins require
a separate Wasmtime runtime. Review the
[upstream plugin requirements](https://calcitemc.com/docs/configuration#plugins)
before considering a manual installation.

## Settings and recovery

| Situation | What to do |
| --- | --- |
| Change a setting | Use **Settings** for common options. Stop the server before editing `server.properties` or `calcite.properties` directly. |
| A world path is refused | Check `level-name`. Helix installs data packs only into the default world. Keep custom world folders in place. |
| A pack fails to load | Save the error, stop the game and remove the new pack. If the pack changed the world, restore the backup you made first. |
| Back up a running server | Plan downtime. Helix stops Calcite, archives the folder and tries to restart it. Check both the backup result and the server status. |
| Try another build | Keep the existing instance separate. Helix disables runtime changes, automatic updates, hot restart, runtime repair and custom JVM flags for this build. |

## Runtime pin

Helix pulls the official [Docker image](https://calcitemc.com/docs/docker)
for Linux x86-64 or ARM64 by its SHA-256 digest. Selecting `latest` through
the Helix API resolves to the same pinned nightly.

| Setting | Value |
| --- | --- |
| Minecraft | `26.4` |
| Calcite release | `nightly-2026-12-17` |
| Image | `ghcr.io/ellipog/calcite` |
| Image index | `sha256:4f4d81e7a79504e208f10ad4bf14a90d030b62d9b3a858ef8f3894e9a2f94e37` |

On older x86-64 hosts without the v3 instruction set, Helix uses the
same nightly's Legacy image, pinned at
`sha256:026b0f7a7b4710c8cce160e72118e69fc4c81a591860a024b82d51c2a1a412b6`.
Existing worlds retain their original runtime.

See [the broker pin](https://github.com/Riqqqque/Helix/blob/main/crates/helix-privd/src/native/calcite.rs),
[dashboard API fields](https://github.com/Riqqqque/Helix/wiki/Dashboard-API-Reference#calcite-creation)
and [backup recovery](https://github.com/Riqqqque/Helix/wiki/Backups).

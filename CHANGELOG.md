# Changelog

This file records user-visible and operator-visible changes. Numbered GitHub
releases pin a source archive with SHA-256 checksums. That is a private-LAN
release, not a public-internet support promise.

## 1.18.1 - 2026-12-21

- Simulated player tests work again. The player client could not read its own
  files, so every test failed within seconds without connecting. The client image
  is rebuilt on the next test.
- When the player client itself stops, the error says so instead of pointing at
  the server's version, slots and whitelist.

## 1.18.0 - 2026-12-19

- Repair the HTTPS gateway script mode on extracted releases and cached
  1.17.0 retries. Preserve incomplete releases and reject unsafe cache paths.
- Recovery shows Home version history, encrypted import and export, and
  server backup catalogs. Verify gzip or Zstandard archives without stopping a
  game. The optional Linux recovery vault adds deduplicated off-drive snapshots,
  a verified test restore on import and single-file recovery.
- Refresh Minecraft version selection and loader compatibility. Crash Doctor
  analyzes logs locally. Try a modpack update or boot a temporary clone in
  isolation. Browse world data and compare matched benchmark runs.
- Add host trends, optional drive temperature readings, capacity estimates,
  local alert rules and recent job details. Home gains note tools, shortcut
  groups, local service discovery and separate mobile order.
- Pause and retry ordinary uploads in the signed-in tab. Search notes,
  shortcuts and server tools from Quick switch.
- Review login activity, sign out other sessions, check gateway certificate
  expiry and preview Helix updates. Expiry changes preserve expired sign-ins
  as revoked.

Keep a verified backup of the dashboard database before upgrading. Home history
uses schema 12. A downgrade to 1.17.0 requires restoring the earlier database
with the dashboard stopped. Rolling back the binaries alone will fail.

## 1.17.0 - 2026-12-18

- The private gateway uses HTTPS on the existing LAN port. Before signing
  in, verify the new certificate against the host fingerprint. Save drafts
  before upgrading, sign in again over HTTPS and update automation URLs.
  The private gateway identity persists in a dedicated Docker volume.
- Tokens can retrieve pending server creation results after the host rotates
  the original job out of history or restarts. Use the same job ID and token
  to collect the result before retrying a creation.

- Dashboard panels refresh independently. Server tools load on demand, and
  live console updates pause while you read older entries. Jump to latest
  resumes them. Load older can fill gaps after a tab was in the background.
- Network and globe views skip unnecessary game queries. Server list and
  detail views can share CPU and memory readings for four seconds. Reboot
  checks still request fresh player information and block on Docker errors.
- Uploads encode chunks faster and verify host progress before finishing.
  Smart Import checks file hashes during extraction and preserves the original
  tree if rollback fails.
- Automation rechecks credentials before returning delayed results. Recent
  job activity no longer displaces pending creations from a token's history.

- Review Minecraft drops before creating a server or adding files to a
  stopped modded server. Helix lists replacements, skips unchanged files,
  quarantines broken or incompatible JARs and tests the pack on a temporary
  world. Existing imports get a verified recovery backup and an atomic swap.

- Smart import accepts a Minecraft instance folder, mods and config folders,
  or a ZIP. A detected CurseForge release leads to the matching publisher
  files first. Local imports require exact versions and use manual mod updates.
- New and updated packs check staged mod metadata and keep excluded JARs in
  disabled-mods. A fresh local import can retry once after a confirmed client
  crash. Ordinary restarts skip this work.
- Server tokens can provision servers and upload creation files with explicit
  permission. Existing tokens keep their previous scope.
- New servers can publish ports on the host loopback interface. Java creation
  also supports a fixed seed, local offline clients and expiring test worlds.
- Request fresh TPS and MSPT readings or run a bounded player load test on
  a temporary Java server. Load tests require separate token permission.

## 1.16.2 - 2026-12-15

- The backup dialog explains that a stopped server stays stopped. After
  verification it confirms the backup and links to it.
- Backup and modpack download counters now use readable sizes such as
  512 MiB and 1.5 GiB.

## 1.16.1 - 2026-12-15

- **Back up and update** shows which part of a Minecraft modpack update is
  running, from preparing the download to checking that the game starts.
  If Helix needs to restore the safety backup, the dialog shows recovery.
- The update dialog and bell menu show elapsed time, when progress last
  changed and when Helix last replied. A slow step can hold the same
  percentage while the dashboard continues to receive replies.
- Server backup jobs report archive creation, verification and cleanup.
  During capture, the job reports how much data Helix has written.

## 1.16.0 - 2026-12-15

### Minecraft modpacks

- Helix skips the client-only Euphoria Patcher mod when preparing CurseForge
  server packs for installation or update. This addresses a startup failure with
  ATM10SKY 2.5.0 on NeoForge for Minecraft 1.21.1.
- Helix checks the target server’s identity and protects the safety backup
  during startup validation. If rollback cannot finish safely, the job
  reports what needs attention.
- Upgrading Helix leaves installed packs unchanged. When you are ready to
  retry, choose **Back up and update** on the server.

### Game server backups

- Choose **Backups → Backup settings → New archives** to use Zstandard for
  a server. Gzip remains the default. Each backup is a full archive, and
  switching formats leaves existing backups and their retention rules alone.
- **Before enabling Zstandard**, install `zstd` on the host and on machines
  you use for recovery. Make sure off-drive copies include both `.tar.gz`
  and `.tar.zst` archives with their matching private `.json` definitions.
- Minecraft world saving resumes when capture finishes. For an ordinary
  backup that requires a stop, Helix restarts the game before checking the
  archive. Only verified archives appear in the list.
- Restore extracts the chosen backup into a private directory before stopping
  the server. Helix takes a safety backup before swapping folders. A failed
  start triggers rollback of the original files, definition and staged edits.
- The Python clients can resume interrupted archive downloads. They check
  every chunk, verify the full compressed file and refuse to overwrite an
  existing download.

## 1.15.1 - 2026-12-15

### Prism fixes

- Each server keeps its own unsent console command and unsaved Minecraft
  settings while you switch between servers. Drafts stay in memory, so save
  your work before leaving Servers or reloading the dashboard.
- The **Live updates** and **Hide Helix status checks** switches no longer
  cover their labels. The console makes room for the command field.
- Home editing controls remain accessible on narrow widgets.
- Notifications in the lower right disappear automatically. Open the bell
  menu to check progress or review a finished job. Closing a notification
  leaves the job running.

## 1.15.0 - 2026-12-15

### Prism dashboard

- Open **Quick switch** in the top bar or press **Ctrl+K** (**Cmd+K** on
  macOS) to find a visible page or game server by name.
- Check CPU, memory, root disk usage and game server status at the top
  of Home. Select **Add shortcut** to save a link without opening the
  layout editor. Expand a note to give it more room.
- Compare recent CPU activity and memory use on the Servers cards. Each
  CPU chart collects samples while its server is live on the page.
- Home, Servers, Storage and Host use the new responsive layout. The
  Helix mark and name sit together at the center of the sidebar header.
  Your saved layouts, notes, shortcuts, theme choices and custom server
  icons carry over without a migration.

## 1.14.1 - 2026-12-14

### Fixed

- The updater now saves the dashboard and gateway images using their
  immutable image digests. It still uses container IDs to check that other
  workloads stayed running. This fixes a “No such image” error during
  rollback preparation.
- If an older broker hits this error, it stops before replacing the running
  containers. Back up the dashboard and use the [installer](https://github.com/Riqqqque/Helix#install)
  with the existing deployment settings to upgrade the broker. Custom
  deployments must preserve their own paths and configuration.

## 1.14.0 - 2026-12-14

### Home and recovery

- Home keeps local drafts when another tab saves a newer layout. A stale
  save now returns a conflict so it cannot silently replace the newer copy.
- Preserve large notes during serialization, confirm deletion, and avoid
  writing to the system clipboard when selecting widgets.
- Stop a managed update if the dashboard state snapshot fails. Keep a
  separate, restore-tested backup before updating from an older broker.

### Game servers

- Create an experimental [Calcite](https://github.com/Riqqqque/Helix/wiki/Calcite)
  server for Minecraft Java Edition 26.4 with the official Calx image pinned
  to the December 14 nightly. Use a fresh world. Migration is disabled.
- Install compatible Modrinth ZIP data packs while Calcite is stopped.
  Helix checks file hashes, paths and pack metadata. Native plugin
  installation remains manual.
- Use local game icons by default and keep manually selected artwork.

### Dashboard and maintenance

- Fix first-time installation on hosts without a dashboard container.
  Keep the existing downgrade guard when a newer version is installed.
- Refresh the dashboard mark, mobile menus and connection status. Reduce
  repeated reads of Home drafts and repeated layout work.
- Update the Rust toolchain to 1.100.1, the Node 24 build environment,
  container images, dashboard dependencies, API schema and CI checks.
- Keep existing password hashes usable through the Argon2 upgrade and
  reject unknown game identifiers during server discovery.

## 1.13.0 - 2026-11-02

### Added

- A **Players** tab for Minecraft servers: players online now, the most at once,
  average online, different and new players, hours played, and uptime, with
  comparisons to the previous period; a timeline that shows downtime as downtime; a
  day-and-hour view of busy times in your local time; and a table of who played.
- Helix counts players once a minute on the host, whether or not the dashboard is
  open, using the same status ping a Minecraft client uses. Names and session times
  come from the server's own join and leave messages, which chat cannot fake, and
  sessions without a leave message end when the count reaches zero or the server
  stops. Data is kept for 24 months.
- `GET /servers/{id}/player-analytics` and the token operation `player_analytics`,
  which uses the existing `logs` permission.

## 1.12.0 - 2026-10-30

### Added

- Custom Java flags for Minecraft servers through the API: the token operation
  `set_custom_jvm_flags` and `PUT /servers/{id}/startup-flags`. Flags apply on the
  next start or restart, come after Helix's own, and appear as `custom_jvm_flags`
  in the server details. Choosing another garbage collector removes Helix's G1
  tuning. Memory, classpath, and program-launching flags are refused.
- `add_server_port` and `remove_server_port` token operations change one extra
  port at a time.

Both use the existing `settings` permission, so existing tokens that have it, or
Full access, can use them right away.

## 1.11.2 - 2026-10-23

### Fixed

- Stopping or restarting a Minecraft server that was still starting failed with
  "Minecraft could not confirm a world save" because its console was not open
  yet. Helix now stops it anyway with Minecraft's normal shutdown signal (never a
  kill), and Minecraft saves the world itself on that signal. The console save
  request is still sent first whenever the console answers.
- The **Start after the host boots** description now says what Docker does: a
  server running when the host restarts comes back, and one you stopped stays
  stopped.

## 1.11.1 - 2026-10-23

### Fixed

- Fabric modpacks failed with "Fabric Loader … is not a stable server loader".
  Fabric marks only its newest loader as stable, and Helix also misread Fabric's
  answer for an exact loader version, so pinned loaders were refused. Helix now
  installs the exact loader the pack names whenever Fabric has published it for
  that Minecraft version.
- Forge modpacks for Minecraft older than 1.17 (1.16.5, 1.12.2, 1.7.10, and so
  on) were refused. Helix now runs their official installer and launches the
  Forge server JAR it writes, and new Forge servers can be created from
  Minecraft 1.12.
- NeoForge modpacks for Minecraft 1.20.1 download from NeoForge's 1.20.1 Maven
  path, so they install.
- Runtime repair keeps working for Forge servers that launch from their own JAR.

## 1.11.0 - 2026-10-23

### Added

- **Your address** on each server's Overview: type in your own domain or address
  (for example `play.example.com:25565`) and copy it with one click. Helix only
  stores and shows it. Available in the API as `custom_address`, `PUT
  /servers/{id}/address`, and the token operation `set_server_address`
  (`settings` permission).
- Console and Logs show colors like a terminal: ANSI colors, 256-color and true
  color codes, Minecraft `§` codes in command replies, and yellow warnings and
  red errors and stack traces for plain lines. Minecraft servers now send colored
  output. **Hide Helix status checks** hides the RCON lines Helix's own checks
  add.
- Memory fields accept what you type: `6G`, `6.5 GB`, `6144`, `512 MB`, with
  common sizes offered as suggestions, on creation, settings, and server copies.

### Changed

- Game containers are created for many players: up to 4096 threads (was 1024 to
  2048) and 65,536 open files and connections each. Minecraft uses G1 garbage
  collection tuned for busy Paper servers, with a larger-heap variant above
  12 GiB. Existing servers are rebuilt with these settings on their next start,
  restart, or deploy; the old container is kept if the rebuild fails.
- Minecraft servers can be given up to 64 GiB of memory (was 24 GiB).
- The deploy job's console-line check ignores color codes.

## 1.10.2 - 2026-10-23

### Added

- Marketplace installs can restart the server: tick **Restart now and check it
  starts** (or send `"restart_server": true`). Helix stops a running server
  before the files change, starts it, waits until it is ready, and puts the
  previous files back if it does not come up. Before, the option was accepted
  and ignored.
- The installer refuses to build a release older than the running Helix unless
  you pass `--allow-downgrade`, so an old copy under `/opt/helix/releases/`
  cannot roll a host back.
- `docs/openapi.json` now lists every route under `/api/v1` (170 operations,
  up from 86), and includes `valheim_manage` in the automation operations.

### Fixed

- Repeating an identical staged upload after a lost response returns the staged
  change instead of failing with "a change is already staged".
- A setup copy onto a running Minecraft server takes its safety backup with world
  saving paused and flushed, like other live backups.
- Hytale gets 100 seconds to stop instead of 45, so its own shutdown can finish.
- Uninstall removes the Docker cleanup and recurring reboot timers instead of
  leaving them pointing at the removed broker.
- The gateway accepts request bodies up to 12 MiB, so Strand packages up to the
  documented 8 MiB install.
- Server capabilities report `file_mutations_require_stopped: false`,
  `file_changes_staged_while_running: true`, and `server_scoped_credentials:
  true`.
- Deleting a backup reports whether the trash empties itself instead of always
  saying it does not.
- A token over its request limit gets `429 token_rate_limited` with
  `Retry-After: 60` instead of a 15-minute hint, and invalid token settings get
  `400 invalid_token_request` instead of `403`.
- rustls, rustls-webpki, webpki-roots, and zip were updated for their security
  advisories. Helix did not use the affected zip extraction helpers.
- Repository docs that no longer matched the code (recovery commands, installer
  status, schema version, custom JAR folders, job persistence, terminal limits,
  supported software) were corrected.

## 1.10.1 - 2026-10-22

### Fixed

- `GET /api/v1/automation/jobs/{job_id}/wait` works through the bundled
  gateway. In 1.10.0 the gateway added an `Origin` header to it, so token calls
  were refused.
- The deploy dialog no longer promises that players stay online during the
  backup on Pumpkin, which stops for backups.

### Added

- The installer installs `pigz` when it is missing (APT or DNF), so backups
  compress on several cores on new hosts. Without it Helix still uses gzip.
- The Python token client has `wait_job`, a `wait_for_job` that uses the wait
  route instead of polling, and `deploy` for staged changes.

### Changed

- The wiki was rewritten and expanded: installation and configuration
  reference, troubleshooting and FAQ, backups, deploying file changes, a full
  owner API reference, a full automation API reference with curl, Python, and
  PowerShell examples, and a glossary.
- Token settings and the README describe tokens as being for scripts, plugins,
  and build pipelines.

## 1.10.0 - 2026-10-22

### Added

- Running Minecraft servers are backed up without stopping: Helix turns off
  autosave, flushes the world, archives the folder while players stay
  connected, and always turns autosave back on. If the console does not answer,
  it falls back to stop, back up, start. Backup results report `mode`
  (`live`, `stopped`, or `offline`).
- File changes made through the server API while a server runs are staged
  instead of refused, and installed on the next start or restart. New
  `pending_list` and `pending_discard` file actions, and the server page shows
  waiting changes with **Deploy** and **Discard**. Staged files are kept in
  Helix's own state folder, out of the game's reach, and nothing in the live
  server folder changes until they are installed. If a staged change cannot be
  installed, Start and Restart still start the server and report why.
- One-call deploy (`POST /servers/{id}/deploy`, token operation
  `deploy_pending_changes`): back up, stop, install the staged changes, start,
  wait until the game is ready, optionally wait for a console line, and put the
  previous files back and start again if the server does not come up.
- `GET /api/v1/automation/jobs/{job_id}/wait` returns as soon as a token's job
  finishes, or after 12 seconds.
- `POST /servers/{id}/backups/trash/purge` and the token operation
  `purge_backup_trash_older_than` delete trashed backups older than N days
  (0 empties the trash).
- A warning on the Servers page and in the memory setting when the servers
  together may use more memory than the machine has.
- The server page says what a busy server is doing.

### Changed

- **The backup trash now empties itself.** Deleted backups are removed for good
  7 days after deletion by default (per-server setting, 0 = never). Helix checks
  every hour and after each backup. This replaces the 1.4.0 promise that Helix
  never empties the trash on its own; set the trash days to 0 to keep that.
  Backups that were already in the trash when you upgrade get the full window
  from the upgrade, so nothing is deleted right away. The host default
  `backup_trash_retention_days` may now also be 0.
- Backups compress on several cores with pigz (half the CPU cores, at most 8)
  when it is installed. Archives stay ordinary `.tar.gz` files that `gzip`
  reads, and are still checked before they are kept.
- Minecraft backups leave out `logs/`, `crash-reports/`, `cache/`,
  `plugins/.paper-remapped/`, and the Files trash. Paper downloads `cache/`
  again on the first start after a restore.
- File reads no longer wait for other work on the server, file writes can run
  side by side, and emptying a large backup trash no longer blocks deploys,
  server actions, or file access.
- Server jobs (actions, updates, restores, installs, transfers) wait in line
  behind each other instead of failing with "another operation is already in
  progress", and the job stage names what they are waiting for. Direct calls
  that cannot wait say which operation holds the server and since when.
- Job records survive a broker restart. A job that was running when the broker
  stopped is reported as failed with the stage it had reached.
- File errors say what went wrong (missing folder, full disk, existing
  destination, a file where a folder was expected) instead of one generic
  message.
- The server page reuses its disk-usage measurement for a minute instead of
  walking the whole world folder on every refresh.

## 1.9.0 - 2026-10-04

### Added

- One-command installer for headless Linux servers:

  ```bash
  curl -fsSL https://raw.githubusercontent.com/Riqqqque/Helix/main/scripts/install.sh | sudo bash
  ```

  It checks the server, offers to install Docker, downloads the latest release
  and verifies its SHA-256 checksum, detects the server's private address and
  subnet, creates the Helix groups and folders, writes the broker and deployment
  settings, builds the containers and broker, installs the systemd units
  (including the in-app update finalizer), starts everything, optionally opens
  UFW for the LAN, and prints the dashboard URL and a one-time owner token.
  `--yes` and flags make it unattended; re-running repairs or upgrades in
  place; `--check` diagnoses an install; `--uninstall` removes Helix while
  keeping game servers, worlds, and backups. A server with only a public
  address is refused instead of exposing the dashboard.
- An Installer workflow installs Helix on fresh Ubuntu 22.04 and 24.04 machines
  and checks the dashboard, owner setup with the printed token, re-runs, the
  health check, and uninstall.

### Fixed

- Fresh builds of the gateway image failed because it pinned OpenSSL to an exact
  Alpine package that is no longer published. It now requires at least the
  patched version and accepts newer security releases.
- The broker's systemd unit failed to start on hosts without the optional
  `/srv/storage` or `/srv/amp/instances` folders; those sandbox paths are now
  optional.

### Changed

- The README, Getting Started, and deployment guides lead with the installer.
  The manual container deployment remains documented for review and
  customisation.

## 1.8.0 - 2026-09-29

### Changed

- Home layout editing is rebuilt around a real 12-column grid. Drag a widget by
  its title bar and it follows the cursor; the other widgets move out of the way
  as you go and settle upward, so a widget can be dropped anywhere, including
  under a shorter widget that sits beside a tall one. Drag a widget's corner to
  resize it by columns and rows. Escape cancels a drag. Select a widget and use
  the arrow keys to nudge it, or Shift and the arrow keys to resize.
- Widgets keep exactly the same size in edit mode. The edit controls float over
  the tile instead of adding a row to it, and widget settings (now including the
  title and the exact width and height) open in a panel above the grid instead
  of inside the widget.
- Each widget's position is saved with the layout. Existing layouts are placed
  automatically the first time and keep their order.
- On narrow windows Home stacks widgets in one column; moving and resizing wait
  for a wider window.

### Fixed

- Adding a Shortcut widget stopped the Home layout from saving ("Using this
  browser's saved copy") until a web address was typed, because the server
  rejected a shortcut without one. An empty shortcut now saves; a filled-in
  address must still be an http or https link.

## 1.7.2 - 2026-09-29

### Fixed

- **Copy** did nothing for API tokens, Hytale sign-in codes, and the machine
  hub's SSH key when the dashboard is opened over plain HTTP on a LAN, where
  browsers block the clipboard API. These buttons now use the same fallback as
  the join-address Copy button and say "Couldn't copy" if both paths fail.

## 1.7.1 - 2026-09-28

### Fixed

- The host broker no longer refuses to start when a configured storage folder
  has been removed, for example after uninstalling AMP. It skips the missing
  folder with a warning and keeps running; folders that exist but are unsafe
  are still refused.

## 1.7.0 - 2026-09-28

### Added

- Copy a finished setup from one Helix Minecraft server to another, for example
  from a test server to the public one: **Advanced → Copy to another server**,
  `POST /api/v1/servers/{id}/transfer` (with a read-only `/transfer/preflight`),
  or the token operations `server_transfer_preflight` and
  `transfer_server_content`. Choose plugins and their settings, mods, server
  configuration, datapacks, gameplay settings, player lists, all plugin data, or
  worlds. By default plugin databases, logs, and player files stay on the target.
- The source is packed read-only in a locked-down container as its own user, so
  links inside it cannot reach host files. The target gets a verified backup, is
  stopped, written without following links, started again, and checked; any
  failure restores the backup.
- A newer plugin or mod JAR replaces the target JAR with the same declared plugin
  or mod name, so version upgrades do not leave duplicate plugins. Optionally
  remove target JARs the source no longer has.
- Gameplay settings move while the target keeps its ports, RCON, world name,
  seed, player limit, MOTD, and whitelist settings. Plugins only move between
  plugin servers, mods between the same loader, and worlds never onto an older
  Minecraft version.
- Tokens can run transfers when they list both servers, with `files.read` and
  `files.write` (Full access covers it).

## 1.6.0 - 2026-09-28

### Added

- Server API tokens can be viewed again. **View token** asks for your dashboard
  password, then shows the value. Helix keeps an encrypted copy (XChaCha20-Poly1305
  via the existing secret store) whose key lives in `secrets/` under the data
  directory, outside `state/`, so a copied state database or state backup does
  not reveal tokens. Viewing is audited. Tokens made before this release have no
  copy; rotate one once to make it viewable.
- **Full access** token permission (`all`): every server permission on the
  selected servers, including ones added later, in one click. Host controls stay
  out of reach. Permissions also get **Select all** and plain names.
- Tokens can now install marketplace plugins and mods (`files.write`), search the
  marketplace (`view`), empty backup trash (`backups.write`), open a server to
  the internet (`network`), and move a server to Removed servers (`remove`).
  Creating a token with `network` or Full access needs the firewall permission.

### Fixed

- Dashboard preferences were never saved to the server ("Preference service
  unavailable · using the browser copy") because the server did not know the
  Machines page and rejected every save. Older dashboards that send the previous
  page list are repaired instead of rejected.

## 1.5.2 - 2026-09-26

### Fixed

- A port added on the Ports card (for example the Simple Voice Chat preset) no
  longer disappears a few seconds later when the server page refreshes. Unsaved
  ports stay until you save or discard them.

## 1.5.1 - 2026-09-26

### Fixed

- The copy dialog's name follows the chosen source instead of keeping the first
  server's name after switching.
- Memory sizes from AMP read as rounded values such as 3.9 GiB instead of long
  fractions.
- Copies no longer carry loose launcher JARs such as `paperclip.jar` or
  `fabric.jar`; Helix installs its own server JAR.

## 1.5.0 - 2026-09-26

### Changed

- Copying a server from AMP or Pterodactyl keeps it the same server. Helix reads
  the Minecraft version the world last ran from the server's own files (log,
  Paper version history, or version folders) instead of trusting panel
  settings, and refuses to install an older version or silently install the
  newest one over an existing world.
- A copy can keep its original game port, so players and router forwarding work
  unchanged. Helix allows it only when the stopped source instance is the sole
  owner of that port.
- Ports that plugins and mods open on their own — Simple Voice Chat, BlueMap,
  Dynmap, and Geyser — are read from their configs and opened on the new server.
  Any that are taken are listed with the reason instead of failing the copy.
- The copy dialog shows the version guard, the kept port, the add-on ports, and
  a finished summary with the address and what to do with the old instance.
- A port that another program already holds now says so, rather than only
  "already in use".

### Fixed

- Copied `server.properties` no longer keeps a panel's `server-ip`, which bound
  to the host address and stopped the server starting inside its container.
- Custom JAR copies use the Java version their Minecraft version needs instead
  of always Java 21.

## 1.4.0 - 2026-09-26

### Changed

- The Ports card matches each game and server software: Paper and other plugin
  servers get Simple Voice Chat, BlueMap, Dynmap, and Geyser presets with the
  right `plugins/` config path, mod loaders get the `config/` path, and Vanilla,
  Pumpkin, Hytale, and the other games get no Minecraft presets. The game port
  shows its real protocol (for example UDP (QUIC) for Hytale).
- Server software updates on the Advanced tab are one card with three clear
  choices — update build, change version, or repair files — one confirmation,
  and a result that says what changed. An update that is already current
  returns immediately without a backup or restart.
- Backups: clearer automatic-cleanup fields, the trash shows its total size,
  when each deleted backup was originally made, a warning past 20 GiB, and an
  **Empty trash** action. Helix still never empties the trash on its own.
- Marketplace reads are cached for a minute, so returning to results or
  reopening the tab is instant; installs refresh installed badges.
- Network lists real interfaces first and folds Docker bridges and loopback.
- New server shows all games in a compact grid; the Servers list only shows
  filters for games you have.

### Fixed

- The join-address card on a server's Overview laid its LAN, Tailscale, and
  public addresses out in one stretched column because of a CSS selector
  collision; the diagnostics line no longer repeats itself.
- Spacing around the Ports card and in dialogs (paragraphs no longer run
  together, for example in Remove server).
- Form fields used the browser's default text size instead of Helix's.
- A server's Files tab could browse above the server's own folder into other
  servers' data; it now stays inside the server.
- Helix-managed servers that are stopped were labelled "AMP stopped".
- Paper servers showed their software twice ("Paper Paper 26.2").
- Security showed raw probe values for AppArmor and Fail2ban.
- Hook buttons said "Stoping…".

## 1.3.0 - 2026-09-26

### Added

- Extra ports for Helix game servers. A **Ports** card on each server's
  Overview lists the game port and lets you open up to 16 more (TCP, UDP, or
  both) for plugins and mods with their own listener — with one-click presets
  for Simple Voice Chat (24454/UDP), BlueMap, Dynmap, and Geyser. Saving
  checks the port is free on the host and not used by another server, then
  recreates the container with the ports published and restarts it if it was
  running. Also available as `PUT /api/v1/servers/{instance_id}/ports` and to
  server tokens with the `settings` permission.

### Upgrade note

- A server with extra ports saved cannot be loaded by a broker older than
  1.3.0. Remove its extra ports before rolling the broker back.

## 1.2.0 - 2026-09-25

### Added

- Hytale dedicated servers. Helix installs the official server with the Hytale
  Downloader, runs it on Java 25, and updates it on each start. The Hytale
  account sign-ins (download and server) appear as links during creation and
  on the server page, and the server keeps its sign-in across restarts. A
  Console tab sends commands to the server, and the Mods tab installs Hytale
  mods from CurseForge with required dependencies and checksum checks. See
  [docs/HYTALE.md](docs/HYTALE.md).

### Security

- The privileged broker no longer follows symlinks a game server places in its
  own data folder. Previously a compromised game server could make the broker
  change the owner and mode of a host file (when protecting server artifacts on
  startup or saving settings), read a host file back through settings, or run
  it out of memory by linking a settings file to `/dev/zero`. Ownership and mode
  changes now go through file descriptors opened without following links, and
  settings files are read with a size limit, refusing links.
- Mod installs move verified files into `mods/` and `plugins/` through a
  descriptor, so a folder swapped for a link cannot redirect them.

### Fixed

- Toggling the V Rising server-list setting no longer leaves its settings file
  unreadable by the game.
- A misbehaving AMP no longer writes the same error to the journal every two
  seconds or delays every server list; Helix backs off for 15 seconds after a
  failure and repeats an unchanged error at most every ten minutes.

## 1.1.1 - 2026-09-24

### Fixed

- The in-app Helix updater failed on GNU tar hosts with an unrecognized
  `--no-absolute-filenames` option, so no release could install. Archive paths
  are still validated before extraction. Extracting the new broker binaries no
  longer fails on their command-less image stages.
- The updater now finds a dashboard deployed with `docker compose --env-file`
  by using the env file Compose recorded, and says why detection failed
  instead of a generic message.
- The Server API tokens card matches the rest of Settings: consistent padding
  and field styles, aligned server and permission choices, and a token list
  that shows status, servers, permissions, created, and last-used times.

## 1.1.0 - 2026-09-24

### Fixed

- Server API uploads no longer strand integrations on stale session IDs. Plugin
  and mod files up to 3 MiB use one content-idempotent request; larger transfers
  resume matching uploads, accept safe chunk replays, and recover cleanly after
  a broker restart or lost response.

- The locked Rust TLS stack now includes the fix for RUSTSEC-2026-0285.

- Minecraft settings no longer stack duplicate restart prompts after a save.
  The server header keeps the restart control, changed-file details stay collapsed,
  and only edited settings get restart labels. Save & restart shares the same
  validation as Save settings and disappears once there are no unsaved edits.

### Added

- Server API tokens can now last 180 days, 1 year, or never expire. A
  never-expiring token stays valid until it is revoked or the owner password
  or account changes. Each token in Settings shows whether it can still
  authenticate, which servers and permissions it has, and when it was created
  and last used. **Rotate & show** issues a replacement secret while
  keeping the scope and expiry, so a lost token no longer has to be recreated.

- Settings now measures Docker disk use and can run a safe background cleanup
  immediately or on selected host-local days. It prunes old build cache,
  dangling images, and unused networks while preserving every container,
  volume, named image, and active resource. The card shows Docker's data root,
  backing filesystem, exact last-run result, and a refresh-safe active job.

- Valheim world settings, crossplay, world rules, saves and access-file shortcuts.
  Thunderstore installs now resolve dependencies, install BepInEx, preserve configs
  and back up before mod changes. Mods can be updated, disabled or removed.
  Steam updates and repair are manual; ordinary boots reuse installed files.
- Valheim readiness follows the game instead of a timer. The runtime now handles
  its restricted Linux user correctly, saves on stop, and reserves two UDP ports.
  See the [Valheim guide](docs/VALHEIM.md) for setup, worlds and recovery.

- Server-scoped API tokens in Settings, with individual permissions, expiration,
  revocation and audit records. Headless tools can use a token for server files,
  lifecycle actions and token-owned jobs without borrowing an owner session.

- Server-relative file APIs for native games: paged listings, text edits,
  rename/move, recoverable deletion, checked uploads/downloads and backup export.
  The Python client can transfer files between servers. OpenAPI now lists all
  server routes, and each server reports its actual supported controls.

- Authenticated API discovery, a core-server OpenAPI contract, and a tested
  Python integration client. Framework errors now return JSON too. The guide
  covers session permissions, server IDs, jobs, timeouts and safe file updates.

- Minecraft settings now refresh after restart, offer Save & restart, and check
  saved values after startup. Shutdown writes no longer discard saved settings.

- Native Minecraft runtime repair and version selection in Advanced, with full
  safety backups, loader-library installation and rollback after failed startup.
  See [Server software versions and repairs](docs/SERVER-RUNTIME.md).

- Pumpkin native servers with verified releases, separate Java and Bedrock ports,
  console commands, settings, backups, and guarded updates. See the Pumpkin guide
  for plugin and world compatibility limits.
- Modpack update checks with a backup before activation and a restore path.
- Background operation recovery and saved file drafts when the page reloads.
- Settings → Catalogs stores an owner CurseForge API key on the host so marketplace
  search and “Start with a modpack” can use `api.curseforge.com`. Helix never
  ships a CurseForge secret and never shows the saved key again.
- Servers can copy a stopped AMP or Pterodactyl world into a **new** native
  Helix server (Minecraft first, then V Rising, Valheim, Terraria). AMP and
  Pterodactyl files stay put. The new server gets a free Helix port.
- Settings → Signed-in session can turn off idle and eight-hour expiry so this
  browser stays signed in until you sign out or change the password. Reloading
  the page preserves a valid session. The default stays 30 minutes idle and
  eight hours.
- Removed native servers can be permanently deleted from **Removed and hidden**
  or Settings → Helix data after typing the exact name. That wipe includes world
  files, Helix backups, and console history. Hidden AMP connections can be
  forgotten in this browser from the same list without touching AMP.
- Native create can cap container CPU as well as RAM. Overview can change either
  later. `0` means no extra CPU cap.
- V Rising can list on the in-game server browser (EOS and Steam, on by default)
  and can request UDP public Direct Connect the same way Minecraft does for TCP.
- Valheim and Terraria can request public setup at create. Overview can set up
  or remove Helix-owned public access for native servers.
- Creating a Minecraft, V Rising, Valheim, or Terraria server now shows a
  spinner, percent, and elapsed time while the download and first boot run.
  First Steam installs still often take 10–30 minutes; later creates reuse the
  runtime.

### Changed

- Public access manages the host's game-port rules and shows router forwarding
  instructions. Helix no longer tries to change router settings through UPnP.
- CurseForge installs prefer the publisher's server pack, verify downloads,
  and avoid installing known client-only content on dedicated servers.
- New software advertised by a newer broker no longer blocks all known server
  choices in the dashboard. Pumpkin has explicit readiness-parser coverage.
- Home shortcuts are Homarr-style squares (big icon and name) instead of wide
  rows. Compact is a square, Wide is larger, Full is extra large. Hover still
  shows the hostname.
- Globe and Join copy treat game-port lines as pings and join attempts, and say
  scanners can find an open public port without anyone sharing the IP.

- Host puts Linux updates at the top, with Check for updates as the main action.
  Copy talks about a preview of what would change instead of a "simulation", and
  it says when Linux needs a host reboot. Helix still never reboots for you.
- Overlay windows keep a real inset so titles, copy, forms, and actions no
  longer sit on the border.
- Marketplace search retries a failed catalog call and keeps the last good
  results on screen. CurseForge now uses the official API with the key from
  Settings → Catalogs instead of scraping the public website.
- Catalogs, marketplace, and “Start with a modpack” say up front that CurseForge
  needs this host on a normal ISP IP. VPS and VPN exits are often blocked.
- Copy on join addresses, Terminal, and Home tiles flips to Copied so you can
  tell it landed.
- HTTPS calls Helix makes as itself now send `Helix/1.0.0` in the User-Agent.
- Settings → Helix data is a full-width card with real padding, stacked server
  rows, and plain-language copy for start-after-boot and dismissed notices.
  Create-server and the server page use the same start-after-boot wording.

### Fixed

- Forge and NeoForge `--installServer` now chowns the instance directory to
  the isolated runtime user first. The installer container could not read
  `/data/server.jar` while that folder was still root-owned.
- Modpack downloads no longer abort with curl's "Maximum file size exceeded"
  when the CDN Content-Length is bigger than the size in the pack index, or
  when a CurseForge file omits `fileLength`. Helix caps curl at the safety
  limit and checks hashes.
- Creating a server from a Modrinth pack no longer dies on a messy pack
  summary (newlines, padding, or a blurb longer than 2 KB). Helix keeps a
  cleaned copy and still installs.
- Catalogs no longer says a CurseForge CDN block will "clear." That response is
  this host's public IP getting refused, usually a VPS or VPN exit.
- CurseForge console pastes can include hidden unicode, fullwidth `$`, page
  text, or docker `$$` wrapping. Helix pulls out the `$2a$` key and stores that.
- Home Globe fills the widget instead of sitting in a letterboxed 2:1 box. The
  Globe page still shows the whole world.
- Checking for Linux updates no longer dies on APT's HTTPS helper (`seteuid 42`
  / `Method https has died`). The host broker keeps APT as root inside its
  existing sandbox instead of letting APT drop to `_apt`.
- Overview and Host process count is Linux processes (thread groups), not
  kernel threads. `/proc/loadavg` still supplies the thread total, shown as a
  subtitle. On this class of host that is typically a few hundred processes and
  a couple thousand threads.
- Storage use percent accepts findmnt's number or `"12%"` form, and falls back
  to used/size when the percent field is missing, so full-disk warnings still
  fire.
- Server list player totals stay blank when Helix could not verify a player
  query, instead of showing `0`.
- The Docker page will not start, stop, or restart native `helix-game-*`
  containers. Those go through Servers so the stop is 45 seconds and
  health-checked.
- Open in Settings → Helix data now jumps to that server, not just the Servers
  list. Show them again also refreshes the bell menu in the same tab.
- Arranging pages, hiding pages, Home layouts, colors, and the refresh interval
  no longer snap back to factory defaults if you reload before Helix finishes
  saving. This browser keeps the unsaved change and retries.

## 1.0.0 - 2026-08-29

### Added

- Helix 1.0.0 is the first numbered private-LAN release. Security and Overview
  show that version instead of an alpha prerelease identifier.
- Host → System updates checks GitHub for a newer Helix release and can apply it
  from a SHA-256-pinned source archive. Opening that page refreshes the GitHub
  check. After apply, the browser reloads when the new dashboard answers. The job
  rebuilds only the dashboard and gateway, replaces helix-privd and helix-terminald,
  health-checks, and restores those if the new release does not come up. It does
  not use git pull, does not reboot Linux, and does not replace game containers,
  AMP, or Plex.
- GitHub tags `vMAJOR.MINOR.PATCH` publish `helix-source-*.tar.gz` and
  `SHA256SUMS` from the tagged commit.

### Changed

- Product copy calls this a private-LAN release. Public-internet exposure is
  still unsupported. Independent security review, signed-key provenance beyond
  GitHub attestations, and the remaining clean-host matrices stay open.

- One-click Tailscale and Jellyfin installs now show the exact files Helix will
  write, and a failed job names the path, what is wrong with it, and how to
  continue. Try again re-checks the host. Those installers still only accept the
  built-in hook ID and the publisher's signed repository.
- Hooks and Security feel quicker. Those pages no longer wait on a full Host
  status, Network inventory (listeners, UPnP), Docker `stats`, or Minecraft
  port-candidate scan just to fill a few cards. Independent probes run together.
  Hovering the nav starts the page request. Recheck keeps the last cards on
  screen. The Docker hook card lists containers from `docker ps`; open the
  Docker panel when you want live CPU and memory.
- New dashboards poll host metrics every five seconds. A saved one-second
  interval is unchanged. Overview still loads Helix container integration
  when you open Overview or Settings, not on every other page.

### Fixed

- Installing Tailscale or Jellyfin from Hooks no longer dies on the first step
  with "the repository directory is not a root-owned real directory." helix-privd
  uses umask `0007`, so `/run/helix/hook-installs` (and a missing APT keyring
  directory) could be created group-writable and then fail the safety check
  before Helix could chmod it. The installer now creates those directories,
  sets `0700` / `0755`, and only then verifies them. Tmpfiles also declares
  `/run/helix/hook-installs`.

- AMP Idle/sleep is no longer shown as online. Sleeping instances keep their
  memory limit visible, use Start to wake the game, and do not offer Restart as
  the main action. Stopped, starting, failed, and AMP-manager-stopped states
  are labeled as themselves.
- Overview and Host container lists accept Docker rows with empty ports or
  images, skip one bad name instead of hiding every container, and tell helix-privd
  it may write the Docker engine socket.
- First-time V Rising, Valheim, and Terraria creates can build their runtime
  images while helix-privd has a read-only home. Docker CLI/buildx state now
  lives under Helix native state instead of `/root/.docker`.
- Homarr import keeps Homarr's board order and tile width, adds shortcuts onto
  the Home you are already editing, and no longer alphabetizes the catalog.
- Server-list Restart and Open sit in their own actions column instead of
  crowding the TPS value.
- Helix no longer assigns or public-maps ports AMP still has in instance files.
  The error names the AMP instance when Helix can see it and tells you the AMP
  clicks to free the number: stop the instance, Configuration → Server Settings
  / Portals, change the port, Apply. Helix still will not edit AMP files. If
  the AMP instance is already gone and only a leftover UPnP mapping remains,
  Helix offers a typed `REMOVE AMP FORWARD <port>` action that deletes that
  router mapping only. Minecraft Settings can still move the Helix server off
  that port.
- Homarr import names stay inside the picker and shortcut tiles instead of
  spilling across neighboring cells.
- Homarr import picker rows keep their height and scroll instead of stacking
  twenty-plus names on top of each other.
- Homarr import keeps http(s) icons, maps Homarr icon names onto the
  dashboard-icons set, and matches leftover shortcuts from the app name or
  link. Uploaded Homarr media files stay in Homarr.
- The Linux from-source installer asks yes/no questions on a terminal, offers
  another loopback port when 8080 is taken, and can install compiler packages
  or Rust without extra flags.
- Homarr import reads the current Homarr SQLite app catalog (http(s) hrefs from
  the container mounts) instead of telling you to export classic JSON by hand.
- README CI badge tracks the latest push to `main`, and CodeQL uses the repo
  query filter so local-path false positives stop reopening.
- The local package uses the distro nologin path for the `helix` account, and
  hook one-click preflight no longer demands APT/dpkg on Fedora-style hosts.
- Linux Mint Debian Edition maps Tailscale/Jellyfin repos to Debian instead of
  inventing an Ubuntu suite from Mint's VERSION_CODENAME.
- From-source `--install-deps` follows the usual `/etc/os-release` symlink, so
  Debian, Ubuntu, Fedora, and Arch are not treated as an unknown distro.
- Backup delete no longer hid behind a missing server-detail capability. Anyone
  with backup manage can trash a copy, undo it, or delete it forever.

### Added

- Host Terminal keeps Tab in the shell so bash can complete paths and commands,
  starts an interactive login shell with the account's real HOME/locale, and
  behaves closer to SSH in the browser: copy/paste, find in scrollback,
  clickable http(s) links, font zoom, and mouse reports for tools like htop.

- Globe is an optional world map of this host and country-level connections.
  It stays off the sidebar until you add it from Arrange or Settings. A Home
  widget is available too. Lines stay solid unless you turn on data motion.
  Pins are countries, not streets, and remote addresses never leave the host.
- Arrange (and Settings → Navigation) can hide or add the built-in pages, not
  just reorder them. Settings stays pinned. Reset pages restores the factory
  set, with Globe hidden.

- Native servers can change allocated memory after create. Helix rebinds the
  container (and Minecraft `-Xmx`) to the new limit.
- Overview PUBLIC INTERNET shows the public IP and game port, plus a reminder
  to port-forward that port. It does not run UPnP setup from that card.

- Homarr shortcuts land on the Home you are editing. Import skips URLs already
  on that Home and does not create a separate Homarr layout.
- Copy a Home widget, then paste it on the same layout or another Home. Settings
  can send a copy to a different Home without leaving the current one.
- Minecraft Settings can change the published game port. Helix rewrites
  `server.properties`, rebinds the container, and drops public access on the
  old port instead of leaving a stale router mapping.
- Native Minecraft list and detail TPS come from a short local `/tps` console
  sample. Paper-family software and some plugins report a number; Vanilla and
  most Fabric/Forge/Quilt servers still show —. Helix caches that sample and
  keeps the RCON client start/shutdown lines out of the persistent console.
- Copy all copies every widget on a Home; Paste onto another Home drops the
  whole set at once. Ctrl/Cmd+A selects all tiles while editing.
- Server marketplace can search Modrinth or CurseForge for plugins, Bukkit
  addons, mods, and (on mod loaders) CurseForge modpacks. Descriptions render
  markdown/HTML. Search cards show Installed after a successful add, and have
  an Install button that writes the JAR into plugins/ or mods/ without restarting.
- Native backups can cap how many copies to keep and how many days to keep
  them. Extra oldest copies move to trash. Delete forever is available from
  the active list or from trash after a confirm.
- Advanced, console, marketplace, and the server list explain jargon in place
  (loopback-only RCON, TPS, OOM killed, SHA-256, and similar).
- Server cards put Open next to Restart or Start. Imported AMP servers put
  Open AMP in that same row.

- `scripts/install-from-source.sh --port` / `--listen` for a loopback bind
  other than 8080 on a fresh config. `--yes` skips prompts. `install-local.sh
  --listen` matches that for new `/etc/helix/helix.toml` files only.
- `scripts/install-from-source.sh` builds the unsigned local `helixd` package
  on systemd Linux and installs it with sudo. Missing compiler tools print
  apt, dnf/yum, zypper, pacman, apk, or emerge commands; `--install-deps`
  installs those packages. The installer follows `/etc/os-release` through the
  usual distro symlink, accepts pkgconf, and requires GNU coreutils. Host and
  game controls still need `helix-privd`.

- Notifications bell for capacity warnings, dismissible Overview/Storage
  notices, a quiet Help link to the GitHub wiki, Valheim and Terraria native
  create, CurseForge catalog browsing/install without an owner API key, Forge /
  NeoForge / Quilt / Pufferfish as default Minecraft software, a Portainer hook,
  and Settings management for native Helix servers and recoverable trash.

- Security center, Docker/Portainer inventory, Homarr shortcut import, Home
  fullscreen, live Overview/Home graphs, a Helix-only server filter, and hook
  resource chips. V Rising create is click-to-install with runtime cleanup
  when the last server is removed. Minecraft versions are a published-release
  dropdown. The login and sidebar wordmark is the HELIX text only.

- Ten-crate Rust workspace with typed configuration, separate
  critical-state and replaceable-metrics SQLite domains, a versioned HTTP API,
  and a local administration CLI.
- Race-safe local owner enrollment, Argon2id login, bounded and revocable
  server-side sessions, capability checks, session-bound CSRF proofs, and
  append-only authentication audit events.
- Portable encrypted secret records using per-record data keys and a separately
  supplied installation master key.
- Real read-only CPU, memory, uptime, swap, storage, and cumulative network
  discovery.
- Compiled Preact dashboard with setup/login/session-expired flows, honest
  partial states, native progress meters, responsive layouts, and System,
  Midnight, OLED, and Light themes.
- Recovery, storage, security, architecture, API, packaging, and extension
  contracts.
- Hardened systemd, local bundle, checksum-verifying installer, rollback
  scaffolding, and pinned CI/security tooling. One scoped Ubuntu 24.04 systemd
  package lifecycle passed for commit `fdbbc0a`.
- GNU AGPL v3-or-later project licensing, matching Rust/npm metadata, a visible
  source link, and a checksummed license in release bundles.
- A game-hosting capacity contract separating game/player performance from
  Helix control-plane bounds, resource admission, and required load evidence.
- A lazy-loaded Games workspace with responsive card and compact views,
  filtering, instance detail and capability-driven tabs, plus a protected
  readiness API that keeps production controls locked until restore, broker,
  and native-execution gates are real.
- Installable UI Strands: pack a zip, drop it on the Strands page or paste an
  https zip URL, review the exact host calls, then Enable. Isolated pages and
  Home widgets can read bounded metrics, keep their own key/value store, and
  call allowlisted HTTPS APIs. There is no Helix store and no Wasm/native
  sidecar runtime.
- A full private-LAN dashboard with Overview, multi-layout Home, Storage,
  Network, Host, Terminal, Servers, Hooks, and Settings pages; reorderable
  navigation; and bounded color/theme controls.
- Native Docker-backed Minecraft creation and lifecycle for Paper, Purpur,
  Folia, Leaves, Fabric, and Vanilla, including a published-release version
  picker, persistent console archives, settings, files, performance,
  recoverable backups/removal, and custom server artwork.
- Drag-and-drop / chunked uploads in Storage and native server Files, plus
  dropping a custom server JAR during create.
- Compatibility-filtered Modrinth project artwork/search/details/install and a
  narrowly verified server-safe Fabric `.mrpack` creation path.
- Configured-root file browsing with pagination, drag-and-drop uploads,
  explicit edit/rename actions, recoverable trash, and quick/thorough
  cancellable largest-item analysis.
- Network evidence, exact Helix-owned UFW rules with Undo, and a separate
  confirmed SSH-safety flow for enabling an installed inactive UFW.
- Exact selected APT update jobs with list refresh, immediate candidate
  revalidation, holds/disk/no-removal/conffile/final-version guards, bounded
  logs, and no automatic reboot or rollback claim.
- Immediate and recurring host reboot scheduling, exact Helix start-after-boot
  policy control, Hooks for allowlisted services, and a separate authenticated
  non-root Linux PTY service.

### Changed

- Home full screen hides the top bar as well as the sidebar. Create-dialog
  toggles and Docker inventory copy sit inset from the window edge. Security
  defaults to host hardening, with Fail2ban, NTP, sysctl, and SSH facts plus
  written recommendations. Docker listing prefers a compact engine format and
  opens Portainer on 9443/9000 instead of a dead Open Docker link. Minecraft
  modpack cards clamp long titles. Imported and dedicated-game marks are
  geometric instead of noisy artwork.

- Migration rollback snapshots are content-addressed and tied to the exact
  source schema, target schema, and source SHA-256. Identical retries reuse the
  verified snapshot; changed sources get a new one; altered aliases fail closed.
- Startup reconciles legacy migration partials in bounded batches and validates
  recovery before session cleanup.
- Shutdown drains HTTP requests and detached blocking state/password work before
  writing the clean-shutdown marker.
- Unlabeled or invalid storage text is reported as an explicit omission instead
  of breaking the host overview.
- The 320-pixel dashboard now wraps long interface names and avoids document
  overflow on browsers with non-overlay scrollbars.
- Setup values now survive validation and recoverable request failures; a real
  already-claimed conflict still clears the one-time credentials.
- Dashboard transitions move keyboard focus deliberately, health changes use a
  polite live region, forced-colors focus remains visible, and route context
  follows the active section.
- Updated `toml` to 1.1.4 while retaining Rust 1.88 compatibility and removing
  the duplicate `winnow` 0.7 dependency.
- Theme and section-navigation state now rerender only their small controls;
  setup, login, refresh, and logout use native non-repeat disabled states.
- Frontend production builds now fail above 75 KiB initial gzip or 40 KiB
  initial JavaScript gzip, with focused parser and boundary tests.
- Information tooltips now use a viewport-aware document portal so cards and
  scroll containers cannot clip them. Marketplace artwork uses a constrained
  same-origin image proxy instead of direct arbitrary browser image requests.
- Home layouts now support templates, JSON export/import, drag handles,
  width/height, paged notes, quick note editing, widget colors, revisioned
  server persistence, and a retrying local fallback.

### Fixed

- Chunked uploads treat the 10-minute limit as time since the last chunk, so a
  large JAR on a slow LAN is not killed while data is still arriving.
- Paper, Folia, and Leaves version lists no longer advertise experimental
  Minecraft versions as Latest when create would install the current
  default/stable release.
- Dropping a file onto Storage or the custom-JAR field while an upload is busy
  no longer lets the browser navigate away from the dashboard.

### Security

- Runtime binding remains restricted to loopback even though local
  authentication is implemented. Remote exposure still requires the TLS/proxy,
  cookie, MFA, rate-limit, and independent-review boundary.
- Protected reads and mutations require both the session cookie and the current
  in-memory CSRF proof; cookie-only requests cannot recover a new proof.
- Login cleanup is bounded, oversized imported session sets converge through a
  generic retryable response, and final eviction/rehash/session/audit changes
  commit atomically.
- Authentication/session audit retention protects the newest 1,024 events,
  applies a 90-day window beyond that floor, targets at most 50,000 rows, and
  prunes at most 256 rows per transaction.
- API responses use restrictive browser headers and separate unknown API routes
  from the frontend fallback.
- Critical state uses durable SQLite settings, verified online snapshots,
  restrictive Unix-mode policy, and explicit unclean-shutdown checks.
- Terminal access requires the current Helix password for each 30-second
  single-use session-bound HttpOnly ticket. Exact Origin/subprotocol checks,
  a distinct socket group, Linux peer-UID verification, non-root execution,
  bounded frames/sessions, and lifecycle-only auditing protect the bridge.

### Known limitations

- Helix is not ready for production deployment or public-network exposure.
- Production master-key delivery/rotation/recovery, broader audit-event coverage,
  tamper evidence, off-host forwarding, complete clean-host restore, signed
  self-update, historical metrics, a third-party Strand runtime, and additional
  game lifecycles are not complete.
- A scoped Ubuntu 24.04 install/rollback/uninstall lifecycle has passed, but
  clean-VM, cross-version upgrade, complete permission/fault/recovery, signing,
  and reference-performance matrices remain open.

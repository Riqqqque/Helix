# Servers and Marketplace

The **Servers** page creates and runs game servers on the Helix host. Each
Helix-managed server runs in its own Docker container under its own numeric user,
with its own folder, ports, memory and CPU limits, console history, and backups.
This page covers the supported games, creating servers, the server page, everyday
actions, settings and limits, ports, updates, the marketplace and modpacks,
imported AMP servers, and removing servers.

Related pages:

- [Backups](https://github.com/Riqqqque/Helix/wiki/Backups): back up, restore, keep rules, and the backup trash.
- [Deploying File Changes](https://github.com/Riqqqque/Helix/wiki/Deploying-File-Changes): file changes made while a server runs.
- [Calcite](https://github.com/Riqqqque/Helix/wiki/Calcite), [Hytale](https://github.com/Riqqqque/Helix/wiki/Hytale), [Pumpkin](https://github.com/Riqqqque/Helix/wiki/Pumpkin), and [Valheim](https://github.com/Riqqqque/Helix/wiki/Valheim): game-specific guides.
- [Copy a server into Helix](https://github.com/Riqqqque/Helix/wiki/Server-Migration) and [Copying Between Servers](https://github.com/Riqqqque/Helix/wiki/Copying-Between-Servers).
- [Game Hosting and Capacity](https://github.com/Riqqqque/Helix/wiki/Game-Hosting-and-Capacity): sizing memory, CPU, and disk.
- [Finding and editing a Helix server](https://github.com/Riqqqque/Helix/blob/main/docs/SERVER-AUTOMATION.md): host paths and safe file replacement from SSH and scripts.

## Reading a server card

Select a server name or its chart to open the server. A live server’s CPU
chart starts after two readings and shows up to 32 recent samples. Helix
collects them while the list is open. Leaving the page clears the chart.
Each chart scales to its own peak, so compare the percentages above the
charts when checking which server is using more CPU.

## Supported games

| Game | Software | Default port | Notes |
| --- | --- | --- | --- |
| Minecraft Java | Paper, Purpur, Folia, Leaves, Pufferfish, Fabric, Quilt, Forge, NeoForge, Vanilla, a modpack, or your own JAR | 25565 TCP | Console, settings form, marketplace, live backups |
| Minecraft (Calcite) | Calx nightly for Java Edition 26.4 | 25565 TCP for players | [New worlds and Modrinth data packs](https://github.com/Riqqqque/Helix/wiki/Calcite) |
| Minecraft (Pumpkin) | Pumpkin, a native Rust server | 25565 TCP plus a Bedrock TCP/UDP port | See [Pumpkin](https://github.com/Riqqqque/Helix/wiki/Pumpkin) |
| Hytale | Official dedicated server on Java 25 | 5520 UDP (QUIC) | See [Hytale](https://github.com/Riqqqque/Helix/wiki/Hytale) |
| Valheim | Steam dedicated server | 2456–2457 UDP | Thunderstore mods. See [Valheim](https://github.com/Riqqqque/Helix/wiki/Valheim) |
| V Rising | Windows dedicated server under Wine | Game and query UDP | In-game server list on by default |
| Terraria | Vanilla or tModLoader | 7777 TCP | `.tmod` mods in `mods/` |
| Palworld | Steam dedicated server | 8211 UDP | Community server list on by default |
| Satisfactory | Steam dedicated server | 7777 TCP+UDP, plus a UDP beacon port | |
| Project Zomboid | Steam dedicated server | 16261 UDP, plus a Steam UDP port | Admin password generated if left blank |
| 7 Days to Die | Steam dedicated server | 26900 TCP+UDP, plus two UDP ports | |
| Rust | Steam dedicated server | 28015 UDP, plus UDP query and TCP RCON | RCON password generated |
| Sons of the Forest | Windows dedicated server under Wine | 8766 UDP, plus two UDP ports | |
| Factorio | Official headless server | 34197 UDP | Public listing needs a Factorio account token |
| Don't Starve Together | Klei dedicated server | 10999 UDP, plus one for Caves | A Klei cluster token is needed for public listing |
| Vintage Story | Official .NET dedicated server | 42420 TCP | |

The game chooser uses [bundled artwork](https://github.com/Riqqqque/Helix/blob/main/docs/game-icons.md).
Each game's runtime runs in a Docker image that Helix builds or pulls on first use. When you remove the
last active server of a game that has its own runtime image (V Rising, Valheim,
Terraria, Palworld, and the Steam games), Helix deletes that image. A removed
server can still be restored; Helix rebuilds the image if needed.

The Servers list shows a filter button only for games you actually have, plus
**Helix** (native servers only) and imported connections. Native and imported
servers carry different ownership labels.

## Creating a server

Choose **New server** and pick a game. Every create dialog asks for a name,
memory, an optional CPU cap, ports (automatic from the game's port pool, or a
specific port), and whether the server should start after the host boots. While
the server is created, the window shows a spinner, a percent, and the elapsed
time. The job keeps running if you close the page.

**Host only · loopback** publishes every game, query and extra port on
127.0.0.1 and keeps firewall exposure off. Connect from the Docker host. This
requires Docker Engine 28 or later and a verified bridge with inter-container
traffic disabled. Public listings and Valheim crossplay must be off. Games
and plugins can still make outbound connections, including to external relays.

### Minecraft

Pick the software and the Minecraft version. Version choices depend on the
server. [Calcite](https://github.com/Riqqqque/Helix/wiki/Calcite) uses `nightly-2026-12-17`
even when you choose the latest option. Paper, Folia, and Leaves
leave out experimental versions that create would refuse. You also choose the
player limit, player access and whether to accept the Minecraft EULA.

Java servers and modpacks can use a fixed seed. Enter a signed 64-bit number
or up to 64 printable ASCII characters without backslashes or surrounding
spaces. Leaving it blank lets Minecraft pick. Offline test clients require
host-only access. This disables authentication, so local clients can impersonate
players. Use a disposable world.

#### Temporary benchmarks

Enable host-only access and offline clients, turn automatic startup off, then
choose a lifetime between 5 and 180 minutes. Once Minecraft responds, the
countdown starts. Helix moves the stopped test world into **Removed servers**
on the next minute check after expiry when the instance is free. It remains
recoverable and uses disk space. Restoring it cancels expiry and keeps local
port bindings.

On a temporary benchmark you can simulate 1–16 players within the server slot
limit for 10–300 seconds. The first run builds a separate client image from the
bundled lockfile. Allow at least 110 extra seconds for connecting after that
build. Clients must join, spawn and start physics before the timed walk and
jump pattern begins. A disconnect fails the test. The client supports Java
1.20 through 1.20.6, 1.21 through 1.21.11 and 26.1 through 26.1.2.
Servers requiring client mods, resource packs, plugins or allowlists can
reject these clients.

Compare the baseline with the samples taken during the run. The live readings
bypass Helix's cache. Server commands can still report rolling averages. Check
the source and window before comparing two results. Missing values mean no
reliable measurement was available. See the [automation guide](https://github.com/Riqqqque/Helix/wiki/Automation-API)
for the same operations from a script.

After a player load finishes, choose **Keep as reference** and run a second
test on the same page. To compare servers, use **Export test** on one server
and **Compare with file** after the test on the other. The JSON stays on your
device and includes software, game and Java versions, CPU and memory limits,
load settings and tick samples. It omits the world seed and server identity.
Use files you trust. A reference kept on the page goes away when you leave.

Helix compares medians under load. A numerical difference needs at least three
readings per run with matching player counts, durations, sources and windows.
It cannot verify equal world activity or background load. Match those conditions
yourself and repeat the tests before deciding which configuration to keep.

- **Latest stable** follows the publisher's recommended build for Forge and
  the newest non-beta build for NeoForge. The version list also shows each
  loader build. Pick an exact game version to use a newer Forge build without
  a recommendation or an explicitly marked NeoForge beta. Test it on a
  separate server first. Modpacks keep the versions specified by the pack.
- Forge uses the official installer. New Forge servers can be created for
  Minecraft 1.12 and newer; Forge modpacks install for any version Forge
  publishes an installer for, back to 1.7.10. From 1.17 Helix launches with the
  installer's generated `unix_args`; before that, with the Forge server JAR the
  installer writes. The installer runs as the server's own user.
- Purpur and Pufferfish come from their publishers over HTTPS without a pinned
  checksum.
- **Use your own JAR** accepts a dropped `.jar`, the Upload picker, or an absolute
  path inside an allowed import folder. Uploads go into Helix's private import
  folder in chunks (16 KiB to 768 MiB, and the file must start like a ZIP). You
  type the exact Minecraft version and pick Java 17, 21, or 25. Helix cannot tell
  what an arbitrary JAR contains, so custom servers get no marketplace and no
  automatic updates; replace the JAR through Files after a backup. Extra import
  folders are set with `native.custom_artifact_roots`; `/` is never allowed.
- **Start with a modpack** creates a server from a Modrinth or CurseForge pack.
  See [Modpacks](#modpacks).

Memory for Minecraft is 1–64 GiB. For a
modpack, Helix suggests an amount from the loader and the host's free memory
until you choose one yourself.

### V Rising

Helix builds `helix-vrising-runtime:1` the first time and installs the server
with SteamCMD. **Show on the V Rising server list** is on by default. It writes
`ListOnEOS`, `ListOnSteam`, and `HideIPAddress` in
`save/Settings/ServerHostSettings.json`, so friends can join from the in-game
browser through EOS without a port forward. Direct Connect to your public address
still needs the UDP game and query ports forwarded. You can change listing later
on Overview; a running server needs a restart to pick it up. The first install
often takes 10–30 minutes. Player counts are not queried and there is no command
console. Memory is 2–24 GiB.

### Valheim

See [Valheim](https://github.com/Riqqqque/Helix/wiki/Valheim). It uses two UDP
ports, the game port and the next one. Memory is 1–16 GiB.

### Terraria

Helix builds `helix-terraria-runtime:1`. Vanilla downloads the publisher's
dedicated server zip; tModLoader installs Steam app 1281930. Edit
`serverconfig.txt` in Files, drop `.tmod` files in `mods/`, and restart. Memory is
512 MiB to 8 GiB.

### Palworld

Helix installs the dedicated server from Steam. Listing on the community server
browser is on by default. Direct Connect needs the UDP game and query ports
forwarded. Palworld needs 8 GiB of memory or more to run well; the range is
4–32 GiB.

### Other Steam and dedicated games

Satisfactory, Project Zomboid, 7 Days to Die, Rust, Sons of the Forest, Factorio,
Don't Starve Together, and Vintage Story share one create flow. Helix reserves
the consecutive ports each game needs, asks for passwords, tokens, world name, or
seed where the game uses them, and offers **Show on the server list** where the
game has one. Sons of the Forest runs under Wine, which adds startup time and
memory. Each game has its own memory range in the dialog.

## The server page

Open a server to see its header (status, Start, Stop, Restart, Kill), notices, and
tabs. Tabs that do not apply to a game are hidden.

| Tab | Shown for | What it has |
| --- | --- | --- |
| Overview | All | Join addresses, Ports card, server details, start after boot, memory and CPU |
| Console | Minecraft, Hytale, Valheim | Live console with retained history. Valheim shows output only. |
| Settings | Minecraft, Valheim | Settings form |
| Files | All | Host file browser rooted at the server folder. Stop the game before editing because these changes are immediate. |
| Backups | All | See [Backups](https://github.com/Riqqqque/Helix/wiki/Backups) |
| Logs | All | Recent container output |
| Performance | All | CPU, memory, TPS for Minecraft |
| Add-ons | Calcite | Modrinth data packs for the default world. Stop the server before installing. |
| Players | Minecraft | Players, sessions and activity over time |
| Marketplace | Paper-family and mod-loader Minecraft servers | Plugins or mods. Named **Mods** for Hytale and Valheim. |
| Advanced | All | Runtime identity, server software, copy to another server, memory and CPU, **Check for update**, **Remove server** |

Above the tabs the page can show:

- **Busy: …** when a job holds the server, for example `Busy: a backup. New
  actions wait in line until it finishes.`
- **N file changes waiting for a restart** when changes were staged through the
  server API. See [Deploying File Changes](https://github.com/Riqqqque/Helix/wiki/Deploying-File-Changes).
- The modpack update banner for modpack servers.
- **Sign in to Hytale** while a Hytale server waits for a sign-in.

### Explore Java worlds

With server management access, open **Files** and select **Explore world files**.
Choose a world folder, dimension and region. For servers that split worlds into
separate folders, select each folder in turn. Helix recognizes legacy worlds,
the [Java 26.1 storage layout](https://www.minecraft.net/en-us/article/minecraft-java-edition-26-1)
and custom dimensions directly under a namespace. The size shown is for listed
Anvil region files only. Expand **player saves** for UUID filenames and sizes.
The explorer does not open player data.

Select a nearby region in the overhead grid to center it. Color shows the
region file size. The second map shows the 32 by 32 chunks in that region.
Click a square or use the X and Z sliders to see a chunk's block coordinates,
allocated space and last save. The map shows saves, which can happen without
a player visiting. Helix reads only the selected region's 8 KiB header.
If a save changes the file during a read, select **Refresh**.

Opening Files alone does not scan a world. The read-only explorer checks up to
400 root entries, 32 pages of 200 entries per world, 1,600 files per region folder
and 1,000 per player folder. Partial results are labeled. Restricted entries and
links are skipped.

### Players

Minecraft servers have a **Players** tab that shows who plays and when. Pick a
range from 24 hours to a year; every number below follows it.

- **Headline numbers:** players online now, the most at once, the average while the
  server was up, how many different players joined (and how many were new), total
  hours played, and uptime. Each compares with the period before it once there is
  enough history.
- **Players online:** the count over time. Striped areas mean the server was
  offline, and blank areas were not measured, so downtime is never shown as zero
  players. Open **Show these numbers as a table** for the exact values.
- **When players are on:** the average for each day and hour over the last four
  weeks, in your local time, with the busiest time spelled out in words.
- **Who played:** each player's time played, sessions, and when they were last and
  first seen.

Helix measures this on the host, once a minute, whether or not the dashboard is
open. The count comes from the same status ping a Minecraft client uses. Names and
session times come from the server's own join and leave messages, so chat cannot
fake them, and a session whose leave message never appeared (after a crash, for
example) ends when the count reaches zero or the server stops.

Counting starts when you install 1.13.0; earlier history is not filled in. Data is
kept for 24 months in Helix's state folder. Other games do not report players to
Helix yet. A server with `hide-online-players` turned on reports zero, so the count
will show zero even when people are playing.

### Console

The console opens at the newest output and follows it until you scroll away. The
host records output even when no browser is open, across restarts, up to the
configured size limit. Minecraft commands go through RCON on `127.0.0.1` only.
That port is for the host talking to itself; it is never published to the LAN or
the internet, and Advanced shows it as **Console: Loopback only**. Helix filters
out the RCON connect and disconnect lines its own TPS sampling would add, and
**Hide Helix status checks** (on by default) hides any that remain.

The **Live updates** switch pauses or resumes the live view. The host keeps
recording either way. If you switch servers with an unsent command, return
to the original server’s Console to pick up the draft. Reloading the page
or leaving Servers clears in-memory drafts.

Console and Logs show colors like a terminal: ANSI colors from the server,
Minecraft `§` color codes in command replies, and, for plain lines, warnings in
yellow and errors and stack traces in red. Since 1.11.0, Minecraft servers send
colored output (`-Dterminal.ansi=true`), so plugin colors show up too.

The TPS column for native Minecraft is a short `/tps` sample over the same RCON
channel. Paper, Purpur, Folia, Leaves, Pufferfish, and some plugins report a
number. Vanilla and most Fabric, Forge, and Quilt servers show a dash.

## Starting, stopping, and jobs

Start, Stop, Restart, Back up now, Update, and Kill run as background jobs. A job
keeps running if you close the page, and job records survive a broker restart. A
job that was running when the broker stopped is reported as failed with the stage
it had reached. When the notification disappears, open the
[bell menu](https://github.com/Riqqqque/Helix/wiki/Dashboard-and-Home#the-bell-menu)
to check progress or review the result.

### What each action waits for

| Action | What Helix does |
| --- | --- |
| Start | Installs staged file changes, starts the container, and waits until the game is ready. Then checks that saved Minecraft settings were not overwritten. |
| Stop | Stops the server cleanly (see below). |
| Restart | Stops, installs staged changes, starts, and waits until ready. |
| Kill | Sends SIGKILL to the container right away. Unsaved progress can be lost. Asks for confirmation. Not available for imported AMP servers. |
| Back up now | See [Backups](https://github.com/Riqqqque/Helix/wiki/Backups). |
| Update / Check for update | See [Updates](#updates-and-version-changes). |

"Ready" means:

- **Minecraft:** the server answers a Minecraft status ping on its game port,
  which happens after Paper prints its `Done (…)!` line. Pumpkin must also answer
  on its Bedrock port. Helix waits up to 6 minutes, or 20 minutes for a modpack.
  If the server exits, restarts, or runs out of memory first, the job says so and
  includes the relevant startup output.
- **Every other game:** the game's runtime writes a ready marker once the server
  prints its own startup message. Helix waits up to 20 minutes.

Stopping:

- For **JVM Minecraft and Calcite**, Helix requests `save-all flush` and waits
  up to 30 seconds for confirmation. If the console cannot confirm the save,
  the broker logs a warning and still requests a normal shutdown.
  Helix waits up to about three minutes for the container to exit. The job
  reports if shutdown is still underway. Docker lets the server finish with
  no forced-kill deadline. Use **Kill** only as a last resort.
- **Pumpkin:** the same clean container stop, without the `save-all flush` step.
- **Valheim:** up to 120 seconds to save and exit.
- **Hytale:** up to 100 seconds, so its own 90-second shutdown can finish.
- **Other games:** up to 45 seconds, after which Docker stops the process.

### Busy servers and jobs waiting in line

Only one job changes a server at a time. Actions, updates, restores, installs,
deploys, and transfers wait in line behind each other instead of failing, for up
to 30 minutes. While a job waits, its stage names what it is waiting for, and the
server page shows the **Busy:** notice.

File reads never wait. File writes through the API can run side by side, but wait
a few seconds at most for a backup, restore, update, or lifecycle action; if the
server stays busy, they fail with the name of the operation that holds it and
since when.

## Settings

### Minecraft settings

Flip a switch or edit a value, then choose **Save settings** to apply it on the
next restart, or **Save & restart** to do both. The ordinary Restart button does
not apply unsaved edits. Fields that need a restart are marked, and the page keeps
a pending-restart state after you save. Controls are locked while saving, and the
editor keeps unsaved drafts during background refreshes. You can switch
to another server and return to the original server’s Settings to continue
editing. Save before leaving Servers or reloading the page.

Helix protects saved settings against shutdown rewrites and checks the file
values after startup. If a mod or startup script overwrites a setting, the job
names it instead of reporting success.

- **Allow flight** stops flight-related kicks. It does not let Survival players
  fly.
- Minecraft 1.21.9 and newer use the `pvp` game rule instead of the old property.
  The panel shows the console commands to read or change it.
- **Game mode** is the default for new players. Existing players and world
  difficulty can also be controlled by world data or plugins.
- The game port can be changed here. Helix rebinds the container right away,
  skips ports AMP already claims, and removes public access on the old port.

Calcite uses `server.properties` for common options and `calcite.properties`
for its own settings. See the [Calcite guide](https://github.com/Riqqqque/Helix/wiki/Calcite).
Pumpkin uses `pumpkin.toml`. See [Pumpkin](https://github.com/Riqqqque/Helix/wiki/Pumpkin).
Other games are configured through their own files in Files, or through Valheim's
Settings tab.

### Memory and CPU limits

**Allocated memory** and **CPU cap** are on Overview and Advanced. Saving either
recreates the container with the new limits and starts it again if it was
running, so players are disconnected briefly.

- Memory ranges per game are listed under [Creating a server](#creating-a-server).
  For JVM Minecraft, the setting is also the Java heap (`-Xmx`); the container
  gets about 1 GiB more for Java's own overhead.
- The CPU cap is off, or 0.25 to 128 cores.
- Type memory the way you think of it: `6G`, `6.5 GB`, `6144`, or `512 MB` all
  work, and the field lists common sizes. A bare number under 256 means GiB.
  Minecraft allows 1 to 64 GiB.

The Servers page warns when the servers' memory settings add up to more than the
machine has, and the memory setting shows the same warning before you save.
Allocating more than the machine has works only while the servers are not all
busy at once. When they are, Linux stops one of them to free memory. See
[Game Hosting and Capacity](https://github.com/Riqqqque/Helix/wiki/Game-Hosting-and-Capacity#memory).

### Custom Java flags

JVM servers accept Java flags through the API. Calcite and Pumpkin run
without a JVM and reject these flags. To customize a JVM server, use
`set_custom_jvm_flags`. They apply on the next start or restart and come after
Helix's flags. See the
[Automation API](https://github.com/Riqqqque/Helix/wiki/Automation-API#resources-and-ports).

### Start after the host boots

**Start after the host boots** is on by default when you create a server. On, the
container uses Docker's `unless-stopped` restart policy: if it is running when
Linux or Docker restarts, it comes back by itself. A server you stopped stays
stopped, so stopping a server is enough to keep it off across a reboot. Off, it
stays stopped after a restart until you press Start. The toggle works whether
the server is running or stopped. Changing
it does not start or stop the server now. You can change it on Overview or in
**Settings → Helix data**. This is separate from **Settings → Host integration**,
which covers the Helix dashboard and gateway containers.

### Server icons

Every native or imported server can use a Helix preset or your own PNG or JPEG.
The browser crops and resizes it and uploads at most 512 KiB. **Restore default** brings back the game icon, including for modpack servers. Helix keeps your custom uploads and preset choices until you change them.

## Ports

### Join addresses

Overview shows **Your address** (a domain or address you type in yourself), the
LAN address, a Tailscale address when one is detected, and the public address
plus game port when a WAN address is known. **Copy** copies any of them.

**Your address** is only for convenience: enter something like
`play.example.com` or `play.example.com:25565` with **Add**, and Helix keeps it
with the server and shows it with a copy button. Helix does not create DNS
records or check that the address points at this host. The API returns it as
`custom_address` in the server details.

### The Ports card

The game port is shown with its real protocol: TCP for Minecraft Java, UDP (QUIC)
for Hytale, UDP for most Steam games. Helix manages it.

**Add port** opens another port for something inside the server that listens on
its own, such as a voice chat plugin, a web map, or Bedrock players through
Geyser. Each extra port is published on the host with the same number inside the
container, as TCP, UDP, or both. A server can have up to 16 extra ports, each 1024
or higher, with a label of up to 40 characters.

Presets match the software:

| Software | Presets |
| --- | --- |
| Paper, Purpur, Folia, Leaves, Pufferfish | Simple Voice Chat (UDP 24454), BlueMap (TCP 8100), Dynmap (TCP 8123), Geyser (UDP 19132), with their `plugins/` config paths |
| Fabric, Quilt, Forge, NeoForge | The mod versions, with their `config/` paths |
| Vanilla, Calcite, Pumpkin, Hytale, other games | None; add the port the mod or tool documents |

**Save ports** recreates the container and restarts the server, so players are
disconnected for about a minute. The port must be free on the host; if another
program uses it, Helix says so. Set the same port in the plugin's own config, and
forward it on your router for players outside your network. Ports you added but
did not save stay on the card until you save or discard them.

### Port pools

**Port pools** on the Servers page sets each game's ranges and optional priority
ports. Automatic allocation tries the priority ports first, then each range in
order, skipping ports assigned to another Helix server, ports AMP claims, and
ports already in use on the host. Up to 32 ranges, 256 individual entries, and
4,096 unique ports are accepted. The summary shows capacity, assigned ports, and
the next free candidate.

### Public internet

Choosing **Public** at create time, or **Prepare host firewall** later, adds the
game's exact rules to UFW when UFW is already active. It does not turn UFW on and
never changes your router. **Remove Helix host rules** removes only the rules
that server owns. Opening a server to the internet needs the
`network.firewall.write` permission.

For players outside your network, forward the game ports in your router to the
host's LAN address:

- Minecraft Java and Terraria: the TCP game port.
- Pumpkin: TCP for Java, plus TCP and UDP for the Bedrock port.
- Hytale: the UDP game port.
- Valheim: the UDP game port and the next one.
- V Rising and Palworld: the UDP game and query ports.
- Other games: the ports listed on the Ports card.

Forward the game ports, never the Helix dashboard. Skip forwarding for LAN-only
play. Test from another network: host rules alone do not prove internet access,
and CGNAT or an upstream firewall can still block it. For Minecraft, turn on the
whitelist to control who joins.

### Server-list visibility

Some games can list your server in their in-game browser: V Rising (**Show on the
V Rising server list**), Palworld (**Show on the Palworld community list**),
Valheim (Settings), and the shared-flow games that have a list. Listing is
separate from firewall rules and router forwarding.

You can also hide the whole **Servers** page in Settings. Hiding it does not stop
any running server.

## Updates and version changes

### Minecraft: three choices

Open **Advanced → Server software**, pick one choice, tick the confirmation, and
start:

| Choice | What it does |
| --- | --- |
| **Update build** | Installs the newest build of the Minecraft version you already run. If you already have it, Helix says so and changes nothing: no backup, no restart. |
| **Change version** | Moves to a newer Minecraft version. Check that your plugins and mods support it first. Downgrades are refused because they damage worlds. |
| **Repair files** | Downloads the exact version and build you have again and rebuilds loader libraries, for a damaged or edited server JAR. |

Helix downloads and verifies the new files first, then stops the server and makes
a full backup. A running server is started on the new files and checked; if it
does not become ready, Helix restores the whole backup, including worlds and
settings. A stopped server stays stopped, so start it yourself and restore from
**Backups** if that start fails.

- [Calcite](https://github.com/Riqqqque/Helix/wiki/Calcite) uses a pinned nightly.
  Software updates and runtime repair are disabled for this build.
- Pumpkin tracks releases, so it offers **Change release** and **Repair files**.
- Modpacks keep their Minecraft and loader versions together; update them with
  the modpack banner. **Repair files** still works.
- Custom JARs have no publisher feed; replace the JAR through Files after a
  backup.

### Test a temporary clone

For a stopped managed Java server, choose **Advanced → Test a clone**. Requires
server management and backup management access. Helix copies installed runtime
files, selected configuration and add-ons to private storage. It uses the existing
EULA file, a loopback address, no network access and no published ports.
The test checks startup twice, then removes the clone. It never registers a
second server or touches the original game files. Pending file edits must be
resolved first.

The default is a fresh world. Vanilla, Fabric, Quilt, Forge and NeoForge can opt
in to a separate copy of a single default `world` folder, including player saves.
Plugin servers use a fresh world. Custom JARs, Calcite and Pumpkin are excluded.
A clone omits custom JVM flags, server connection settings and external services.
It cannot test add-ons that require network access or missing loader downloads.

Limits are 40,000 entries, 1 GiB for the runtime and any world copy together,
a separate 12 GiB mod allowance and 2 GiB free disk reserve. Links and special
files in copied folders stop the test. The server remains stopped.

### Test a modpack update

For an available tracked release, choose **Test update** and then **Start
isolated test**. The server needs to be stopped with no pending edits, a matching
pack inventory and an existing accepted Minecraft EULA. The trial never stops
your game, changes your EULA or installs an update.

Helix checks both release IDs, prepares the same verified publisher files used
for a real update, checks conflicts and copies eligible local mods, configs and
scripts into temporary storage. Downloads and loader setup require network
access. The actual modded test starts offline without published ports, using a
fresh world and default JVM flags. Two successful Minecraft status checks are
required. Follow progress in **Activity**.

This uses temporary disk, CPU and memory. The trial can fail if a mod needs
internet access or the runtime and generated files exceed the trial's 1,536 MiB
temporary filesystem. It cannot validate migration of an existing world.
**Back up and update** checks the latest compatible release again and retains its
own backup, validation and rollback steps.

### Other games

For V Rising, Terraria, Palworld, Hytale, and the shared-flow Steam games,
**Check for update** on Advanced restarts a running server so its runtime can
fetch the current game build on start (SteamCMD for Steam games, the Hytale
Downloader for Hytale). Vanilla Terraria uses a fixed publisher download. A
stopped server is left alone and checks on its next start. Valheim updates from its Settings tab instead; see
[Valheim](https://github.com/Riqqqque/Helix/wiki/Valheim#updates-and-repair).

### Runtime repair and upgrades

When Helix ships a newer runtime image for a game, an older server keeps its old
container until you upgrade it. Stop the server, then choose **Check for update** on
Advanced. Helix builds the new image, checks that the old container
is really this server's, and recreates it. If that fails, Helix puts the previous
container back; the server's data is not touched.

## Marketplace

The Marketplace tab installs plugins and mods that match the server's software,
loader, and Minecraft version. Toggle **Modrinth** or **CurseForge**.

- Modrinth needs no key.
- CurseForge needs an API key in **Settings → Catalogs** (from
  [console.curseforge.com](https://console.curseforge.com/)). Keep the host on a
  normal home internet connection: VPS and VPN exits are often blocked with an
  empty 403. The key is still saved when that happens.

What each server gets:

| Server | Content |
| --- | --- |
| Paper, Purpur, Leaves, Pufferfish | Plugins (CurseForge lists them as Bukkit plugins) |
| Folia | Only plugins that declare Folia support |
| Fabric, Quilt, Forge, NeoForge | Mods for that loader |
| [Calcite](https://github.com/Riqqqque/Helix/wiki/Calcite#add-a-data-pack) | **Add-ons** installs Modrinth data packs for the default world only. Stop first and start manually. |
| Vanilla, custom JAR, Pumpkin | No marketplace |
| Hytale | CurseForge mods (the **Mods** tab) |
| Valheim | Thunderstore packages (the **Mods** tab) |

A missing or negative Modrinth server-side flag is shown as a warning, not a
block. Project pages render the catalog description with scripts removed and only
HTTPS images from known hosts.

### Installing plugins and mods

**Install** on a search card, or **Review installation** on a project page, runs
as a job. Helix picks a compatible release (open the project to choose another),
adds required dependencies, verifies every file, and writes it into `plugins/` or
`mods/`. Optional dependencies are listed but never added. The server keeps
running; restart it when you want the new files loaded, or tick **Restart now and
check it starts** in the install dialog. Helix then stops the server before the
files change, starts it, waits until it is ready, and puts the previous files back
if it does not come up. This path does not take a backup, so back up first for anything risky. After a successful install the card
shows **Installed**.

Project artwork comes through Helix's own image proxy, which checks the exact CDN
path and image type and keeps recent images in memory for 30 minutes. Search
results and project details are fetched live from the catalog each time.

## Modpacks

**Start with a modpack** creates a new server from a Modrinth `.mrpack` or a
CurseForge pack. A modpack is never dropped onto an existing world.

- Modrinth packs are checked against the hashes in the pack index. Downloads have
  a 768 MiB safety cap.
- CurseForge packs need the API key. When the chosen release has an official
  server pack, Helix uses it, checks its catalog length and SHA-1, and validates
  the whole ZIP before extracting. Without one, choose a release that has server
  files. A failed catalog lookup never triggers a client install.
- Both pin the exact loader version the pack was built with (Fabric, Quilt,
  Forge, or NeoForge), even when the loader's publisher no longer marks that
  version as the newest stable one, and start an isolated server. A large first boot
  can take several minutes; Helix waits up to 20 minutes and shows the latest
  startup output if the game port never opens.

### Smart import

Choose the catalog first to keep tracked updates. If you have a client
installation, drop its folder or the mods and config folders together onto
**Smart import**. You can also supply a ZIP up to 2 GiB. A ZIP uploads in
full. Review it first for private data. Use only trusted files because mod JARs
run code on the server. Helix extracts top-level mod JARs and supported config
and defaultconfigs files. Worlds, launcher profiles and start scripts stay out.

If the instance identifies a CurseForge release, choose the matching publisher
pack for tracked updates. Choosing local files instead installs the supplied
mods with the exact Minecraft and loader versions you confirm. Local imports
have no catalog association. You can update the runtime separately.

For an existing Fabric, Forge, NeoForge or Quilt server, stop the server,
resolve pending file changes and open **Files**. Drop an instance folder,
mods, a ZIP, loose JARs or config files. Config-only changes are supported
here. A loose JAR goes to mods, even when dropped in config. Existing files
outside the reviewed changes stay in place. Use the tracked updater to
change a publisher pack version. A local overlay keeps the current loader
and catalog association. Changing publisher-managed JARs can cause later
updates to pause on a conflict.

Review additions, replacements, ignored paths, disabled files, quarantined
JARs and warnings. Helix checks changed JAR contents and metadata. It keeps
broken archives and incompatible loaders out of the active mods folder.
An existing file is preserved if its proposed replacement is set aside.
The review expires if the relevant files change. No installation happens
until you approve it.

Helix tests approved local files on a temporary world with no published ports
or external network. A clean launcher may download required dependencies
separately. Two successful game status checks are required. Mods needing
network access or writes to the mods folder may fail this trial. Use trusted
mods and check config contents for secrets. This is a compatibility check,
not a malware scanner or a test of your existing world.

For an existing server, the trial runs before the verified recovery backup
and the atomic directory swap. The server stays stopped. A failed trial or
backup leaves its files in place. If persisting the swap fails, Helix tries
to swap back immediately. The result includes a backup ID for restoring the
previous state if a problem appears later. Ordinary starts skip import checks.
Direct host writes, Storage and automation file writes bypass Smart import.

During installation and tracked updates Helix reads staged JAR metadata. It
moves confirmed client-only files into disabled-mods outside the active mods
directory and checks dependencies before excluding anything. This includes
Euphoria Patcher in the ATM10SKY 2.5.0 server pack. Unknown or mixed-purpose
files stay in place. Review the reported warnings. Regular starts skip this scan.

Only a fresh manual import can retry once, from the original ZIP, when an
early failure identifies a specific client mod and its metadata corroborates
the error. After startup, Helix waits three seconds and probes the new server
again. A successful connection does not guarantee every feature of a modpack
works. Existing worlds retain the backup and recovery path below.

### Updating a modpack

When you open a modpack server, Helix checks its Modrinth or CurseForge project
for a newer stable release on the same Minecraft version and loader. If there is
one, the banner offers **Back up and update**. Helix never updates a pack on its
own.

The dialog highlights the current step. The percentage tracks these steps,
so a large download or a slow game startup can take much longer than the
other steps.

| Step | What Helix does |
| --- | --- |
| Prepare | Downloads and verifies the release in a separate folder and prepares the loader. |
| Check | Confirms the server’s identity, stops the game if needed and checks local files. If you replaced a managed mod or loader JAR yourself, Helix stops the update and reports the conflict. |
| Backup | Creates and verifies a full safety backup before replacing any pack files. |
| Apply | Replaces pack files while keeping worlds, player data, `server.properties`, allowlists, operator lists, icons and locally edited configuration. |
| Startup | Protects the safety backup while it waits up to 20 minutes for the game to answer. Checks that the game stays running and answers a second status request. |
| Finish | Restores the restart policy and applies backup retention rules. A server that was stopped before the update stays stopped. |

During a long step, compare **Last progress** with **Last reply**. A recent
reply confirms the dashboard can still reach Helix. If the dialog shows
**Checks paused**, select **Resume status check** to follow the same job.
You can also check the result in the [bell menu](https://github.com/Riqqqque/Helix/wiki/Dashboard-and-Home#the-bell-menu)
before retrying.

If startup fails, the dialog shows **Recovery** while Helix attempts to
restore the full backup and the previous running state. If the result reports
incomplete recovery, keep the safety backup and recovery files. Check the
reported error before starting the server or retrying the update.

Upgrading Helix leaves installed modpacks unchanged. To retry a failed update
after a confirmed rollback, choose **Back up and update** again. Create a
separate server when moving to another Minecraft version or loader.

## Imported AMP servers

AMP stays separate. Helix can show an AMP instance's identity, status, players,
ports, and console data, and run the lifecycle actions the adapter supports.

- AMP Idle (sleep) is not shown as online. Helix offers **Start** to wake it.
- There is no Kill; use Stop here or kill from the AMP panel.
- Back up asks AMP to make its own backup. Restore, files, console commands,
  settings, and updates stay in AMP.
- **Open AMP** uses the configured public panel port.
- **Hide** removes an import from this browser's list without touching AMP.
  **Forget here** in **Removed and hidden** also stays in this browser.
  **Settings → Helix data** can bring it back.
- Helix never deletes an AMP instance. If AMP goes away, its imports show as
  unavailable and can be cleared.

To manage an AMP world fully in Helix, stop it and copy it into a new native
server. See [Copy a server into Helix](https://github.com/Riqqqque/Helix/wiki/Server-Migration).

## Removing and restoring servers

**Remove server** on Advanced asks you to type the server's exact name. Helix
stops and removes that server's container and moves its folder, backups, and
console history into **Removed and hidden**. Nothing is deleted yet.

From **Removed and hidden** you can:

- **Restore** the server. It comes back stopped, with its backups.
- **Delete forever** after typing the exact name again. That wipes the world,
  its Helix backups, and its console history, and cannot be undone.

Helix never empties **Removed and hidden** on its own. (The backup trash of an
active server is different; it expires after 7 days by default. See
[Backups](https://github.com/Riqqqque/Helix/wiki/Backups#automatic-expiry).)
None of this is an off-machine backup.

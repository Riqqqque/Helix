# Dashboard and Home

This page covers the Helix dashboard itself: the sidebar and top bar, every
page, the Home layout editor, themes and colors, how preferences sync, and the
Settings page. Game servers have their own guide in
[Servers and Marketplace](https://github.com/Riqqqque/Helix/wiki/Servers-and-Marketplace).

## Layout of the dashboard

| Area | What it holds |
| --- | --- |
| Sidebar | The page list, an **Arrange** button, **Settings** pinned at the bottom, a connection dot, and a **Help** link to this wiki. |
| Top bar | Host name and current page, [Quick switch](#quick-switch), the time of the last update, the bell menu, a refresh button, the theme menu, and your account menu with **Sign out**. |
| Background activity | Notifications in the lower right disappear automatically. Open the [bell menu](#the-bell-menu) to check running jobs. |

Each page has its own address after `#`, for example `#storage` or
`#servers`. An empty fragment opens Home, so a bookmarked dashboard lands on
Home. Pages load on first use; hovering a sidebar link preloads it.

### Quick switch

Select **Quick switch** in the top bar or press **Ctrl+K** (**Cmd+K** on
macOS). Type part of a page name, server name or server software name.
Select a result or press **Enter** to open the first match. Press **Esc**
to close the list without leaving your current page.

Quick switch respects hidden pages and imported servers. Hiding **Servers**
also removes game servers from the list. The keyboard shortcut is inactive
in form fields and dialogs, on the Terminal page and in Home’s full-screen
view.

While you switch between game servers, each keeps its own unsent console
command and unsaved Minecraft settings in memory. Save your changes before
leaving Servers or reloading the page.

### The bell menu

Select the bell to check progress or review results for installs, backups
and updates. The browser keeps up to 24 recent jobs for your account for
up to seven days. You can dismiss finished jobs.

For a running job, **Last progress** shows how recently the job reported
an update. **Last reply** shows when the dashboard last heard from Helix.
A recent reply means the dashboard can still reach Helix. Some steps,
such as installing a loader, can hold the same percentage for several
minutes. If you see **Status delayed**, check the connection and confirm
the job result before submitting another request.

A notification appears in the lower right for eight seconds when a job
starts. Progress updates leave that timer alone. When the job finishes,
a new notification lasts eight seconds for success or twelve for failure.
Closing the notification leaves the job running. If you reload the page,
Helix reconnects to running jobs.

The bell also lists notices, such as a mount over 90% full. **Open** goes to the
related page. Closing a notice hides it in this browser only. Other browsers
and other people still see it. **Settings → Helix data → Dismissed notices →
Show them again** brings hidden notices back.

### Refreshing

Host data refreshes every five seconds by default. Change it under **Settings
→ Live data**: 1, 2, 5, 10, or 30 seconds. Polling pauses while the tab is
hidden. The top-bar refresh button asks for a fresh snapshot right away.

## Pages

| Page | Address | What it shows | Needs |
| --- | --- | --- | --- |
| Overview | `#overview` | Live host summary: CPU, memory, Helix's own footprint (dashboard containers and broker, games excluded), storage, servers, services, network, and every Docker container. An optional live-graphs toggle. | signed in |
| Home | `#home` | Your own grid of widgets. See [Home](#home). | signed in |
| Storage | `#storage` | Drive cards, the space analyzer, and the file manager. See [Storage and Files](https://github.com/Riqqqque/Helix/wiki/Storage-and-Files). | `storage.files.manage` to change files |
| Network | `#network` | Interfaces (Docker bridges and loopback folded away), the routing table, listeners, Docker port bindings, UFW, and game port pools. See [Network, Host, and Updates](https://github.com/Riqqqque/Helix/wiki/Network-Host-and-Updates). | `network.firewall.write` to change rules |
| Host | `#host` | Host facts, Linux package updates, **Update Helix**, systemd services, top processes, and Docker containers. | `system.power` for reboots |
| Security | `#security` | Host hardening, firewall and SSH facts, recommendations, and the few Helix switches that need a typed confirmation. See [Security and Recovery](https://github.com/Riqqqque/Helix/wiki/Security-and-Recovery). | `system.settings.write` to change |
| Terminal | `#terminal` | A real Linux shell as one non-root user. See [Hooks and Terminal](https://github.com/Riqqqque/Helix/wiki/Hooks-and-Terminal). | `terminal.open` |
| Machines | `#machines` | Other computers on your rack: probes, Wake-on-LAN, reboot, power off, SSH. See [Machines](#machines). | `machines.view`, `machines.manage` |
| Servers | `#servers` | Native and imported game servers. | `games.manage` to change |
| Hooks | `#hooks` | Connected services such as Plex, Jellyfin, Tailscale, Docker, and AMP. | `system.settings.write` to act |
| Strands | `#strands` | Installed extensions. See [Building Strands](https://github.com/Riqqqque/Helix/wiki/Building-Strands). | `system.settings.write` to install |
| Globe | `#globe` | A world map of this host and its connections. Hidden until you add it. See [Globe](#globe). | signed in |
| Settings | `#settings` | Dashboard and account settings. See [Settings](#settings). | signed in |

### Arranging pages

Choose **Arrange** in the sidebar, or use **Settings →
Navigation**, to:

- move a page up or down;
- hide a page; or
- add a hidden page back.

Hidden pages keep their place, so adding one puts it back where it was.
Settings always stays at the bottom. Hiding **Servers** turns off the game
server dashboard but leaves running servers alone. **Reset pages** restores
the factory order with Globe hidden.

## Home

The summary above the widgets shows CPU, memory and root disk usage, plus
game server status when available. **Full screen** and **Customize** hide
the summary to give the widgets more room.

To add a link, select **Add shortcut** above the grid, enter a name and web
address, then select **Add shortcut** again. Use **Customize** to move it.

### First Home

A new owner starts with one Home called **Main**: a clock, weather, host pulse,
servers, storage, and a **Scratchpad** note. Home greets you by the display
name from owner setup. You can type a city into the weather widget and write
in the note without entering layout mode. Nothing is pre-filled with a fake
city or demo server.

### Widgets

| Widget | Shows | Minimum size (columns × rows) |
| --- | --- | --- |
| Clock | The time and date. | 2 × 2 |
| Host pulse | CPU, memory, load, uptime. | 2 × 3 |
| Live graphs | CPU, memory, and load drawn from samples kept in this browser. Helix has no timeseries database. | 4 × 4 |
| Servers | Up to five servers, with live servers first. Select a server to open it or **View all** for the full list. | 2 × 3 |
| Storage | Mounts and free space. | 2 × 3 |
| Docker | Every container on this host. | 2 × 3 |
| Weather | A five-day forecast for a city or postal code, in Celsius or Fahrenheit. | 3 × 3 |
| Notes | Up to eight named pages of text. | 2 × 3 |
| Shortcut | A link to any `http://` or `https://` address, opened in a new tab. | 1 × 2 |
| Strand | An installed, enabled Strand that declared `helix:ui.widget`. | 2 × 3 |
| Globe | The same country-level map as the Globe page. | 4 × 5 |

Weather comes from Open-Meteo through `helixd`, which caches each answer for
ten minutes. Your browser does not contact Open-Meteo directly.

Shortcut icons are fetched by your browser from the public
[dashboard-icons](https://github.com/homarr-labs/dashboard-icons) set on
`cdn.jsdelivr.net`, matched by the icon name, the app name, the host name, or
the port. For a custom icon, use an HTTPS image address. Browsers can block
an HTTP image on a secure page. If no icon loads, the tile shows the first
letter of its name.

### Shortcut folders and local listeners

Use **Add shortcut** or a shortcut’s widget settings to enter an optional
folder such as `Media/TV`. Choose a folder above the grid to see just those
shortcuts, including its subfolders. **All widgets** returns to the full Home.
Folders can be four levels deep with a combined limit of 96 characters.
Clearing the folder moves a shortcut back to the top level.

A dot on a shortcut means the latest host inventory reported a matching TCP
listener for that local IP address and port. Helix does not visit the URL or
test whether the application answers. A missing dot can also mean a hostname
was used, a host port was omitted from inventory or data is stale.

### Local service shortcuts

Open **Customize → Add widget → Local services** to find Plex, Immich, Seerr,
Jellyfin, Jellyseerr and Overseerr on this host. Choose a private address
if the host has several, review the HTTP address and select **Pin**. A running
Docker image must publish the app's TCP port, or a matching process must
listen on its standard port. Host port mappings are supported. Use a manual
shortcut for reverse proxies, HTTPS or apps that use a different internal port.

A pinned service shows **Listening** when the host reports a matching TCP
socket, **Published** when only Docker reports the mapping, or **Unknown**
when neither can be confirmed. Unknown does not mean the app is down. Helix
uses local icons, the existing host inventory and a shared Docker read while
these widgets are in use. It does not scan the LAN, query the app, require
media credentials or report playback activity. Open a shortcut to visit
the service yourself. Editing its URL converts it to a regular shortcut.

### Editing the layout

Choose **Customize**. Home is a 12-column grid with 52-pixel rows.

- **Move:** drag a widget by its title bar or the grip in its toolbar. A
  dashed outline shows where it will land, and other widgets move out of the
  way. Widgets settle upward so there are no gaps above them.
- **Resize:** drag the bottom-right corner. Sizes snap to whole columns and
  rows, and each widget has the minimum size listed above.
- **Add widget:** opens the list of widget types.
- **Settings (gear):** title, exact width and height, accent color (or
  **Use Home color**), and **Copy to another Home**. Notes also have **Quick
  editing**; Globe has **Data motion**.
- **Remove:** in the widget toolbar.
- **Mobile order** lets you reorder widgets on a narrow screen without
  moving them on the desktop grid. Choose **Use desktop order** to follow
  the grid again. This setting syncs with the Home.
- **Done editing** leaves layout mode. Check the save status before closing the tab.

### Copy and paste

| Action | How |
| --- | --- |
| Copy one widget | Select it, then **Copy** in its toolbar or Ctrl+C (Cmd+C on macOS). |
| Copy every widget on this Home | **Copy all**. This can copy notes and links to your system clipboard. |
| Paste here | **Paste**, or Ctrl+V. Pasted widgets go into the first free spot. |
| Paste onto another Home | **Paste onto another Home**, then pick the Home. |

The browser may block access to the system clipboard.
Helix then pastes from its own saved copy in this browser.

### Import from Homarr

While editing, **Import from Homarr** reads Homarr apps on this host that
already have an `http(s)` address. Current Homarr keeps them in SQLite; older
JSON configs also work. Tick the apps you want and choose **Add N to
<Home>**. They become ordinary Shortcut tiles on the Home you are editing, in
Homarr's order. Re-importing skips shortcuts already on that Home. Homarr
media uploads, notes, and Homarr-only widgets stay in Homarr.

### Several Homes

Choose **Homes** to:

- switch between Homes;
- rename the current Home or change its accent color;
- create a **New blank** Home or **Duplicate** this one;
- **Export** this Home as a `.helix-home.json` file;
- **Import** a Home file (up to 70 KB); or
- **Delete Home** after a second confirmation (**Keep it** cancels).

| Limit | Value |
| --- | --- |
| Homes | 8 |
| Widgets per Home | 32 |
| Widgets across all Homes | 64 |
| Note pages per note | 8 |
| Text across all pages of one note | 7,000 characters combined |
| Stored widget content | 8,000 characters including note metadata and escaping |
| Entire dashboard preference record | 65,536 bytes of serialized JSON |

At least one Home always remains. The size limits apply together. A note
with many line breaks or quotation marks can fill the stored widget before
the text reaches 7,000 characters. Keep a separate copy of a long note
before pasting it into a widget.

### Full screen

**Full screen** hides the sidebar and top bar. Choose **Exit full screen** on
the Home page to bring them back.

### Notes

Select the expand icon in a note’s header to open a larger view of the
same pages. **Quick editing** in the widget settings controls whether
you can type there. Close the dialog to return to the grid.

Choose **Preview** for simple Markdown. Start a line with `# ` for a
heading, `- ` for a bullet, or `- [ ] ` for a task. Use `**bold**`,
`*italic*`, `~~crossed out~~` or backticks for inline code. HTML and
links stay plain text. Checkboxes work when quick editing or layout mode
is on. **Write** returns to the source text.

Choose **Reminder**, enter text and a local date and time, and choose
**Add reminder**. The reminder becomes a task on the current note page.
While this Home is open outside layout mode, due tasks appear above the
grid. Select a task to open its note and check it off in Preview. Due times
follow the device’s local time zone. No notification is sent while the
dashboard is closed or another page is active.

Notes are stored with your other preferences. They are not an encrypted vault.
Addresses and reminders are fine; keep passwords, keys, tokens, and recovery
codes in a password manager.

## Globe

Globe draws this host from its router's public country, then a pin for each
country with established public TCP connections. Connections to game ports
Helix knows (native and AMP) are game-port lines, including pings and join
attempts. Other public connections are outbound lines. Loopback, LAN, CGNAT,
and overlay addresses never appear.

The country lookup happens in the broker. Your browser never receives remote
IP addresses. Lines are solid by default. **Data motion** animates them;
faster dots mean more sessions or queued traffic toward that country, not a
bandwidth meter. Systems set to reduce motion keep solid lines. Country data
is the public NRO whois table (CC0); land outlines are Natural Earth 110m.

## Machines

Machines tracks other computers, such as boxes on a rack, from this host.

1. Choose how Helix signs in:
   - **Helix hub key**: the broker keeps its own SSH keypair and known-hosts
     file. Add the shown public key to the machine's `authorized_keys`.
     Probes, Wake, and power all work.
   - **Password prompt**: the SSH password prompt appears in the terminal.
     Nothing is stored, so probes and power actions are unavailable.
   - **Host SSH config**: uses the terminal user's own `~/.ssh` keys and
     config.
2. Enter a **Label**, **Host or IP**, **SSH port**, **SSH username**, and
   optionally a **Wake-on-LAN MAC** and **Notes**.

Each machine card shows SSH latency, host name, kernel, uptime, load, CPU
cores, memory, failed units, containers, and the busiest processes from its
last probe. Actions are **Reboot**, **Power off**, Wake-on-LAN, and **SSH**.
SSH sessions run inside the same non-root terminal service as the Terminal
page. **Remove machine** forgets the entry and cached probe data; remove the
hub key from the machine yourself.

## Settings

Settings opens with a sync badge: **Dashboard preferences are synced**,
**Saving…**, **Loading…**, or **Preference service unavailable · using the
browser copy**. The cards are:

| Card | What you can do |
| --- | --- |
| Live data | Pick the refresh interval. |
| Game servers | Show or hide the Servers page. Hiding it does not stop any server. |
| Catalogs | Save or remove your CurseForge API key. It is kept in a private file on this host and never shown again. CurseForge also needs this host on a normal ISP address; VPS and VPN exits are often blocked. Modrinth needs no key. |
| Server API tokens | Create, view (after your password), rotate, and revoke tokens for scripts and tools. See [Server API Tokens](https://github.com/Riqqqque/Helix/wiki/Server-API-Tokens). |
| Appearance | Theme and the color control center. See [Themes and colors](#themes-and-colors). |
| Navigation | Order, hide, add, or reset sidebar pages. |
| Helix data | Counts of native servers, imported connections, and removed servers. Per native server: **Start after the host boots**. **Recoverable trash** to restore or delete removed servers. **Forgotten AMP connections** to show them on Servers again. **Dismissed notices** with **Show them again**. |
| Host integration | Docker and broker service state, the dashboard and gateway container restart policies, and **Helix dashboard after boot**. |
| Whole-host reboot | Restart Linux now or on a recurring schedule. A safety check blocks it while players are online or jobs are running. |
| Docker cleanup | Measure Docker's data folder and remove only build cache, dangling images, and unused networks older than the chosen age (one week by default), now or on a schedule. Containers, volumes, and named images stay. |
| Signed-in session | **Stay signed in** on or off. Off means 30 minutes idle or 8 hours total. |
| Owner account | Change the login name, display name, or password. Needs your current password and signs out every session. |

**Start after the host boots** on a native server means the game comes back
after Linux or Docker restarts. It is on by default for new servers and does
not start or stop anything right now. It is separate from **Helix dashboard
after boot**, which only covers the Helix containers.

Removed servers in **Recoverable trash** can be restored. **Delete forever**
erases the world files, their Helix backups, and console history. It is not an
off-host backup.

## Themes and colors

The theme menu in the top bar and **Settings → Appearance** offer:

| Theme | Look |
| --- | --- |
| System | Follows this device: Light or Midnight. |
| Midnight | The default dark palette. |
| OLED | True black surfaces. |
| Light | Light palette. |

The color control center overrides **Accent**, **Text**, and **Panels** with
any hex color, each with its own reset. Only `#rrggbb` values are accepted.

The theme is saved in this browser only. The three colors sync with your other
preferences.

## Recover a previous Home

Open **Recovery → Home history** and choose a saved version. Each time you
change a previously saved Home, Helix keeps a copy of the previous layouts
and widgets in your account's dashboard database. Switching between Homes
or changing unrelated settings does not use a history slot. The version list
contains only save times and revision numbers. Selecting a version loads its
contents. Expand a widget to read its note pages or inspect a shortcut without
visiting the link.

- **Restore** on one widget replaces that widget in its current position.
  A removed widget gets a free position. If its Home was deleted, Helix
  recreates that Home with just the selected widget.
- **Restore Home** replaces the selected layout and all its widgets,
  including any added since that version. This also works for a deleted Home.
- Review the change and choose **Confirm restore**. Other Homes, the active
  selection and account settings stay as they are. If a newer save arrives,
  Helix asks you to review again. Restore waits for current edits to sync
  and refuses a change that exceeds the Home or account limits.

Helix keeps the 48 most recent saved versions plus the earliest version on
each of the last 16 distinct UTC save dates, up to 64 versions per account.
These sets can overlap. A deleted shortcut or note can still appear in those
versions and in backups. History begins with changes made after this feature
is installed. Keep an off-drive [dashboard backup](https://github.com/Riqqqque/Helix/wiki/Security-and-Recovery#backing-up-helixs-own-state)
in case the database itself is lost.

### Protect an unsynced draft

In **Recovery → Home history**, choose **Save encrypted copy** to download
all Homes as they appear in this tab, including edits waiting to sync.
Use a unique passphrase of at least 14 characters. Keep the passphrase
separate from the file. Helix cannot reset it. Check your download by
opening it before closing a tab with important unsaved edits.

**Open encrypted file** reads a `.helix-home` file up to 4 MiB and shows
a preview. Choose a Home or widget and confirm a restore only after reviewing
its contents. Opening the file alone never changes your Homes. If Home sync
is paused, you can still read the preview and copy text.

Encryption and decryption use the browser's Web Crypto API over a secure
connection. The passphrase stays on the device. File encryption protects
that download only. Browser drafts, the dashboard database and older
**Export this Home** JSON files remain separate. Protect those copies too.

## How preferences sync

The state database stores page order, hidden pages, refresh interval,
colors, the Servers toggle and all Homes. Notes and shortcuts travel with
their Home. Check the status below the Home toolbar before leaving.

| Status | What to do |
| --- | --- |
| **Saved to Helix** | The server has accepted the preferences. A new [state snapshot](https://github.com/Riqqqque/Helix/wiki/Security-and-Recovery#backing-up-helixs-own-state) will include them. |
| **Saving…** | Keep the tab open while the save completes. |
| **Changes haven’t synced** | Choose **Export this Home** before closing the tab or clearing browser data. Check your connection to Helix. |
| **Home sync paused** | Export important edits first. Check the Home, widget and size limits above. Free space for both copies only after checking your exports. |

### When two browsers edit the same Home

Helix checks a revision with each save. Switching Homes does not overwrite
another browser's widget edits. If both browsers change the same Home,
Helix tries to preserve the server copy and add the local draft as
**Recovered** followed by the Home name. It does not combine individual
lines of a note.

1. Open **Homes** and compare the original with the recovered copy.
2. Export both before combining changes. These files include the contents
   of notes and the addresses of shortcuts. Store them privately.
3. Keep the merged Home, wait for **Saved to Helix**, and confirm the result
   in another browser. Only then remove a duplicate you no longer need.

If space runs out, keep the editing tab open and export the draft. A
dashboard backup cannot recover an edit that never reached the server.

Some things stay in one browser only: the theme, dismissed notices, the
Overview graphs toggle, Home full screen, terminal text size, and forgotten AMP
connections.

## Keyboard and accessibility

- **Skip to content** is the first focusable link on every page.
- The sidebar and mobile bar mark the current page for screen readers.
- Home editing: click a widget to select it, arrows move it one cell,
  Shift+arrows resize it, Escape cancels a drag. Shortcuts are ignored while
  you type in a field.
- Dialogs keep focus inside until closed.
- Background activity is announced politely as it changes.
- Systems set to reduce motion get no animated Globe lines.

## Phones and narrow windows

- At 900 pixels wide or less, the sidebar is replaced by a bottom bar with the
  same pages plus Settings. It scrolls sideways when there are many pages.
- When the Home grid is narrower than 720 pixels, widgets stack in one column
  in reading order. Settings, copy, and remove still work; widen the window to
  move or resize.

## Related pages

- [Getting Started](https://github.com/Riqqqque/Helix/wiki/Getting-Started)
- [Storage and Files](https://github.com/Riqqqque/Helix/wiki/Storage-and-Files)
- [Building Strands](https://github.com/Riqqqque/Helix/wiki/Building-Strands)
- [Glossary](https://github.com/Riqqqque/Helix/wiki/Glossary)

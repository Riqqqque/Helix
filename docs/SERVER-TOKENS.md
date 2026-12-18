# Server API tokens

Open **Settings → Server API tokens → Manage tokens**. Choose a name, exact
servers, permissions and an expiration of 1–365 days or **Never**. A never-expiring
token stays valid until revoked or the owner account authorization changes.
Helix authenticates tokens by a domain-separated SHA-256 verifier. It also keeps
an encrypted copy so the owner can see a token again: **View token** asks for the
dashboard password and shows the value (audited as `api_token.revealed`). The copy
is encrypted with XChaCha20-Poly1305 under a key stored in `secrets/` in the data
directory, outside `state/`, so a copied state database or state backup does not
reveal tokens. Tokens created before 1.6.0 have no copy; **Rotate** once to get a
viewable value. Rotate replaces the old secret immediately while keeping its
server scope, permissions, and expiry; update any clients using the old value. Revoke a token from the same card; future requests fail immediately.
Already accepted jobs are not cancelled by revocation or rotation.

Each token in the list shows whether it can still authenticate (active, expired,
revoked, or invalidated by an owner account/password change), its servers and
permissions, when it was created, and when it was last used.

Use HTTPS with a [verified gateway certificate](CONTAINER-DEPLOYMENT.md#verify-the-gateway-certificate) or an SSH tunnel. Do not send tokens over an untrusted HTTP network,
put them in URLs, commit them, or paste them into chat. The Python token client
allows plain HTTP only on loopback, for an SSH tunnel or local use.

## Headless requests

Send `Authorization: Bearer <token>` and `Content-Type: application/json` to
`POST /api/v1/automation/server`. Do not send Cookie or Origin headers. Browser
routes still require their session and CSRF proof; tokens cannot use those
routes. This is not an OAuth authorization server.

```json
{"operation":"server_action","instance_id":"helix:EXACT-UUID","action":"stop"}
```

```json
{"operation":"server_files","instance_id":"helix:EXACT-UUID","request":{"action":"list","path":"","limit":50}}
```

The same [relative file commands](SERVER-API.md) and safety checks apply.
File changes made while the server runs are staged and installed on the next
start, restart, or `deploy_pending_changes`; see SERVER-API.md. Native game
support is unchanged; imported managers retain their actual adapter limits.

| Permission | Allowed operations |
| --- | --- |
| `all` (Full access) | Manage existing scoped servers. Creation and simulated load need explicit grants. |
| `create` | Provision native servers, look up Minecraft versions and packs, upload server JARs or client ZIPs |
| `benchmark` | Create temporary Minecraft servers with `create`, run `server_player_load` on a scoped benchmark |
| `view` | `server_tick_metrics`, `server_capabilities`, `server_detail`, `server_marketplace_search`, `server_marketplace_project` |
| `logs` | `server_logs`, `server_log_history`, `player_analytics` |
| `files.read` | `server_files`: list, stat, read, download, pending_list |
| `files.write` | `server_files`: create, write, mkdir, move, trash, all upload steps, pending_discard; `install_server_marketplace_content` |
| `start`, `stop`, `restart`, `kill` | Matching `server_action` only; `restart` also allows `deploy_pending_changes` |
| `console` | `server_console` |
| `settings` | `server_settings`, `update_server_settings`, `set_native_memory`, `set_native_cpu`, `set_native_extra_ports`, `set_native_start_on_boot`, `set_native_browser_listing`, `add_server_port`, `remove_server_port`, `set_custom_jvm_flags`, `set_server_address`, `valheim_manage` settings actions |
| `update` | `change_native_runtime`, server_action update, `valheim_manage` package and software actions |
| `backups.read` | `list_backups`, `server_backup_download` |
| `backups.write` | server_action backup, `restore_backup`, `trash_backup`, `restore_trashed_backup`, `set_backup_policy`, `prune_backups`, `purge_backup_trash`, `purge_backup_trash_older_than` |
| `network` | `set_server_network_exposure` (open or close the game port to the internet) |
| `remove` | `trash_native_server` (moves the server to Removed servers; restorable) |

Existing-server operations take the same typed fields as its server route, plus
`operation` and `instance_id`. File and backup downloads put their command in
`request`. Server IDs must match the token exactly, including the manager prefix.
No wildcards, host operations, host firewall rules, global
inventory, or token administration are delegated. Creating a token with `network`
or Full access requires the owner's firewall permission.

## Create a server

Enable **Create servers** explicitly. Even **Full access** alone cannot provision a server. The token can start with an empty server list. Add `view` to inspect the server after creation, or grant only the other actions your tool needs. Creating an instance allocates disk space, downloads software and starts a game. Give this permission only to trusted automation.

Submit once to `POST /api/v1/automation/server`. Use the same `spec` fields as the dashboard. The following example keeps the port on the Docker host and allows local test clients without account verification. Only set `eula_accepted` to true after accepting the Minecraft EULA. The sample is intentionally blocked until then.

```json
{
  "operation": "create_minecraft",
  "spec": {
    "name": "Local test",
    "software": "vanilla",
    "version": "1.21.1",
    "memory_mb": 2048,
    "max_players": 4,
    "level_seed": "8446",
    "online_mode": false,
    "network_exposure": "loopback",
    "start_on_boot": false,
    "eula_accepted": false
  }
}
```

Java servers and modpacks accept a fixed seed as a string. Keep `online_mode` true for normal play. False requires `loopback`. Port access from a different machine requires a tunnel. Public provisioning also requires `network` or `all`.

| Operation | Spec |
| --- | --- |
| `create_minecraft` | `MinecraftCreateSpec` |
| `create_minecraft_modpack` | `MinecraftModpackCreateSpec` |
| `create_vrising`, `create_valheim`, `create_palworld`, `create_terraria` | Matching dashboard spec |
| `create_game` | `GameCreateSpec` plus a top-level `game` such as `project_zomboid`, `rust` or `factorio` |

Use `list_minecraft_versions` with `software`, `minecraft_modpack_search` with `provider`, `query`, `offset` and `limit`, or `minecraft_modpack_project` with `provider` and `project_id`. Prefer a tracked pack with `provider`, `project_id` and `version_id`. CurseForge resolves the matching server archive.

For a local import, the Python token client streams `upload_creation_file(path)` and returns an opaque reference. For a ZIP, send it as `spec.client_import.source_path` alongside exact `minecraft_version`, `loader` and `loader_version` in `client_import`. Omit the catalog IDs and provider. For a custom server JAR, use `spec.custom_jar.source_path` alongside `java_version`. Never pass a host path. Only the token that uploaded an artifact can select it.

Direct upload operations use the same endpoint and token. Send `begin_file_upload` with `target.kind` of `client_pack` or `custom_jar`, `name` and `expected_size`. Send sequential `write_file_upload_chunk` calls with `upload_id`, `purpose`, byte `offset` and `data_base64`, respecting the returned `max_chunk_bytes`. Send `finish_file_upload` or `abort_file_upload` with `upload_id` and `purpose`. Finish returns the opaque reference as `path`. The Python client waits at most twice for 60 seconds if Helix explicitly rejects an upload step with `429 token_rate_limited` before dispatch. It never retries ambiguous writes or creates.

Poll the returned job through `job_status` or the wait endpoint. Reading a successful result adds `result.instance_id` to that token's scope. Failed jobs add nothing. The token can hold up to 64 servers. Wait for completion before submitting the next create. If the connection drops, inspect `GET /api/v1/automation/jobs` before retrying. The `@create` marker reserves a slot until a successful result is attached or a failed result is read. Failed creations show `@failed`. Use a fresh token if you reach 64 server IDs, including earlier benchmarks.

### Temporary Minecraft benchmarks

For a repeatable local test, grant `create`, `benchmark` and `view` on a token with an empty server list. Neither `all` nor `create` alone permits simulated player load. The server must be a fresh loopback Java benchmark. Use a fixed seed, the same software build and the same game settings in every run.

Set `benchmark_minutes` to 5–180, `network_exposure` to `loopback`, `online_mode` to false and `start_on_boot` to false in the creation spec. The minute sweep moves an expired benchmark to **Removed servers** when idle. Keep time for installation, warm-up and the load job. Never rely on a benchmark instance for permanent data.

| Operation | Permission | Request and result |
| --- | --- | --- |
| `server_tick_metrics` | `view` | Send `instance_id` for a fresh sample. Record `sampled_at_unix_ms`, `source`, `tps` and `mspt`. Treat missing measurements as unavailable. |
| `server_player_load` | `benchmark` | Send `instance_id`, `players` from 1 to 16 within the server slot limit and `duration_seconds` from 10 to 300. Wait for the returned job. |

Leave at least 110 seconds beyond the requested duration for connection and cleanup. The client image builds on first use. Simulated players walk, jump and pause. A matching Java protocol, free player slots and compatible login rules are required. Packs that require client mods can reject them. The job verifies all players joined and stayed connected, then returns the load counts, baseline and samples from the active interval. Check each metric's source and window since server-reported values can use rolling averages.

The Python client accepts a Minecraft creation `spec` including your own EULA decision. For a catalog modpack supply its matching spec and use `modpack=True`. This example measures a fixed interval of synthetic activity. Record comparable runs separately and check the load result before drawing conclusions about real players.

```python
job = client.create_benchmark(spec, minutes=30)
server = client.wait_for_job(job["job_id"], timeout=1200)["result"]["instance_id"]
baseline = client.tick_metrics(server)
run = client.player_load(server, players=4, duration_seconds=60)
report = client.wait_for_job(run["job_id"], timeout=900)["result"]
samples = report["samples"]
activity = report["load"]
```

## Moving a setup to another server

`server_transfer_preflight` and `transfer_server_content` copy content from the
token's source server (`instance_id`) onto another **Helix-managed** server, for
example promoting a finished test setup to production. The token must list both
servers, with `files.read`, plus `view` for the preflight or `files.write` for the
transfer. AMP or other imported servers cannot receive transfers; import them
into Helix first.

```json
{"operation":"server_transfer_preflight","instance_id":"helix:TEST-UUID","target_id":"helix:PROD-UUID","parts":["plugins","configs"]}
```

```json
{"operation":"transfer_server_content","instance_id":"helix:TEST-UUID","spec":{"target_id":"helix:PROD-UUID","parts":["plugins","configs"],"confirmation_name":"Production","remove_missing_jars":false}}
```

| Part | Copies |
| --- | --- |
| `plugins` | Plugin JARs and config files. Leaves databases, logs, caches, and player folders (`userdata`, `playerdata`, `data`, …) behind |
| `plugin_data` | Everything under `plugins/`, including databases and player files |
| `mods` | `mods/*.jar` |
| `configs` | `bukkit.yml`, `spigot.yml`, `paper`/`purpur`/`pufferfish`/`leaves` files, `config/`, `defaultconfigs/` |
| `server_properties` | Gameplay settings. The target keeps its ports, RCON, `server-ip`, `level-name`, seed, player limit, MOTD, and whitelist settings |
| `datapacks` | The world's `datapacks/` folder |
| `player_lists` | `whitelist.json`, `ops.json`, ban lists (replaces the target's) |
| `worlds` | The world, nether, and end folders (replaces the target's worlds) |

The preflight changes nothing and reports files, sizes, errors, and warnings.
The transfer is a job (poll `job_status`): the source is packed read-only inside a
locked-down container as its own user, the target gets a full backup, stops, has
the files written without following links, and starts again if it was running.
If anything fails, including the target not starting, Helix restores the backup.
Files are added or replaced; nothing else on the target is deleted. A plugin or
mod JAR replaces the target JAR that declares the same plugin or mod name, so
`AllFather-0.9.18.jar` replaces `AllFather-0.9.17.jar`; set `remove_missing_jars`
to also delete target JARs the source no longer has. Plugins only move between
plugin servers, mods only between the same loader, and worlds or datapacks never
move onto an older Minecraft version.

`GET /api/v1/automation/jobs` lists up to 256 jobs accepted through that token.
Pending creations keep their slots even when newer jobs arrive. If the broker
has already rotated the full job out of its 64-entry history, the same status
and wait calls recover a compact receipt across restarts. It includes the job
ID, type, timestamps and outcome, with only `result.instance_id` on success.
Collect the result before depending on access to the new server. The next
token creation request can clear receipts for jobs already collected or no
longer mapped to a token. A receipt never grants another token access.
Poll with `{"operation":"job_status","job_id":"..."}`, or call
`GET /api/v1/automation/jobs/{job_id}/wait?timeout_seconds=12`, which returns as
soon as the job finishes (`"finished": true`) or after up to 12 seconds
(`"finished": false`; call it again). A token cannot query
another token's jobs. A successful submission is not proof of job completion.
On timeout, inspect jobs and server state; never blindly replay a mutation.
Job mappings persist across dashboard restarts. Small file uploads are one
content-idempotent request. Larger uploads automatically resume by path, size,
checksum and destination revision; a broker restart starts fresh without making
partial files visible.

## Python

```python
import os
from helix_client import HelixTokenClient

client = HelixTokenClient("https://helix.example", os.environ["HELIX_SERVER_TOKEN"])
server = "helix:EXACT-UUID"
client.server_capabilities(server)
# After stopping the server and checking that it stopped:
client.upload_file(server, "plugin.jar", "plugins/plugin.jar")
client.close()
```

The client does not log secrets, follow redirects, use ambient HTTP proxies, or
retry general mutations. Its upload helper does safely retry the specifically
idempotent file-upload protocol after a lost response. Uploads/downloads and
cross-server transfers reuse the bounded, checksummed client helpers. Both
servers must be in scope for a transfer. File reads can reveal plugin/RCON
secrets; file writes, console commands and software updates can substantially
change a server. Grant these only to trusted tools, not arbitrary downloaded
scripts.

## Persistence and limits

Tokens and job mappings live in the critical-state database, covered by Helix
backups. Password/account authorization changes invalidate existing tokens.
Logout alone does not revoke them. At most 256 live tokens can exist; revoked
and expired records are cleaned when another token is created. Each token has
up to 64 exact server IDs, either 1–365 days or no automatic expiry, and 600 requests per minute.
The automation request endpoint admits two concurrent broker requests.

Audit records identify the token, server, permission decision and result;
they do not retain token secrets, file contents or console command text.
A restored old database may restore credentials that were valid at backup time:
after a security incident, revoke tokens or change the owner password again.
Lost create responses cannot recover the original token secret: rotate the
entry to issue a replacement. Do not give automation an owner session as a fallback.

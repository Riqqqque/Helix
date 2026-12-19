# Minecraft Crash Doctor

Open **Servers → your Minecraft server → Console → Crash Doctor**. The first scan reads recent console output. You can use the tool while the server is stopped. It never starts a game, runs a command, changes a setting or moves a mod.

## Choose the evidence

| Source | What it checks |
| --- | --- |
| **Scan console** | The newest 500 retained entries, stopping at the most recent boot marker. Helix excludes command and command-response entries. The container’s out-of-memory flag can add a separate finding. |
| **Latest server report** | The most recent standard Minecraft server report by timestamp in its filename, under `crash-reports/`. This requires Files access. An older report can belong to a previous launch, so check the filename. |
| **Choose or drop a local report** | One UTF-8 `.txt` or `.log` file from your computer. A local file stays on your device. |

The results show signature labels, recognized mod IDs, versions when available, and the first matching line within the scanned output. Repeated matches are counted together. The tool analyzes text inside the browser and discards the results when you close the dialog.

Each scan accepts up to 1 MiB of text. For a longer log, save an excerpt around the first error and its caused-by lines. Only the first 10,000 lines are checked, lines longer than 2,048 characters are skipped, and up to 16 findings are shown. A partial scan is labeled. Incomplete directory listings, symbolic links and changed reports are rejected.

## Compare settings and load

Expand **Performance advisor** to see the latest dashboard sample alongside the scan. Helix flags memory or CPU quota usage at 90%, TPS below 18, a watchdog stall or repeated lag warnings. These are prompts to investigate. The sample can be newer than the error, and a single slow tick during startup does not prove a continuing problem. Uncapped CPU is shown across cores. A dash indicates missing data.

For repeatable tests use a copy with the same world, player count and workload. Change one setting at a time. Saved distances may differ from a running server while changes are pending. The advisor does not run benchmarks or poll the game.

Expand **Mod compatibility** on a supported modded server to compare the recorded Minecraft release, loader family and build against a tracked pack. Helix also groups the mod IDs and issue types found in your selected output. A matching version does not verify the contents of each JAR, and a local report might come from a different installation.

## Act on a finding

- **Client code on a dedicated server.** Start with the matching publisher server pack. Confirm the mod and its dependencies before disabling anything. An error referencing a client class can also come from a mod that supports both sides.
- **Missing, duplicate or conflicting mods.** Check the indicated line for which mod requested a dependency and its required range. Match the Minecraft release, loader and mod versions. Avoid replacing every mod with its newest release at once.
- **Heap, process or container memory.** Check the runtime limit and native memory headroom. A container memory kill can leave no Java exception. Increasing heap size alone can make a native allocation failure worse.
- **Slow ticks or watchdog stops.** Compare player count, CPU and memory in **Performance** around the incident. Look for repeat warnings under similar load. A single startup warning may be temporary. Use a disposable benchmark server for comparisons.
- **No match.** Compare the report timestamp with the failed launch, look for the earliest error and check disk space and the server’s container state. No match cannot rule out a problem.

Signatures provide troubleshooting leads. A line can be misleading, and the reporting mod can be a victim of another failure. Keep a [verified recovery backup](https://github.com/Riqqqque/Helix/wiki/Backups) and test changes in isolation. For a supported modded server, [Smart Import](https://github.com/Riqqqque/Helix/wiki/Servers-and-Marketplace) can check a proposed change before applying it.

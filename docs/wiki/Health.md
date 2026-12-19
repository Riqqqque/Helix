# Health

Open **Health** from Overview or use **Ctrl/Cmd+K** and search for Health. The page is read-only. It uses the dashboard’s existing metrics and never runs a test, sends a command or restarts a service.

## What the checks mean

- **Needs attention** lists writable drives at or above 90% usage, drives with no free space, and drives estimated to fill within 30 days. Open **Storage** to review large folders.
- **High CPU** appears at 95% utilization. **Low available memory** appears below 10% available. A single reading may reflect a temporary workload.
- **Memory use is climbing** requires eight recent observations without a decline and a rise of at least ten percentage points, reaching at least 85% use. A reboot or extended gap interrupts the trend. This is a reason to investigate, not a leak diagnosis.
- **Services and servers** highlights failed system services and failed games. An intentionally stopped server is expected. For Minecraft, try [Crash Doctor](https://github.com/Riqqqque/Helix/wiki/Crash-Doctor).
- **Helix containers** highlights errors, unhealthy states, memory kills and stopped dashboard or gateway containers. Three or more recorded restarts also warrant a look. That number spans the lifetime of the current container.
- **Network** flags a default route whose interface is down. The traffic chart combines received and sent bytes on active interfaces with common loopback and container interfaces excluded. Changing interfaces, long gaps and reset counters can leave a reading unavailable.

A **Partial** status means some sources are waiting for a current reply. A clear status only covers the checks listed here. Hardware condition, drive temperatures and backup integrity need their own checks.

## Drive readings

Select **Read state** to see kernel state, read-only mode and the number of reads and writes in flight. This uses public Linux block attributes for up to 16 devices. A snapshot cannot predict drive failure or verify the contents of a backup.

**Load temperatures** also requests the primary temperature from supported Linux NVMe and drivetemp sensors. A sensor read may wake a drive or delay sleep. See the [Linux driver notes](https://docs.kernel.org/hwmon/drivetemp.html). Helix does not poll the sensors, install drivers or run disk utilities. Allow at least 10 seconds between temperature requests. An unavailable reading means no usable value was returned. The reading stays on this page and is excluded from browser history charts.

## Estimates and history

The charts cover 24 hours or seven days ending with the last recorded observation. Numbers beside each graph are the latest recorded values. Network rates require two compatible readings. Gaps show when readings were missing.

The storage outlook tracks up to 16 writable mounts by path. It uses the median of growth rates between readings at least six hours apart. Readings are spaced at least three hours apart and must span at least a day. It withholds an estimate when there are too few samples or growth is too inconsistent. A forecast assumes recent growth continues. Freeing space, new worlds, updates and unusual transfers can change the result.

Helix collects a numerical observation about every 15 minutes while the dashboard is open and refreshing. Up to seven days of history are kept in browser storage for the signed-in account. The stored observations exclude server names, file paths, addresses and log text. Anyone with access to the same browser profile may still be able to read local browser data.

Use **Pause and clear** to remove this account’s local history and stop recording in this browser. Current readings remain available. If browser storage is blocked, changes can disappear when the tab closes. No extra job runs on your host while the browser is closed.

## Activity and alerts

Open **Notifications → All jobs and alert rules** to filter recent work. The job journal keeps up to 24 entries for seven days per account in this browser. The upload controls stay available while you move between pages. Closing the tab ends the transfer. Leaving the dashboard does not stop an already dispatched host job.

Choose a condition, threshold and duration, then choose whether to wait for other tracked work to finish. Select **Log only** to rehearse a rule, **Notify me** for a notice, or **Notify with next steps** for a suggested action. A preview shows how the current readings compare. Disable a rule with **Pause**. Clearing the 40-entry alert history leaves your rules in place.

Rules evaluate locally when this tab is visible. A gap in observations can reset the timer. Player counts must be verified before a server is considered empty. The backup condition uses the latest completed or failed backup or archive check in this browser. It cannot see separate off-drive scripts. There are no unattended commands, retries, restarts or server suspensions.

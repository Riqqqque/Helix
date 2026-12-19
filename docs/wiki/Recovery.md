# Recovery

Open **Recovery** in the sidebar. The page brings together your saved Homes and the local backup catalogs of servers managed by Helix. Other managers and off-drive copies have separate recovery procedures.

## Recover a Home, note or shortcut

1. If this device has unsynced edits, choose **Save encrypted copy** first. Keep the passphrase separately. Helix cannot recover a forgotten passphrase.
2. In **Home history**, open a version and review the differences. Restore one widget to bring back a note or shortcut. Restore an entire Home only when you want its other widgets and layout too.
3. Confirm the selection. If another device has changed the layout, resolve that conflict first. Restoring creates a new revision. [Home history and encrypted copies](https://github.com/Riqqqque/Helix/wiki/Dashboard-and-Home) describes the retention limits.

History shares the dashboard database. Maintain an independent [backup of dashboard state](https://github.com/Riqqqque/Helix/wiki/Security-and-Recovery#backing-up-helixs-own-state).

## Check server archives

The count at the top covers servers with at least one archive and a matching definition file present. A missing definition, an unavailable catalog and an empty catalog mean different things. Filter by server to investigate. Older entries can be absent if the catalog reports truncation.

**Check archive** requires backup management access. It reads the definition and decompresses the archive at low priority, without writing to the game folder or starting the server. Allow up to 30 minutes. The host runs one check at a time. Successful checks record a timestamp in the private backup directory. Helix hides that timestamp when file identity or metadata changes. A copied archive may need checking again.

This checks readability and matching server identity. It cannot establish that the game will boot, validate every world record or protect against tampering by a host administrator. Periodically rehearse a separate restore. **Open backups** leads to the existing [restore, download and trash controls](https://github.com/Riqqqque/Helix/wiki/Backups). A full restore can interrupt players.

## Optional off-drive recovery vault

The Linux utility `scripts/recovery_vault.py` accepts a completed Helix archive and its matching JSON definition. It runs only when invoked. It uses a dedicated encrypted [restic repository](https://restic.readthedocs.io/en/stable/040_backup.html) and deduplicates unpacked file content across snapshots. Every import reads the entire source and restores the new snapshot to private scratch space for verification. This trades extra disk reads for an independent recovery check.

Use Python 3.11 or later, gzip, zstd and restic with repository version 2. Use a trusted private repository on a separate mounted drive and a private scratch directory with room for the unpacked server plus at least 1 GiB. Use a private password file (mode `0600`). Keep the file outside the repository and back it up securely. Check that the mount is present before initializing a repository. Run with the least access needed to read the original archive.

```sh
export RESTIC_REPOSITORY=/mnt/recovery/helix-vault
export RESTIC_PASSWORD_FILE=/protected/restic-password
# Only for a new repository
restic init --repository-version 2
python3 scripts/recovery_vault.py --scratch /private/staging save /archives/1734567890123.tar.zst
restic snapshots --tag helix
```

Replace the example archive, paths and snapshot ID below. Keep the same numeric filename for the archive and definition. Use only completed, trusted Helix backups. Links, special files, sparse files, oversized indexes and archives with more than 200,000 entries are refused. Use the original archive and definition for full-fidelity server recovery. The vault preserves ordinary file contents without the source ownership and modes.

```sh
python3 scripts/recovery_vault.py --scratch /private/staging verify 1234abcd
python3 scripts/recovery_vault.py recover 1234abcd world/level.dat /private/recovered-level.dat
```

Single-file recovery checks the file against the snapshot index and refuses to overwrite an existing destination. Recover to a private folder outside any running server. An interrupted import can leave an unchecked snapshot. Require successful verification before relying on one. See [restic restore](https://restic.readthedocs.io/en/stable/050_restore.html) for independent extraction into a new directory.

## Replacement host checklist

- Store the verified Helix release, checksum, installation settings, dashboard database and required keys separately from the host. Protect all copies as sensitive. Keep access instructions and vault credentials available offline.
- Retain the server definitions and archives together, with separate copies of custom artifacts, external storage and any unsynced Home exports. Record storage mount points and which games should remain stopped.
- On a replacement host, restore into an isolated network first. Follow the [state recovery instructions](https://github.com/Riqqqque/Helix/wiki/Security-and-Recovery), check permissions and verify the gateway fingerprint over a trusted channel.
- Restore the matching server files and definitions. Check the dashboard, notes, shortcuts and game saves before switching players over. Retain the old copies until the replacement passes a fresh restore test.

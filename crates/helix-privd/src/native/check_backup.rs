//! Read every regular file through the restore decoder without writing to a world.
use super::*;

static CHECK: Mutex<()> = Mutex::new(());

impl NativeManager {
    pub fn verify_backup(
        &self,
        id: &str,
        backup_id: &str,
        mut report: impl FnMut(&str),
    ) -> Result<Value, String> {
        if !valid_backup_id(backup_id) {
            return Err("backup ID is invalid".into());
        }
        let id = native_id(id);
        let _limit = CHECK
            .try_lock()
            .map_err(|_| "A backup check is already in progress. Try again when it finishes.")?;
        let root = self.backup_path(id)?;
        let definition = root.join(format!("{backup_id}.json"));
        let (archive, input, identity, definition_id) = {
            // Pin the input while holding the locks. A long read need not stall a server start.
            let _server = self
                .operations
                .shared(id, "a backup check", operations::QUEUED_WAIT)?;
            let _catalog = self.operations.shared(
                &format!("{id}#backups"),
                "a backup check",
                operations::QUEUED_WAIT,
            )?;
            let current = self.load_manifest(id)?;
            let archive = find_backup_archive(&root, backup_id)?;
            let identity = signature(&archive)?;
            let definition_id = signature(&definition)?;
            let saved =
                read_manifest(&definition).map_err(|_| "Cannot read the server definition.")?;
            if saved.schema_version != MANIFEST_VERSION
                || saved.id != current.id
                || saved.container_name != current.container_name
                || saved.run_uid != current.run_uid
                || saved.loopback_only != current.loopback_only
            {
                return Err("The backup definition does not match this server.".into());
            }
            let input = File::open(&archive).map_err(|_| "Cannot open the selected archive.")?;
            (archive, input, identity, definition_id)
        };
        report("Reading compressed server files without writing to the world");
        let mut child = Command::new("/usr/bin/timeout")
            .args([
                "--kill-after=5s",
                "1800s",
                "/usr/bin/nice",
                "-n",
                "10",
                "/usr/bin/tar",
                "--extract",
                "--to-stdout",
                "--ignore-zeros",
                "--file=-",
            ])
            .arg(backup_extract_argument(&archive))
            .env_remove("TAR_OPTIONS")
            .stdin(Stdio::from(input))
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "Could not start the archive reader.")?;
        let mut bytes = 0u64;
        let mut last = Instant::now();
        let mut buffer = [0u8; 32 * 1024];
        let mut reader = child.stdout.take().expect("piped tar output");
        let read_ok = loop {
            match reader.read(&mut buffer) {
                Ok(0) => break true,
                Ok(n) => bytes += n as u64,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break false,
            }
            if last.elapsed() >= Duration::from_secs(2) {
                report(&format!(
                    "Reading server files · {} MiB decoded",
                    bytes / 1_048_576
                ));
                last = Instant::now();
            }
        };
        drop(reader);
        let status = child
            .wait()
            .map_err(|_| "Could not finish reading the backup.")?;
        if !read_ok || !status.success() || bytes == 0 {
            return Err("Archive verification failed. Check the compression tools or try an earlier backup. No world files were changed.".into());
        }
        if signature(&archive)? != identity || signature(&definition)? != definition_id {
            return Err("The selected backup changed while being checked.".into());
        }
        let checked_at = now_unix_ms();
        let mut checks = load_checks(&root);
        checks.retain(|entry| entry.id != backup_id);
        checks.insert(
            0,
            Receipt {
                id: backup_id.to_owned(),
                archive: identity,
                definition: definition_id,
                checked_at,
            },
        );
        checks.truncate(MAX_BACKUP_CATALOG_ENTRIES);
        let data =
            serde_json::to_vec(&checks).map_err(|_| "Could not encode the check results.")?;
        write_replaced_secret_file(&root.join(RECEIPTS), &data)
            .and_then(|()| sync_directory(&root))
            .map_err(|_| "Archive read succeeded but its check time could not be saved.")?;
        Ok(
            json!({"instance_id":format!("helix:{id}"),"backup_id":backup_id,
            "checked_at_unix_ms":checked_at,"decoded_bytes":bytes}),
        )
    }
}

type Identity = (u64, u64, u64, i64, i64);
const RECEIPTS: &str = ".helix-checks-v1";

#[derive(Deserialize, Serialize)]
pub(super) struct Receipt {
    pub(super) id: String,
    archive: Identity,
    definition: Identity,
    checked_at: u64,
}

impl Receipt {
    pub(super) fn checked_at(
        &self,
        archive: &fs::Metadata,
        definition: &fs::Metadata,
    ) -> Option<u64> {
        (self.archive == identity(archive)
            && self.definition == identity(definition)
            && self.checked_at <= now_unix_ms()
            && self.checked_at > 0)
            .then_some(self.checked_at)
    }
}

// A missing or unreadable receipt must never prevent listing or restoring backups.
pub(super) fn load_checks(root: &Path) -> Vec<Receipt> {
    let path = root.join(RECEIPTS);
    let Ok(meta) = fs::symlink_metadata(&path) else {
        return Vec::new();
    };
    if !meta.is_file() || meta.len() > 1024 * 1024 {
        return Vec::new();
    }
    fs::read(path)
        .ok()
        .and_then(|data| serde_json::from_slice(&data).ok())
        .unwrap_or_default()
}

fn signature(path: &Path) -> Result<Identity, String> {
    let meta = fs::symlink_metadata(path).map_err(|_| "Backup or definition is unavailable.")?;
    if !meta.is_file() || meta.len() == 0 {
        return Err("Backup or definition is invalid.".into());
    }
    Ok(identity(&meta))
}

fn identity(meta: &fs::Metadata) -> Identity {
    (
        meta.dev(),
        meta.ino(),
        meta.len(),
        meta.ctime(),
        meta.ctime_nsec(),
    )
}

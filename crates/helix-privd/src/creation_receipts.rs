//! The rolling job history can expire before automation reads a completed
//! creation. Keep only its identity and outcome until the next serialized
//! token submission confirms the dashboard no longer needs that receipt.
//! The broker job lock guards creation, eviction, reads and reconciliation.
use super::*;
use std::os::unix::fs::{DirBuilderExt, MetadataExt};

const UNAVAILABLE: &str = "the private creation receipts are unavailable";
const INVALID: &str = "the server creation receipt is invalid";
const MISSING: &str = "the selected job does not exist";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    id: String,
    kind: String,
    created_at_unix_ms: u64,
    updated_at_unix_ms: u64,
    instance_id: Option<String>,
}

fn canonical(id: &str) -> bool {
    Uuid::try_parse(id).is_ok_and(|uuid| uuid.to_string() == id)
}

fn directory(path: Option<&Path>, create: bool) -> Result<PathBuf, String> {
    let root = path.and_then(Path::parent).ok_or(MISSING)?;
    let dir = root.join("creation-receipts");
    if create {
        match fs::DirBuilder::new().mode(0o700).create(&dir) {
            Ok(()) => fs::File::open(root)
                .and_then(|f| f.sync_all())
                .map_err(|_| UNAVAILABLE)?,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err(UNAVAILABLE.into()),
        }
    }
    let meta = fs::symlink_metadata(&dir).map_err(|e| {
        if e.kind() == io::ErrorKind::NotFound {
            MISSING
        } else {
            UNAVAILABLE
        }
    })?;
    if !meta.is_dir()
        || meta.uid() != rustix::process::geteuid().as_raw()
        || meta.mode() & 0o077 != 0
    {
        return Err(UNAVAILABLE.into());
    }
    Ok(dir)
}

pub(super) fn retain(
    path: Option<&Path>,
    pending: &[String],
    jobs: &mut HashMap<String, JobRecord>,
) -> Result<(), String> {
    // 256 tokens with at most 64 server slots each, including this request.
    if pending.len() >= 256 * 64 || pending.iter().any(|id| !canonical(id)) {
        return Err(INVALID.into());
    }
    let dir = directory(path, true)?;
    let keep: HashSet<_> = pending.iter().map(String::as_str).collect();
    for item in fs::read_dir(&dir).map_err(|_| UNAVAILABLE)? {
        let entry = item.map_err(|_| UNAVAILABLE)?;
        let name = entry.file_name();
        let Some(id) = name.to_str().filter(|s| canonical(s)) else {
            continue;
        };
        if !keep.contains(id) {
            fs::remove_file(entry.path()).map_err(|_| UNAVAILABLE)?;
        }
    }
    for job in jobs.values_mut().filter(|job| job.token_creation) {
        job.token_creation = keep.contains(job.id.as_str());
    }
    Ok(())
}

pub(super) fn store(path: Option<&Path>, job: &JobRecord) -> Result<(), String> {
    let instance_id = match job.status {
        JobState::Complete => {
            let id = job
                .result
                .as_ref()
                .and_then(|r| r["instance_id"].as_str())
                .ok_or(INVALID)?;
            if !id.strip_prefix("helix:").is_some_and(canonical) {
                return Err(INVALID.into());
            }
            Some(id.to_owned())
        }
        JobState::Failed => None,
        _ => return Err(INVALID.into()),
    };
    if !canonical(&job.id) || !job.kind.ends_with("_create") {
        return Err(INVALID.into());
    }
    let receipt = Receipt {
        id: job.id.clone(),
        kind: job.kind.clone(),
        created_at_unix_ms: job.created_at_unix_ms,
        updated_at_unix_ms: job.updated_at_unix_ms,
        instance_id,
    };
    let body = serde_json::to_vec(&receipt).map_err(|_| INVALID)?;
    host::write_atomic_file(
        &directory(path, true)?.join(&job.id),
        &body,
        0o600,
        "server creation receipt",
    )
}

pub(super) fn read(path: Option<&Path>, job_id: &str) -> Result<Value, String> {
    if !canonical(job_id) {
        return Err(MISSING.into());
    }
    let file = directory(path, false)?.join(job_id);
    let meta = fs::symlink_metadata(&file).map_err(|_| MISSING)?;
    if !meta.is_file()
        || meta.uid() != rustix::process::geteuid().as_raw()
        || meta.mode() & 0o077 != 0
        || meta.len() > 1024
    {
        return Err(INVALID.into());
    }
    let receipt: Receipt =
        serde_json::from_slice(&fs::read(file).map_err(|_| UNAVAILABLE)?).map_err(|_| INVALID)?;
    if receipt.id != job_id
        || !receipt.kind.ends_with("_create")
        || receipt
            .instance_id
            .as_deref()
            .is_some_and(|id| !id.strip_prefix("helix:").is_some_and(canonical))
    {
        return Err(INVALID.into());
    }
    let success = receipt.instance_id.is_some();
    Ok(json!({
        "id":job_id, "kind":receipt.kind,
        "created_at_unix_ms":receipt.created_at_unix_ms, "updated_at_unix_ms":receipt.updated_at_unix_ms,
        "status":if success {"complete"} else {"failed"},
        "stage":if success {"Complete"} else {"Failed"},
        "progress_percent":if success {100} else {0},
        "result":receipt.instance_id.map(|id|json!({"instance_id":id})),
        "error":(!success).then_some("Creation failed. Check server state before retrying.")
    }))
}

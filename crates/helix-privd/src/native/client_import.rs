use super::{
    FileUploadPurpose, FileUploadStart, MAX_CONCURRENT_FILE_UPLOADS, MAX_FILE_UPLOAD_CHUNK_BYTES,
    NativeManager, StreamingUpload, modpacks::ensure_disk_space, prune_uploads, upload_lock_error,
    validate_name,
};
use helix_privd::mrpack::{MrpackLimits, prepare_download_path, validate_relative_path};
use rustix::fs::{Mode, OFlags, open};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fmt::Write as _,
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write as _},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    time::Duration,
};
use uuid::Uuid;
use zip::{CompressionMethod, ZipArchive};

const MAX_ZIP: u64 = 2 * 1024 * 1024 * 1024;
const HEADROOM: u64 = 2 * 1024 * 1024 * 1024;
const EXPIRY: Duration = Duration::from_secs(24 * 60 * 60);

fn canonical_uuid(value: &str) -> bool {
    Uuid::parse_str(value).is_ok_and(|id| id.to_string() == value)
}

fn client_archive_path(root: &Path, token: &str) -> Option<PathBuf> {
    let (owner, id) = token.strip_suffix(".zip")?.split_once('.')?;
    (canonical_uuid(owner) && canonical_uuid(id)).then(|| root.join(format!("client-pack-{token}")))
}

pub(super) fn token_jar_path(root: &Path, token: &str) -> Option<PathBuf> {
    let (owner, id) = token.strip_suffix(".jar")?.split_once('.')?;
    (canonical_uuid(owner) && canonical_uuid(id))
        .then(|| root.join(format!(".helix-token-jar-{token}")))
}

// An interrupted browser can finish a ZIP without ever starting an install.
// Broker JAR names begin with a dot so dashboard JAR names cannot collide.
fn prune_abandoned(root: &Path) {
    let Ok(files) = fs::read_dir(root) else {
        return;
    };
    for file in files.flatten() {
        let name = file.file_name();
        let Some(name) = name.to_str() else { continue };
        let known = name
            .strip_prefix("client-pack-")
            .and_then(|v| client_archive_path(root, v))
            .or_else(|| {
                name.strip_prefix(".helix-token-jar-")
                    .and_then(|v| token_jar_path(root, v))
            });
        if known.is_some()
            && file.metadata().is_ok_and(|m| {
                m.is_file()
                    && m.modified()
                        .ok()
                        .and_then(|t| t.elapsed().ok())
                        .is_some_and(|age| age > EXPIRY)
            })
        {
            let _ = fs::remove_file(file.path());
        }
    }
}

impl NativeManager {
    pub fn begin_scoped_upload(
        &self,
        owner: &str,
        name: &str,
        expected_size: u64,
        purpose: FileUploadPurpose,
    ) -> Result<FileUploadStart, String> {
        validate_name(name)?;
        if !canonical_uuid(owner) {
            return Err("invalid upload owner".to_owned());
        }
        let lower = name.to_ascii_lowercase();
        let valid = match purpose {
            FileUploadPurpose::ClientPack => {
                lower.ends_with(".zip") && (22..=MAX_ZIP).contains(&expected_size)
            }
            FileUploadPurpose::CustomJar => {
                lower.ends_with(".jar")
                    && (16 * 1024..=helix_privd::MAX_CUSTOM_JAR_UPLOAD_BYTES)
                        .contains(&expected_size)
            }
            FileUploadPurpose::Storage => false,
        };
        if !valid {
            return Err(
                "select a client ZIP up to 2 GiB or a server JAR from 16 KiB to 768 MiB".to_owned(),
            );
        }
        let root = &self.custom_import_root;
        prune_abandoned(root);
        let mut uploads = self.uploads.lock().map_err(|_| upload_lock_error())?;
        prune_uploads(&mut uploads);
        if uploads.len() >= MAX_CONCURRENT_FILE_UPLOADS {
            return Err("Helix is already receiving the maximum number of uploads".to_owned());
        }
        let reserved = uploads.values().map(|u| u.expected_size).sum::<u64>();
        ensure_disk_space(root, expected_size + reserved + HEADROOM)?;
        let upload_id = format!("{owner}.{}", Uuid::new_v4());
        let destination = if purpose == FileUploadPurpose::ClientPack {
            client_archive_path(root, &format!("{upload_id}.zip"))
        } else {
            token_jar_path(root, &format!("{upload_id}.jar"))
        }
        .ok_or("invalid upload identifier")?;
        let upload = StreamingUpload::start(root.clone(), destination, expected_size, purpose)?;
        uploads.insert(upload_id.clone(), upload);
        Ok(FileUploadStart {
            upload_id,
            expected_size,
            max_chunk_bytes: MAX_FILE_UPLOAD_CHUNK_BYTES as u64,
            purpose,
        })
    }

    pub fn claim_client_pack(&self, token: &mut String) -> Result<(), String> {
        let root = &self.custom_import_root;
        let src = client_archive_path(root, token).ok_or("invalid client pack identifier")?;
        let claimed = format!("{}.{}.zip", Uuid::new_v4(), Uuid::new_v4());
        let dst = client_archive_path(root, &claimed).ok_or("invalid client pack identifier")?;
        // A single job owns the upload, including any clean retry in that job.
        rustix::fs::renameat_with(
            rustix::fs::CWD,
            src,
            rustix::fs::CWD,
            dst,
            rustix::fs::RenameFlags::NOREPLACE,
        )
        .map_err(|_| "upload the client pack again")?;
        *token = claimed;
        Ok(())
    }

    pub fn discard_client_pack(&self, token: &str) {
        if let Some(path) = client_archive_path(&self.custom_import_root, token) {
            let _ = fs::remove_file(path);
        }
    }

    pub(super) fn extract_for_review(
        &self,
        token: &str,
        data: &Path,
        existing: bool,
    ) -> Result<ArchiveReview, String> {
        let file = open_upload(&self.custom_import_root, token)?;
        unpack(file, data, existing)
    }
}

fn open_upload(root: &Path, token: &str) -> Result<File, String> {
    let path = client_archive_path(root, token).ok_or("invalid client pack identifier")?;
    let file = File::from(
        open(
            &path,
            OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK | OFlags::NOFOLLOW,
            Mode::empty(),
        )
        .map_err(|_| "upload the client pack ZIP again")?,
    );
    let metadata = file
        .metadata()
        .map_err(|_| "cannot check the client pack ZIP")?;
    if !metadata.is_file()
        || metadata.nlink() != 1
        || metadata.len() > MAX_ZIP
        || metadata.uid() != rustix::process::geteuid().as_raw()
        || metadata.mode() & 0o022 != 0
    {
        return Err("unsafe client pack upload".to_owned());
    }
    Ok(file)
}

fn allowed(path: &str) -> bool {
    if path.split('/').any(|s| s.starts_with('.')) {
        return false;
    }
    let lower = path.to_ascii_lowercase();
    if let Some(name) = lower.strip_prefix("mods/") {
        return !name.contains('/') && name.ends_with(".jar");
    }
    if !lower.starts_with("config/") && !lower.starts_with("defaultconfigs/") {
        return false;
    }
    let Some((_, ext)) = lower.rsplit_once('.') else {
        return false;
    };
    matches!(
        ext,
        "json"
            | "json5"
            | "jsonc"
            | "toml"
            | "yaml"
            | "yml"
            | "properties"
            | "cfg"
            | "conf"
            | "ini"
            | "txt"
            | "xml"
            | "snbt"
            | "hocon"
            | "lang"
            | "list"
    ) && ![
        "secret",
        "credential",
        "token",
        "account",
        "password",
        "apikey",
        "api_key",
        "api-key",
        "session",
        "auth",
        "server.properties",
    ]
    .iter()
    .any(|s| lower.contains(s))
}

fn relative(path: &str) -> Option<(&str, &str)> {
    if allowed(path) {
        return Some(("", path));
    }
    let (folder, inner) = path.split_once('/')?;
    if matches!(
        folder.to_ascii_lowercase().as_str(),
        "mods" | "config" | "defaultconfigs" | "world" | "saves" | "secrets"
    ) || (folder.starts_with('.') && folder != ".minecraft")
    {
        return None;
    }
    allowed(inner).then_some((folder, inner))
}

// The archive reader reserves space using the central directory count.
// Bound the directory before constructing it. The upload cap is below ZIP64.
pub(super) fn check_directory(file: &mut File, maximum_entries: usize) -> Result<(), String> {
    let len = file.metadata().map_err(|_| "cannot stat the ZIP")?.len();
    let mut tail = vec![0u8; len.min(65535 + 22 + 20) as usize];
    file.seek(SeekFrom::End(-(tail.len() as i64)))
        .map_err(|_| "cannot seek in the ZIP")?;
    file.read_exact(&mut tail)
        .map_err(|_| "cannot read the ZIP")?;
    let mut ends = tail.windows(4).enumerate().filter(|&(index, bytes)| {
        // A stored JAR is itself a ZIP, so its end marker may be in this
        // tail. Only the outer end record plus its comment reaches EOF.
        let entry = &tail[index..];
        bytes == b"PK\x05\x06"
            && entry.len() >= 22
            && usize::from(u16::from_le_bytes([entry[20], entry[21]])) + 22 == entry.len()
    });
    let (index, _) = ends.next().ok_or("missing ZIP directory")?;
    let e = tail
        .get(index..)
        .filter(|s| s.len() >= 22)
        .ok_or("truncated ZIP directory")?;
    let count = u16::from_le_bytes([e[10], e[11]]) as usize;
    let size = u32::from_le_bytes([e[12], e[13], e[14], e[15]]) as u64;
    let offset = u32::from_le_bytes([e[16], e[17], e[18], e[19]]) as u64;
    if ends.next().is_some()
        || (index >= 20 && &tail[index - 20..index - 16] == b"PK\x06\x07")
        || count == 0
        || count > maximum_entries
        || e[4..8] != [0; 4]
        || e[8..10] != e[10..12]
        || size > 16 * 1024 * 1024
        || offset + size + e.len() as u64 != len
    {
        return Err(format!(
            "use a standard single-volume ZIP with up to {maximum_entries} entries"
        ));
    }
    Ok(())
}

pub(super) struct ArchiveReview {
    pub ignored: Vec<String>,
    pub release: Option<serde_json::Value>,
    pub files: BTreeMap<String, (u64, String)>,
}

#[cfg(test)]
fn extract(file: File, data: &Path, existing: bool) -> Result<(usize, Vec<String>), String> {
    unpack(file, data, existing).map(|r| (r.files.len(), r.ignored))
}

// Read through EOF so the ZIP decoder checks the CRC, even for empty files.
// Digest exactly what was written and reject a length mismatch before using
// the digest for the review or integrity cache.
fn stage_entry(
    input: impl Read,
    out: &mut File,
    size: u64,
    buffer: &mut [u8],
) -> Result<String, String> {
    let mut input = input.take(size + 1);
    let mut hash = Sha256::new();
    let mut total = 0;
    loop {
        let n = input
            .read(buffer)
            .map_err(|_| "client ZIP is corrupt or staging failed")?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > size {
            return Err("client file length mismatch".into());
        }
        out.write_all(&buffer[..n])
            .map_err(|_| "cannot save the client file")?;
        hash.update(&buffer[..n]);
    }
    if total != size {
        return Err("client file length mismatch".into());
    }
    let mut result = String::with_capacity(64);
    for byte in hash.finalize() {
        write!(result, "{byte:02x}").map_err(|_| "cannot encode the client file digest")?;
    }
    Ok(result)
}

// A hint for the catalog picker only. Never let a launcher file choose
// a download, network address, or installer without user confirmation.
fn release_hint(zip: &mut ZipArchive<File>, base: &str) -> Option<serde_json::Value> {
    let name = if base.is_empty() {
        "minecraftinstance.json".into()
    } else {
        format!("{base}/minecraftinstance.json")
    };
    let entry = zip.by_name(&name).ok()?;
    const LIMIT: u64 = 8 * 1024 * 1024;
    if entry.size() > LIMIT {
        return None;
    }
    let mut buf = Vec::new();
    entry.take(LIMIT + 1).read_to_end(&mut buf).ok()?;
    if buf.len() as u64 > LIMIT {
        return None;
    }
    let value: serde_json::Value = serde_json::from_slice(&buf).ok()?;
    let id = |key: &str| {
        value["installedModpack"][key]
            .as_u64()
            .filter(|n| (1..=9_007_199_254_740_991).contains(n))
            .map(|n| n.to_string())
    };
    Some(serde_json::json!({"project":id("addonID")?, "file":id("fileID")?}))
}

fn unpack(mut file: File, data: &Path, existing: bool) -> Result<ArchiveReview, String> {
    let limits = MrpackLimits::default();
    check_directory(&mut file, limits.maximum_archive_entries)?;
    let mut zip = ZipArchive::new(file).map_err(|_| "invalid client ZIP")?;
    if zip.has_duplicate_names()
        || zip.len() > limits.maximum_archive_entries
        || zip
            .has_overlapping_entries()
            .map_err(|_| "invalid client ZIP layout")?
    {
        return Err("the ZIP has duplicate or overlapping entries".to_owned());
    }
    let mut paths = HashSet::new();
    let mut ignored = Vec::new();
    // A ZIP of individually selected JARs has no mods/ prefix. Never
    // promote loose runtime JARs from a larger instance or server archive.
    let flat = zip.file_names_raw().all(|name| {
        !name.contains(&b'/')
            && name.len() > 4
            && name[name.len() - 4..].eq_ignore_ascii_case(b".jar")
    });
    let mut entries = Vec::new();
    let mut total = 0;
    let mut wrapper = None;
    let mut has_mods = false;
    for i in 0..zip.len() {
        let entry = zip
            .by_index(i)
            .map_err(|_| "cannot inspect an entry in the client ZIP")?;
        if entry.encrypted()
            || entry.is_symlink()
            || (!entry.is_dir() && !entry.is_file())
            || entry
                .unix_mode()
                .is_some_and(|m| !matches!(m & 0o170000, 0 | 0o100000 | 0o040000))
            || !matches!(
                entry.compression(),
                CompressionMethod::Stored | CompressionMethod::Deflated
            )
        {
            return Err("unsafe or unsupported file in the client ZIP".to_owned());
        }
        let path = std::str::from_utf8(entry.name_raw()).map_err(|_| "use UTF-8 ZIP paths")?;
        validate_relative_path(path.strip_suffix('/').unwrap_or(path), &limits)
            .map_err(|_| "unsafe path in the client ZIP")?;
        if entry.is_dir() {
            continue;
        }
        let mapped;
        let input = if flat {
            mapped = format!("mods/{path}");
            &mapped
        } else {
            path
        };
        let Some((base, path)) = relative(input) else {
            ignored.push(path.to_owned());
            continue;
        };
        if wrapper.get_or_insert_with(|| base.to_owned()) != base {
            return Err("the ZIP contains more than one instance folder".to_owned());
        }
        if !paths.insert(path.to_lowercase()) {
            return Err("the ZIP repeats a client file".to_owned());
        }
        let size = entry.size();
        if size > limits.maximum_file_bytes
            || size
                > entry
                    .compressed_size()
                    .saturating_mul(limits.maximum_compression_ratio)
        {
            return Err("client file exceeds the size or compression safety limit".to_owned());
        }
        total += size;
        if total > limits.maximum_unpacked_bytes {
            return Err("client pack exceeds the unpacked safety limit".to_owned());
        }
        let (directory, name) = path.split_once('/').ok_or("invalid client file path")?;
        let directory = directory.to_ascii_lowercase();
        let path = if directory == "mods" {
            has_mods = true;
            // Normalize extension and directory case for Linux loaders.
            format!("mods/{}.jar", &name[..name.len() - 4])
        } else {
            format!("{directory}/{name}")
        };
        entries.push((i, path, size));
    }
    if existing && entries.is_empty() {
        return Err("include mods/*.jar or supported files in config or defaultconfigs".to_owned());
    }
    if !existing && !has_mods {
        return Err("include mods/*.jar, or select the publisher's pack in the catalog".to_owned());
    }
    ensure_disk_space(data, total + HEADROOM)?;
    let mut files = BTreeMap::new();
    let mut buffer = vec![0; 128 * 1024];
    for (i, path, size) in entries {
        let output = prepare_download_path(data, &path, &limits)?;
        let mut out = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(output)
            .map_err(|_| "cannot create a client file in staging")?;
        let entry = zip.by_index(i).map_err(|_| "cannot open a client file")?;
        let hash = stage_entry(entry, &mut out, size, &mut buffer)?;
        files.insert(path, (size, hash));
    }
    ignored.sort_unstable();
    let release = wrapper
        .as_deref()
        .and_then(|base| release_hint(&mut zip, base));
    Ok(ArchiveReview {
        ignored,
        release,
        files,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Write, os::unix::fs::symlink};
    use zip::{ZipWriter, write::SimpleFileOptions};

    #[test]
    fn streamed_digest_matches_disk_and_rejects_extra_or_truncated_payloads() {
        let mut buffer = [0; 3];
        for bytes in [b"".as_slice(), b"mixed sample"] {
            let mut staged = tempfile::NamedTempFile::new().unwrap();
            let hash =
                stage_entry(bytes, staged.as_file_mut(), bytes.len() as u64, &mut buffer).unwrap();
            assert_eq!(hash, super::super::file_sha256(staged.path()).unwrap());
        }
        for len in [2, 4] {
            let mut staged = tempfile::tempfile().unwrap();
            assert!(stage_entry(&b"abc"[..], &mut staged, len, &mut buffer).is_err());
        }
    }

    fn pack(paths: &[&str]) -> File {
        let mut zip = ZipWriter::new(tempfile::tempfile().unwrap());
        for path in paths {
            zip.start_file(*path, SimpleFileOptions::default()).unwrap();
            zip.write_all(b"sample").unwrap();
        }
        zip.finish().unwrap()
    }

    #[test]
    fn stored_jar_end_records_are_not_outer_zip_directories() {
        let data = tempfile::tempdir().unwrap();
        let mut nested = pack(&["fabric.mod.json"]);
        nested.rewind().unwrap();
        let mut archive = ZipWriter::new(tempfile::tempfile().unwrap());
        let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        archive.start_file("mods/last.jar", stored).unwrap();
        std::io::copy(&mut nested, &mut archive).unwrap();
        assert_eq!(
            extract(archive.finish().unwrap(), data.path(), false)
                .unwrap()
                .0,
            1
        );
        assert!(data.path().join("mods/last.jar").is_file());
    }

    #[test]
    fn scoped_upload_handles_one_job_and_a_clean_retry() {
        use base64::{Engine as _, engine::general_purpose::STANDARD};
        let root = tempfile::tempdir().unwrap();
        let config = serde_json::from_value(serde_json::json!({
            "state_root":root.path().join("state"),
            "instance_root":root.path().join("instances"),
            "backup_root":root.path().join("backups"),
            "docker_binary":"/bin/true",
        }))
        .unwrap();
        let manager = NativeManager::new(config).unwrap();
        let owner = Uuid::new_v4().to_string();
        let mut zip = pack(&["mods/a.jar", "config/a.json"]);
        zip.rewind().unwrap();
        let mut bytes = Vec::new();
        zip.read_to_end(&mut bytes).unwrap();
        let purpose = FileUploadPurpose::ClientPack;
        let start = manager
            .begin_scoped_upload(&owner, "pack.zip", bytes.len() as u64, purpose)
            .unwrap();
        let id = &start.upload_id;
        assert!(id.starts_with(&owner));
        assert!(
            manager
                .write_import_chunk(id, purpose, 0, &STANDARD.encode(b"not-zip"))
                .is_err()
        );
        manager
            .write_import_chunk(id, purpose, 0, &STANDARD.encode(&bytes))
            .unwrap();
        assert!(
            manager
                .finish_import_upload(id, FileUploadPurpose::CustomJar)
                .is_err()
        );
        let mut token = manager.finish_import_upload(id, purpose).unwrap().path;
        assert_eq!(token, format!("{id}.zip"));
        let mut old = token.clone();
        manager.claim_client_pack(&mut token).unwrap();
        assert!(manager.claim_client_pack(&mut old).is_err());
        for _ in 0..2 {
            let staging = tempfile::tempdir().unwrap();
            assert!(
                manager
                    .extract_for_review(&token, staging.path(), false)
                    .unwrap()
                    .ignored
                    .is_empty()
            );
            assert!(staging.path().join("config/a.json").is_file());
            assert_eq!(
                fs::read(staging.path().join("mods/a.jar")).unwrap(),
                b"sample"
            );
        }
        manager.discard_client_pack(&token);
        assert!(
            manager
                .extract_for_review(&token, root.path(), false)
                .is_err()
        );

        let purpose = FileUploadPurpose::CustomJar;
        let start = manager
            .begin_scoped_upload(&owner, "server.jar", 16384, purpose)
            .unwrap();
        let id = &start.upload_id;
        bytes.resize(16384, 0);
        manager
            .write_import_chunk(id, purpose, 0, &STANDARD.encode(&bytes))
            .unwrap();
        let jar = manager.finish_import_upload(id, purpose).unwrap().path;
        assert_eq!(jar, format!("{id}.jar"));
        let path = token_jar_path(&manager.custom_import_root, &jar).unwrap();
        assert_eq!(fs::read(path).unwrap(), bytes);
    }

    #[test]
    fn import_only_mods_and_config_from_one_root() {
        let data = tempfile::tempdir().unwrap();
        let file = pack(&[
            "my pack/Mods/A.JAR",
            "my pack/config/client.json5",
            "my pack/defaultconfigs/m/m.toml",
            "my pack/.helix.json",
            "my pack/config/cloud/credentials.json",
            "my pack/config/x.bat",
            "my pack/world/level.dat",
            "my pack/mods/nested/b.jar",
            "my pack/config/.hidden.cfg",
            "my pack/config/server.properties",
            "my pack/scripts/x.js",
            "my pack/server.properties",
        ]);
        let (count, ignored) = extract(file, data.path(), false).unwrap();
        assert_eq!(count, 3);
        assert_eq!(ignored.len(), 9);
        assert!(ignored.contains(&"my pack/mods/nested/b.jar".to_owned()));
        for path in [
            "mods/A.jar",
            "config/client.json5",
            "defaultconfigs/m/m.toml",
        ] {
            assert_eq!(fs::read(data.path().join(path)).unwrap(), b"sample");
        }
    }

    #[test]
    fn accepts_config_only_for_existing_servers_and_reports_ignored_files() {
        let data = tempfile::tempdir().unwrap();
        let files = [
            "config/options.toml",
            "config/token.cfg",
            "server.jar",
            "saves/world.dat",
        ];
        assert!(extract(pack(&files), data.path(), false).is_err());
        let (count, ignored) = extract(pack(&files), data.path(), true).unwrap();
        assert_eq!(count, 1);
        assert_eq!(
            ignored,
            ["config/token.cfg", "saves/world.dat", "server.jar"]
        );
        assert!(!data.path().join("mods").exists());
        assert!(data.path().join("config/options.toml").is_file());
        assert!(extract(pack(&["readme.txt"]), data.path(), true).is_err());
    }

    #[test]
    fn flat_jar_archive_never_promotes_unrelated_files() {
        let data = tempfile::tempdir().unwrap();
        let (count, ignored) =
            extract(pack(&["a.JAR", "b.jar", ".hidden.jar"]), data.path(), false).unwrap();
        assert_eq!(count, 2);
        assert_eq!(ignored, [".hidden.jar"]);
        assert!(data.path().join("mods/a.jar").is_file());
        assert!(extract(pack(&["server.jar", "config/x.json"]), data.path(), false).is_err());
    }

    #[test]
    fn blocks_multiple_roots_duplicates_and_unsafe_paths() {
        for paths in [
            vec!["one/mods/A.jar", "two/config/evil.json"],
            vec!["mods/x.jar", "mods/X.jar"],
            vec!["mods/x.jar", "../escape"],
            vec!["mods/x.jar", "config/../x.jar"],
            vec!["mods/x.jar", "config\\escape.json"],
            vec!["config/no-mod.json"],
        ] {
            let data = tempfile::tempdir().unwrap();
            assert!(extract(pack(&paths), data.path(), false).is_err());
            assert_eq!(fs::read_dir(data.path()).unwrap().count(), 0);
        }
    }

    #[test]
    fn blocks_injected_staging_symlinks_and_forged_upload_paths() {
        let root = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        symlink(root.path(), data.path().join("mods")).unwrap();
        assert!(extract(pack(&["mods/a.jar"]), data.path(), false).is_err());
        assert!(!root.path().join("a.jar").exists());
        let token = format!("{}.{}.zip", Uuid::new_v4(), Uuid::new_v4());
        let path = client_archive_path(root.path(), &token).unwrap();
        let original = root.path().join("original.zip");
        fs::write(&original, b"private").unwrap();
        symlink(&original, &path).unwrap();
        for bad in [
            "../original.zip",
            "original.zip",
            path.to_str().unwrap(),
            &token,
        ] {
            assert!(open_upload(root.path(), bad).is_err());
        }
        fs::remove_file(&path).unwrap();
        fs::hard_link(&original, &path).unwrap();
        assert!(open_upload(root.path(), &token).is_err());
        assert_eq!(fs::read(original).unwrap(), b"private");
    }
}

//! A review only reads the upload and stopped instance. Applying rechecks the
//! same inputs under the server lock. No scan or hook runs on ordinary starts.
use super::*;
use helix_privd::ClientPackReview;
use rustix::fs::{CWD, RenameFlags, renameat_with};
use std::os::unix::fs::{DirBuilderExt as _, chown};

struct Scratch {
    path: PathBuf,
    preserve: bool,
}
impl Scratch {
    fn new(root: &Path) -> Result<Self, String> {
        let path = root.join(format!(".helix-review-{}", Uuid::new_v4()));
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&path)
            .map_err(|_| "Cannot create private import staging")?;
        Ok(Self {
            path,
            preserve: false,
        })
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        if !self.preserve {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

#[derive(Serialize, Default)]
pub(super) struct Review {
    pub(super) install: Vec<String>,
    replace: Vec<String>,
    ignored: Vec<String>,
    release: Option<Value>,
    pub(super) disabled: Vec<String>,
    pub(super) quarantined: Vec<String>,
    pub(super) warnings: Vec<String>,
    can_apply: bool,
    review_id: String,
    #[serde(skip)]
    pub(super) scanned: usize,
}

impl Review {
    pub(super) fn confirm(&self, id: Option<&str>) -> Result<(), String> {
        if id.is_some_and(|s| s != self.review_id) {
            return Err("The pack or destination changed. Review the files again.".into());
        }
        if !self.can_apply {
            return Err(
                "No installable files remain. Check the disabled and quarantined files.".into(),
            );
        }
        Ok(())
    }
}

// Only durable installs need to flush files. Call before attaching existing
// world data. Persist directory entries bottom-up, including new subfolders.
fn sync_incoming(path: &Path) -> Result<(), String> {
    for entry in fs::read_dir(path).map_err(|_| "Cannot list staged files")? {
        let path = entry.map_err(|_| "Cannot read staged entry")?.path();
        let meta = fs::symlink_metadata(&path).map_err(|_| "Cannot inspect staged entry")?;
        if meta.is_dir() {
            sync_incoming(&path)?;
        } else if meta.is_file() {
            File::open(path)
                .and_then(|file| file.sync_all())
                .map_err(|_| "Cannot save a staged import file")?;
        } else {
            return Err("Unsafe staged file".into());
        }
    }
    sync_directory(path)
}

// Refuse links, including intermediate directories, before checking a
// collision. An existing server is controlled by the game user.
fn destination(root: &Path, rel: &str) -> Result<Option<fs::Metadata>, String> {
    let mut path = root.to_owned();
    let mut components = rel.split('/').peekable();
    while let Some(name) = components.next() {
        if matches!(name, "" | "." | "..") {
            return Err("Invalid import destination".into());
        }
        path.push(name);
        match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Ok(meta) if components.peek().is_some() && meta.is_dir() => {}
            Ok(meta) if components.peek().is_none() && meta.is_file() => return Ok(Some(meta)),
            _ => {
                return Err(format!(
                    "Cannot safely replace {rel}. Check links and file types."
                ));
            }
        }
    }
    Err("Missing import destination".into())
}

fn stamp(digest: &mut Sha256, path: &str, meta: &fs::Metadata) {
    digest.update((path.len() as u64).to_le_bytes());
    digest.update(path.as_bytes());
    for n in [
        meta.dev(),
        meta.ino(),
        meta.len(),
        meta.mtime() as u64,
        meta.mtime_nsec() as u64,
        meta.ctime() as u64,
        meta.ctime_nsec() as u64,
    ] {
        digest.update(n.to_le_bytes());
    }
}

fn stamp_mods(digest: &mut Sha256, root: &Path) -> Result<(), String> {
    let path = root.join("mods");
    match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Ok(m) if m.is_dir() => {}
        _ => return Err("Cannot safely inspect installed mods".into()),
    }
    let mut paths = Vec::new();
    for entry in fs::read_dir(path).map_err(|_| "Cannot list mods")? {
        let path = entry.map_err(|_| "Cannot list mod")?.path();
        if path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("jar"))
        {
            paths.push(path);
        }
        if paths.len() > 8192 {
            return Err("Too many installed mods".into());
        }
    }
    paths.sort();
    for path in paths {
        let meta = fs::symlink_metadata(&path).map_err(|_| "Cannot verify installed mods")?;
        if !meta.is_file() {
            return Err("Expected a regular mod file".into());
        }
        stamp(
            digest,
            path.file_name()
                .and_then(|s| s.to_str())
                .ok_or("Invalid mod name")?,
            &meta,
        );
    }
    Ok(())
}

impl NativeManager {
    pub(crate) fn lock_storage_write(
        &self,
        request: &helix_privd::BrokerRequest,
        files: &crate::files::FileManager,
    ) -> Result<Option<InstanceOperationGuard<'_>>, String> {
        use helix_privd::{BrokerRequest as R, FileUploadTarget};
        let path = match request {
            R::CreateDirectory { parent, .. }
            | R::CreateFile { parent, .. }
            | R::BeginFileUpload {
                target: FileUploadTarget::Directory { parent },
                ..
            } => PathBuf::from(parent),
            R::WriteText { path, .. } | R::Rename { path, .. } | R::Trash { path } => {
                PathBuf::from(path)
            }
            R::FinishFileUpload {
                upload_id,
                purpose: FileUploadPurpose::Storage,
            } => files.upload_parent(upload_id)?,
            _ => return Ok(None),
        };
        let path =
            fs::canonicalize(path).map_err(|_| "Cannot resolve the selected storage path")?;
        if self.instance_root.starts_with(&path)
            && matches!(request, R::Trash { .. } | R::Rename { .. })
        {
            return Err("Cannot move the managed server root from Storage".into());
        }
        let Some(id) = path
            .strip_prefix(&self.instance_root)
            .ok()
            .and_then(|relative| relative.iter().next())
            .and_then(|name| name.to_str())
            .filter(|id| validate_id(id).is_ok())
        else {
            return Ok(None);
        };
        self.operations
            .shared(id, "a Storage write", Duration::ZERO)
            .map(Some)
    }

    // Network-enabled installer steps receive only the pinned launcher.
    // Merge their outputs without ever overwriting reviewed user files.
    pub(super) fn install_import_loader(
        &self,
        artifact: &Artifact,
        stage: &Path,
        uid: u32,
        image: &str,
    ) -> Result<Option<String>, String> {
        let clean = Scratch::new(&self.instance_root)?;
        let work = clean.path.join("loader");
        fs::create_dir(&work)
            .and_then(|_| fs::rename(stage.join("server.jar"), work.join("server.jar")))
            .map_err(|_| "Cannot isolate the loader installer")?;
        let args = self.run_loader_installer(artifact, &work, uid, image)?;
        for entry in fs::read_dir(work).map_err(|_| "Cannot inspect the installed loader")? {
            let entry = entry.map_err(|_| "Cannot read loader files")?;
            let name = entry.file_name();
            if matches!(
                name.to_str(),
                Some("mods" | "config" | "defaultconfigs" | "disabled-mods")
            ) {
                if entry.file_type().is_ok_and(|t| t.is_dir())
                    && fs::read_dir(entry.path()).is_ok_and(|mut d| d.next().is_none())
                {
                    continue;
                }
                return Err(
                    "The loader installer produced unexpected mod or configuration files".into(),
                );
            }
            renameat_with(
                CWD,
                entry.path(),
                CWD,
                stage.join(name),
                RenameFlags::NOREPLACE,
            )
            .map_err(|_| "A loader file conflicts with the reviewed import")?;
        }
        Ok(args)
    }

    pub(super) fn prepare_import(
        &self,
        spec: &ClientPackReview,
        stage: &Path,
        existing: Option<&Path>,
    ) -> Result<Review, String> {
        let plan = self.plan_import(spec, stage, existing)?;
        sync_incoming(stage)?;
        Ok(plan)
    }

    fn plan_import(
        &self,
        spec: &ClientPackReview,
        stage: &Path,
        existing: Option<&Path>,
    ) -> Result<Review, String> {
        let archive = self.extract_for_review(&spec.source_path, stage, existing.is_some())?;
        let mut review = Review {
            ignored: archive.ignored,
            release: archive.release,
            ..Review::default()
        };
        let mut digest = Sha256::new();
        digest.update(
            serde_json::to_vec(&(
                &spec.instance_id,
                &spec.minecraft_version,
                &spec.loader,
                &spec.loader_version,
            ))
            .map_err(|_| "Cannot encode import versions")?,
        );
        if let Some(root) = existing {
            stamp_mods(&mut digest, root)?;
        }
        let mut changed = Vec::new();
        let mut hashes = std::collections::BTreeMap::new();
        let mut replacements = HashSet::new();
        for (rel, (size, hash)) in archive.files {
            digest.update((rel.len() as u64).to_le_bytes());
            digest.update(rel.as_bytes());
            digest.update(hash.as_bytes());
            if let Some(root) = existing
                && let Some(meta) = destination(root, &rel)?
            {
                stamp(&mut digest, &rel, &meta);
                if meta.len() == size && file_sha256(&root.join(&rel))? == hash {
                    fs::remove_file(stage.join(&rel)).map_err(|_| "Cannot skip unchanged file")?;
                    review.ignored.push(rel);
                    continue;
                }
                replacements.insert(rel.clone());
            }
            if rel.starts_with("mods/") {
                hashes.insert(rel.clone(), hash);
            }
            changed.push(rel);
        }
        review.quarantined = compatibility::quarantine_changed(
            stage,
            &spec.loader,
            &spec.minecraft_version,
            existing,
            &hashes,
        )?;
        let scan = if let Some(root) = existing {
            compatibility::scan_overlay(stage, root, &spec.loader, &spec.minecraft_version)?
        } else {
            compatibility::scan_for_review(stage, &spec.loader, &spec.minecraft_version)?
        };
        review.scanned = scan.scanned;
        review.warnings = scan.warnings;
        review.disabled = scan.excluded;
        if !review.quarantined.is_empty() {
            review
                .warnings
                .push("Quarantined invalid or incompatible JARs will stay outside mods.".into());
        }
        if !review.disabled.is_empty() && review.quarantined.is_empty() {
            fs::create_dir(stage.join("disabled-mods"))
                .map_err(|_| "Cannot prepare disabled mods")?;
        }
        let disabled: HashSet<_> = review.disabled.iter().collect();
        let quarantined: HashSet<_> = review.quarantined.iter().collect();
        for rel in changed {
            if quarantined.contains(&rel) {
                continue;
            }
            if disabled.contains(&rel) {
                let to = stage
                    .join("disabled-mods")
                    .join(rel.strip_prefix("mods/").ok_or("Invalid disabled mod")?);
                renameat_with(CWD, stage.join(&rel), CWD, to, RenameFlags::NOREPLACE)
                    .map_err(|_| "Cannot set aside client mod")?;
                continue;
            }
            if replacements.contains(&rel) {
                review.replace.push(rel);
            } else {
                review.install.push(rel);
            }
        }
        review.can_apply = if existing.is_some() {
            !review.install.is_empty() || !review.replace.is_empty()
        } else {
            review.install.iter().any(|p| p.starts_with("mods/"))
        };
        if !review.can_apply {
            review.warnings.push(
                if existing.is_some() {
                    "No changed, installable files remain."
                } else {
                    "A new server needs at least one active mod."
                }
                .into(),
            );
        }
        review.ignored.sort();
        let report = serde_json::to_vec(&review).map_err(|_| "Cannot encode import review")?;
        if report.len() > 2 * 1024 * 1024 {
            return Err("Too many file names to review. Split this import.".into());
        }
        digest.update(report);
        for byte in digest.finalize() {
            write!(review.review_id, "{byte:02x}").map_err(|_| "Cannot encode review ID")?;
        }
        Ok(review)
    }

    pub(super) fn check_import_target(&self, m: &InstanceManifest) -> Result<(), String> {
        if self.runtime_running_checked(m)? {
            return Err("Stop this server before proceeding. No files were changed.".into());
        }
        match fs::symlink_metadata(self.pending_path(&m.id)?) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Ok(meta)
                if meta.is_dir()
                    && fs::read_dir(self.pending_path(&m.id)?)
                        .is_ok_and(|mut d| d.next().is_none()) =>
            {
                Ok(())
            }
            _ => Err("Deploy or discard pending file changes first.".into()),
        }
    }

    pub(crate) fn review_client_pack(
        &self,
        request: &ClientPackReview,
        approval: Option<&str>,
        progress: &JobProgress<'_>,
    ) -> Result<Value, String> {
        // Scratch cleanup unlinks shared world files. Keep the server locked
        // until the original link counts are restored.
        let target = request.instance_id.as_deref().map(native_id);
        let _lock = target
            .map(|id| {
                self.begin_queued_operation(id, "a smart import", |waiting| progress(waiting, 6))
            })
            .transpose()?;
        let mut scratch = Scratch::new(&self.instance_root)?;
        let stage = scratch.path.join("files");
        fs::create_dir(&stage).map_err(|_| "Cannot stage import")?;
        progress("Checking archive and mod integrity", 8);
        let Some(id) = target else {
            if approval.is_some() {
                return Err("Select an existing server".into());
            }
            if !matches!(
                request.loader.as_str(),
                "fabric" | "forge" | "neoforge" | "quilt"
            ) {
                return Err("Choose a supported loader".into());
            }
            for v in [&request.minecraft_version, &request.loader_version] {
                validate_version(v)?;
                if !v.starts_with(|c: char| c.is_ascii_digit()) || v.contains("..") {
                    return Err("Specify exact versions".into());
                }
            }
            return Ok(json!(self.plan_import(request, &stage, None)?));
        };
        let m = self.load_manifest(id)?;
        self.require_minecraft_content(&m)?;
        let loader = match m.software {
            MinecraftSoftware::Fabric => "fabric",
            MinecraftSoftware::Quilt => "quilt",
            MinecraftSoftware::Forge => "forge",
            MinecraftSoftware::NeoForge => "neoforge",
            _ => return Err("Choose a Fabric, Quilt, Forge or NeoForge server".into()),
        };
        self.check_import_target(&m)?;
        let root = self.instance_path(id)?;
        if !fs::symlink_metadata(&root).is_ok_and(|m| m.is_dir()) {
            return Err("Cannot safely inspect the server directory".into());
        }
        let spec = ClientPackReview {
            instance_id: Some(id.into()),
            loader: loader.into(),
            loader_version: m.build.clone(),
            minecraft_version: m.minecraft_version.clone(),
            source_path: request.source_path.clone(),
        };
        let plan = self.plan_import(&spec, &stage, Some(&root))?;
        let Some(approved) = approval else {
            return Ok(json!(plan));
        };
        plan.confirm(Some(approved))?;
        progress(
            "Preparing the reviewed files without changing the server",
            28,
        );
        let disabled = plan.disabled.len() + plan.quarantined.len();
        if disabled > 0 {
            // Never overwrite a previously disabled file, even on repeated imports.
            let held = scratch.path.join("held");
            let dest = stage.join("disabled-mods");
            fs::rename(&dest, &held)
                .and_then(|_| fs::create_dir(&dest))
                .and_then(|_| fs::rename(held, dest.join(format!("import-{}", Uuid::new_v4()))))
                .map_err(|_| "Cannot preserve quarantined files")?;
        }
        self.chown_instance(&stage, m.run_uid)?;
        sync_incoming(&stage)?;
        let replace: HashSet<_> = plan.replace.iter().map(PathBuf::from).collect();
        merge_original(&root, &stage, Path::new(""), &replace, 0)?;
        progress("Testing the merged pack on a disposable world", 52);
        self.trial_client_import(
            &m,
            &stage,
            Instant::now() + Duration::from_secs(30 * 60),
            progress,
        )
        .map_err(|(reason, _)| format!("Trial failed. Original server unchanged. {reason}"))?;
        self.check_import_target(&m)?;
        let _catalog = self.begin_catalog_operation(id, "a smart import")?;
        let capture = self.capture_archive_reporting(&m, false, Some((progress, 80)))?;
        progress("Verifying the recovery backup", 90);
        let archive = capture.verify_and_publish(&m)?;
        let backup_id = backup_id_from_path(&archive);
        self.check_import_target(&m)?;
        progress("Activating the verified files atomically", 96);
        activate(&root, &mut scratch, sync_directory)
            .map_err(|e| format!("{e} Recovery backup: {backup_id}"))?;
        Ok(
            json!({"backup_id":backup_id,"installed":plan.install.len()+plan.replace.len(),"disabled":disabled}),
        )
    }
}

// Build a new directory tree without copying world data. Link only unchanged
// regular files. Never write to a shared inode, even to change its permissions.
// Only the separate, allowlisted trial copy is ever exposed to Java.
fn merge_original(
    original: &Path,
    candidate: &Path,
    relative: &Path,
    replace: &HashSet<PathBuf>,
    depth: u8,
) -> Result<(), String> {
    if depth > 96 {
        return Err("Server directory nesting exceeds import limits".into());
    }
    let source = original.join(relative);
    let dest = candidate.join(relative);
    let err =
        |_: std::io::Error| "Cannot prepare the server snapshot. Check storage and permissions.";
    let info = fs::symlink_metadata(&source).map_err(err)?;
    if !info.is_dir() {
        return Err("Expected a regular server directory".into());
    }
    for entry in fs::read_dir(&source).map_err(err)? {
        let entry = entry.map_err(err)?;
        if entry
            .file_name()
            .as_encoded_bytes()
            .starts_with(b".helix-upload-")
        {
            return Err("Wait for the outstanding file upload before importing.".into());
        }
        let rel = relative.join(entry.file_name());
        let target = candidate.join(&rel);
        let kind = entry.file_type().map_err(err)?;
        if kind.is_dir() {
            match fs::create_dir(&target) {
                Ok(()) => {}
                Err(e)
                    if e.kind() == std::io::ErrorKind::AlreadyExists
                        && fs::symlink_metadata(&target).is_ok_and(|m| m.is_dir()) => {}
                _ => return Err("An incoming file conflicts with a directory".into()),
            }
            merge_original(original, candidate, &rel, replace, depth + 1)?;
        } else if kind.is_file() {
            if !replace.contains(&rel) {
                fs::hard_link(entry.path(), target).map_err(err)?;
            } else if !fs::symlink_metadata(target).is_ok_and(|m| m.is_file()) {
                return Err("A reviewed replacement is missing".into());
            }
        } else {
            return Err("The server contains a link or special file. Smart import stopped before activation.".into());
        }
    }
    chown(&dest, Some(info.uid()), Some(info.gid())).map_err(err)?;
    fs::set_permissions(&dest, info.permissions()).map_err(err)?;
    sync_directory(&dest)
}

fn activate(
    root: &Path,
    scratch: &mut Scratch,
    sync: impl Fn(&Path) -> Result<(), String>,
) -> Result<(), String> {
    let original = root.parent().ok_or("Missing server parent")?;
    let candidate = scratch.path.join("files");
    let exchange = || renameat_with(CWD, root, CWD, &candidate, RenameFlags::EXCHANGE);
    exchange().map_err(|_| "Atomic activation unavailable. Original server unchanged.")?;
    // The previous installation now lives in scratch. Never let automatic
    // cleanup unlink it while neither activation nor rollback is durable.
    scratch.preserve = true;
    if let Err(reason) = sync(original).and_then(|_| sync(&scratch.path)) {
        exchange().map_err(|_| {
            let recovery = scratch.path.file_name().unwrap_or_default().to_string_lossy();
            format!(
                "Could not roll back after {reason}. Original files retained under {recovery}/files. Restore the verified backup before starting."
            )
        })?;
        sync_directory(original)?;
        sync_directory(&scratch.path)?;
        scratch.preserve = false;
        return Err(format!("Original server restored after {reason}"));
    }
    scratch.preserve = false;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use std::io::Cursor;
    use zip::{ZipWriter, write::SimpleFileOptions};

    fn zip(items: &[(&str, &[u8])]) -> Vec<u8> {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, contents) in items {
            zip.start_file(*name, SimpleFileOptions::default()).unwrap();
            zip.write_all(contents).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    fn upload(m: &NativeManager, bytes: &[u8]) -> ClientPackReview {
        let purpose = FileUploadPurpose::ClientPack;
        let id = m
            .begin_scoped_upload(
                &Uuid::new_v4().to_string(),
                "example.zip",
                bytes.len() as u64,
                purpose,
            )
            .unwrap()
            .upload_id;
        m.write_import_chunk(&id, purpose, 0, &STANDARD.encode(bytes))
            .unwrap();
        let path = m.finish_import_upload(&id, purpose).unwrap().path;
        ClientPackReview {
            source_path: path,
            loader: "fabric".into(),
            minecraft_version: "1.21.1".into(),
            loader_version: "0.16.14".into(),
            instance_id: None,
        }
    }

    #[test]
    fn new_import_reports_all_decisions_and_rechecks_pins_after_claim() {
        let fixture = restore_tests::Fixture::new();
        let m = &fixture.manager;
        let client = zip(&[(
            "fabric.mod.json",
            br#"{"id":"visual","environment":"client"}"#,
        )]);
        let active = zip(&[("fabric.mod.json", br#"{"id":"shared","environment":"*"}"#)]);
        let bytes = zip(&[
            (
                "pack/minecraftinstance.json",
                br#"{"installedModpack":{"addonID":42,"fileID":517}}"#,
            ),
            ("pack/mods/visual.jar", &client),
            ("pack/mods/shared.jar", &active),
            ("pack/mods/broken.jar", b"spoofed"),
            ("pack/screenshots/picture.png", b"picture"),
            ("pack/config/local.toml", b"ok=true"),
        ]);
        let mut request = upload(m, &bytes);
        let preview = m.review_client_pack(&request, None, &|_, _| {}).unwrap();
        assert_eq!(preview["release"], json!({"project":"42","file":"517"}));
        assert_eq!(
            preview["install"],
            json!(["config/local.toml", "mods/shared.jar"])
        );
        assert_eq!(preview["disabled"], json!(["mods/visual.jar"]));
        assert_eq!(preview["quarantined"], json!(["mods/broken.jar"]));
        assert_eq!(preview["ignored"].as_array().unwrap().len(), 2);
        m.claim_client_pack(&mut request.source_path).unwrap();
        let stage = tempfile::tempdir().unwrap();
        let report = m.prepare_import(&request, stage.path(), None).unwrap();
        report.confirm(preview["review_id"].as_str()).unwrap();
        assert!(stage.path().join("disabled-mods/broken.jar").exists());
        assert!(!stage.path().join("mods/visual.jar").exists());
        request.minecraft_version = "1.21.2".into();
        let again = tempfile::tempdir().unwrap();
        assert!(
            m.prepare_import(&request, again.path(), None)
                .unwrap()
                .confirm(preview["review_id"].as_str())
                .is_err()
        );
        let bad = upload(m, &zip(&[("mods/broken.jar", b"spoofed")]));
        assert_eq!(
            m.review_client_pack(&bad, None, &|_, _| {}).unwrap()["can_apply"],
            false
        );
    }

    #[test]
    fn storage_cannot_change_or_publish_into_a_locked_server() {
        use helix_privd::BrokerRequest as R;
        let fixture = restore_tests::Fixture::new();
        let manager = &fixture.manager;
        let data = manager.instance_path(&fixture.id).unwrap();
        let files = crate::files::FileManager::new(vec![manager.instance_root.clone()]).unwrap();
        let request = R::CreateFile {
            parent: data.to_string_lossy().into_owned(),
            name: "test.txt".into(),
        };
        let guard = manager
            .begin_instance_operation(&fixture.id, "a smart import")
            .unwrap();
        assert!(manager.lock_storage_write(&request, &files).is_err());
        drop(guard);
        assert!(
            manager
                .lock_storage_write(&request, &files)
                .unwrap()
                .is_some()
        );
        let scratch = Scratch::new(&manager.instance_root).unwrap();
        assert!(
            files
                .existing_managed_directory(scratch.path.to_str().unwrap())
                .is_err()
        );
        fs::write(data.join(".helix-upload-test"), b"in progress").unwrap();
        let candidate = tempfile::tempdir().unwrap();
        assert!(
            merge_original(&data, candidate.path(), Path::new(""), &HashSet::new(), 0)
                .unwrap_err()
                .contains("upload")
        );
    }

    #[test]
    fn interrupted_exchange_restores_original_tree_and_preserves_world() {
        let root = tempfile::tempdir().unwrap();
        let original = root.path().join("original");
        let mut scratch = Scratch::new(root.path()).unwrap();
        let candidate = scratch.path.join("files");
        for dir in [&original, &candidate] {
            fs::create_dir_all(dir.join("config")).unwrap();
        }
        fs::write(original.join("level.dat"), b"world").unwrap();
        fs::write(original.join("config/x"), b"old").unwrap();
        fs::write(candidate.join("config/x"), b"new").unwrap();
        merge_original(
            &original,
            &candidate,
            Path::new(""),
            &HashSet::from([PathBuf::from("config/x")]),
            0,
        )
        .unwrap();
        assert!(
            activate(&original, &mut scratch, |_| Err("fault".into()))
                .unwrap_err()
                .contains("restored")
        );
        assert_eq!(fs::read(original.join("config/x")).unwrap(), b"old");
        assert_eq!(fs::read(original.join("level.dat")).unwrap(), b"world");
        std::os::unix::fs::symlink(root.path(), original.join("mods")).unwrap();
        assert!(destination(&original, "mods/test.jar").is_err());
    }

    #[test]
    fn failed_swap_back_keeps_the_parked_original_after_cleanup() {
        let root = tempfile::tempdir().unwrap();
        let original = root.path().join("server");
        let mut scratch = Scratch::new(root.path()).unwrap();
        let candidate = scratch.path.join("files");
        fs::create_dir(&original).unwrap();
        fs::write(original.join("level.dat"), b"original").unwrap();
        fs::create_dir(&candidate).unwrap();
        let failure = activate(&original, &mut scratch, |_| {
            // Make the live path unavailable to the attempted exchange back.
            fs::rename(&original, root.path().join("interrupted")).unwrap();
            Err("fault".into())
        })
        .unwrap_err();
        assert!(failure.contains("Original files retained"));
        drop(scratch);
        assert_eq!(fs::read(candidate.join("level.dat")).unwrap(), b"original");
    }

    #[test]
    fn existing_config_import_rejects_pending_and_stale_then_trials_backs_up_and_restores() {
        let mut fixture = restore_tests::Fixture::new();
        let m = &mut fixture.manager;
        let id = &fixture.id;
        let root = m.instance_path(id).unwrap();
        let mut manifest = m.load_manifest(id).unwrap();
        manifest.software = MinecraftSoftware::NeoForge;
        manifest.runtime_image = format!("eclipse-temurin@sha256:{}", "a".repeat(64));
        if manifest.run_uid == 0 {
            manifest.run_uid = 20000;
        }
        write_manifest(&m.manifest_path(id).unwrap(), &manifest).unwrap();
        fs::create_dir(root.join("config")).unwrap();
        fs::write(root.join("server.jar"), b"launcher").unwrap();
        let config = root.join("config/x.toml");
        fs::write(&config, b"old").unwrap();
        let mut request = upload(m, &zip(&[("config/x.toml", b"new")]));
        request.instance_id = Some(format!("helix:{id}"));
        assert!(
            m.review_client_pack(&request, None, &|_, _| {})
                .unwrap_err()
                .contains("pending")
        );
        fs::remove_file(m.pending_path(id).unwrap().join("draft")).unwrap();
        let preview = m.review_client_pack(&request, None, &|_, _| {}).unwrap();
        assert_eq!(preview["replace"], json!(["config/x.toml"]));
        assert_eq!(fs::read(&config).unwrap(), b"old");
        fs::write(&config, b"edited").unwrap();
        assert!(
            m.review_client_pack(&request, preview["review_id"].as_str(), &|_, _| {})
                .unwrap_err()
                .contains("changed")
        );
        let docker = m.state_root.join("fixture-docker");
        let payload = br#"{"version":{"name":"1.21.1"},"players":{"online":0}}"#;
        let mut packet = vec![payload.len() as u8 + 2, 0, payload.len() as u8];
        packet.extend(payload);
        fs::write(&docker,format!(r#"#!/bin/sh
case "$1" in
container) exit 0 ;;
create) printf '%064d\n' 1 ;;
start|rm) exit 0 ;;
inspect) if test -f "$0.fail"; then echo 'false|false|true|137|0'; else echo 'true|false|false|0|0'; fi ;;
exec) echo '{}' ;;
*) exit 1 ;;
esac
"#,STANDARD.encode(packet))).unwrap();
        fs::set_permissions(&docker, fs::Permissions::from_mode(0o700)).unwrap();
        m.docker_binary = docker.clone();
        fs::write(docker.with_extension("fail"), b"").unwrap();
        let preview = m.review_client_pack(&request, None, &|_, _| {}).unwrap();
        assert!(
            m.review_client_pack(&request, preview["review_id"].as_str(), &|_, _| {})
                .unwrap_err()
                .contains("Trial failed")
        );
        assert_eq!(fs::read(&config).unwrap(), b"edited");
        fs::remove_file(docker.with_extension("fail")).unwrap();
        let preview = m.review_client_pack(&request, None, &|_, _| {}).unwrap();
        let applied = m
            .review_client_pack(&request, preview["review_id"].as_str(), &|_, _| {})
            .unwrap();
        assert_eq!(fs::read(&config).unwrap(), b"new");
        assert_eq!(fs::read(root.join("world")).unwrap(), b"current");
        let same = m.review_client_pack(&request, None, &|_, _| {}).unwrap();
        assert_eq!(same["can_apply"], false);
        assert_eq!(same["ignored"], json!(["config/x.toml"]));
        m.docker_binary = PathBuf::from("/bin/true");
        let result = m.restore_backup(id, applied["backup_id"].as_str().unwrap());
        if rustix::process::geteuid().is_root() {
            result.unwrap();
            assert_eq!(fs::read(&config).unwrap(), b"edited");
            assert_eq!(fs::metadata(root.join("server.jar")).unwrap().uid(), 0);
        } else {
            // Restore must refuse to publish a launcher it cannot protect.
            assert!(result.unwrap_err().contains("could not protect server.jar"));
            assert_eq!(fs::read(&config).unwrap(), b"new");
        }
        assert_eq!(fs::read(root.join("server.jar")).unwrap(), b"launcher");
        assert_eq!(fs::read(root.join("world")).unwrap(), b"current");
    }
}

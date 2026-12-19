//! A trial never enters the activation, backup or recovery paths. Its only
//! writable files are disposable. In particular, do not bootstrap legacy locks.
use super::*;
use rustix::fs::{self as sys, Mode, OFlags};
use std::os::unix::fs::{DirBuilderExt as _, MetadataExt as _};

mod clone;

const READ: OFlags = OFlags::RDONLY
    .union(OFlags::NOFOLLOW)
    .union(OFlags::NONBLOCK)
    .union(OFlags::CLOEXEC);

fn existing_eula(root: &File) -> Result<Vec<u8>, String> {
    let error = "An existing, accepted Minecraft EULA is required for this test.";
    let file = File::from(sys::openat(root, "eula.txt", READ, Mode::empty()).map_err(|_| error)?);
    let meta = file.metadata().map_err(|_| error)?;
    if !meta.is_file() || meta.nlink() != 1 || meta.len() > 4096 {
        return Err(error.into());
    }
    let mut text = String::new();
    file.take(4097)
        .read_to_string(&mut text)
        .map_err(|_| error)?;
    if text.len() > 4096
        || !text
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty() && !line.starts_with('#'))
            .eq(["eula=true"])
    {
        return Err(error.into());
    }
    Ok(text.into_bytes())
}

// The candidate already contains the publisher's next release. Mirror the
// real activation policy within the trial's five local input directories.
// Read through checked descriptors. Never hard-link, rename or chmod a source.
struct LocalInputs<'a> {
    staged: &'a Path,
    managed: HashSet<&'a str>,
    preserved: &'a HashSet<String>,
    deadline: Instant,
    entries: usize,
    bytes: u64,
    copied: usize,
}

impl LocalInputs<'_> {
    fn visit(&mut self, parent: &File, name: &str, path: &str) -> Result<(), String> {
        let error = "Cannot safely copy local files for the update trial.";
        if name == "level.dat" && !path.starts_with("world/") {
            return Err(
                "A world was found inside a runtime folder. The trial was cancelled.".into(),
            );
        }
        if self.entries == 0 || Instant::now() >= self.deadline {
            return Err("Too many local files or not enough time to complete the trial.".into());
        }
        self.entries -= 1;
        validate_relative_path(path, &MrpackLimits::default())?;
        let meta = sys::statat(parent, name, sys::AtFlags::SYMLINK_NOFOLLOW).map_err(|_| error)?;
        let directory = match sys::FileType::from_raw_mode(meta.st_mode) {
            sys::FileType::Directory => true,
            sys::FileType::RegularFile => false,
            _ => return Err("Local links and special files cannot be used in a trial.".into()),
        };
        let source = File::from(sys::openat(parent, name, READ, Mode::empty()).map_err(|_| error)?);
        let info = source.metadata().map_err(|_| error)?;
        if info.is_dir() && directory {
            let mut buffer = Vec::<u8>::with_capacity(8192);
            let mut listing = sys::RawDir::new(&source, buffer.spare_capacity_mut());
            while let Some(item) = listing.next() {
                let item = item.map_err(|_| error)?;
                let child = item.file_name().to_str().map_err(|_| error)?;
                if !matches!(child, "." | "..") {
                    self.visit(&source, child, &format!("{path}/{child}"))?;
                }
            }
            return Ok(());
        }
        if directory || !info.is_file() || info.nlink() != 1 {
            return Err(error.into());
        }
        let preserve = self.preserved.contains(path);
        if self.managed.contains(path) && !preserve {
            return Ok(());
        }
        self.bytes = self
            .bytes
            .checked_sub(info.len())
            .ok_or("Trial copy limit reached. Check disk space and keep cloned runtime and world files below 1 GiB.")?;
        ensure_safe_modpack_parent(self.staged, path, true)?;
        let target = self.staged.join(path);
        if preserve {
            match fs::remove_file(&target) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err(error.into()),
            }
        }
        let mut output = OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&target)
            .map_err(|_| error)?;
        if std::io::copy(&mut source.take(info.len() + 1), &mut output).map_err(|_| error)?
            != info.len()
        {
            return Err("A local file changed while preparing the trial.".into());
        }
        self.copied += 1;
        Ok(())
    }
}

fn overlay_local_inputs(
    source: &File,
    staged: &Path,
    old: &ModpackLock,
    preserved: &HashSet<String>,
    deadline: Instant,
) -> Result<usize, String> {
    let mut inputs = LocalInputs {
        staged,
        managed: old
            .managed_files
            .iter()
            .map(|file| file.path.as_str())
            .collect(),
        preserved,
        deadline,
        entries: 40_000,
        bytes: fs2::available_space(staged)
            .unwrap_or(0)
            .saturating_sub(2 << 30)
            .min(12 << 30),
        copied: 0,
    };
    for name in ["mods", "config", "defaultconfigs", "kubejs", "scripts"] {
        match sys::statat(source, name, sys::AtFlags::SYMLINK_NOFOLLOW) {
            Err(rustix::io::Errno::NOENT) => continue,
            Ok(meta) if sys::FileType::from_raw_mode(meta.st_mode) == sys::FileType::Directory => {
                inputs.visit(source, name, name)?
            }
            _ => return Err("The trial requires real local input directories.".into()),
        }
    }
    Ok(inputs.copied)
}

impl NativeManager {
    pub(crate) fn preview_modpack_update(
        &self,
        instance_id: &str,
        installed_version_id: &str,
        version_id: &str,
        progress: &JobProgress<'_>,
    ) -> Result<Value, String> {
        let id = super::super::native_id(instance_id);
        let _guard = self.begin_instance_operation(id, "a modpack update trial")?;
        let manifest = self.load_manifest(id)?;
        self.check_import_target(&manifest)?;
        let installed = manifest
            .modpack
            .as_ref()
            .ok_or("Choose a tracked modpack.")?;
        if installed.version_id != installed_version_id {
            return Err("The installed pack changed. Refresh before testing.".into());
        }
        let data = self.instance_path(id)?;
        let source = File::from(
            sys::open(&data, READ | OFlags::DIRECTORY, Mode::empty())
                .map_err(|_| "Cannot access the installed server safely.")?,
        );
        let eula = existing_eula(&source)?;
        let old = read_modpack_lock(&data)?;
        validate_lock_identity(&old, installed)?;
        progress("Checking the selected catalog release", 10);
        let candidate = self
            .latest_modpack_update(installed)?
            .filter(|candidate| candidate.version_id == version_id)
            .ok_or("The available update changed. Refresh before testing.")?;

        let deadline = Instant::now() + INSTALL_DEADLINE;
        let staged = self
            .instance_root
            .join(format!(".helix-modpack-update-trial-{}", Uuid::new_v4()));
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&staged)
            .map_err(|_| "Cannot create a private update workspace.")?;
        let _workspace = UpdateWorkspace {
            root: &self.instance_root,
            path: &staged,
        };
        let prepared = self.prepare_modpack_update(
            &manifest, installed, version_id, &staged, deadline, progress,
        )?;
        let updated = prepared
            .manifest
            .modpack
            .as_ref()
            .ok_or("Missing staged pack identity.")?;
        validate_lock_identity(&prepared.lock, updated)?;
        if updated.version_id != version_id
            || updated.project_id != installed.project_id
            || updated.provider != installed.provider
        {
            return Err("The staged update does not match the selected release.".into());
        }
        self.check_import_target(&manifest)?;
        progress("Checking for conflicts with installed files", 55);
        let preserved = preflight_modpack_activation(&data, &staged, &old, &prepared.lock)?;
        progress(
            "Copying local mods and configuration into private storage",
            64,
        );
        let copied = overlay_local_inputs(&source, &staged, &old, &preserved, deadline)?;
        if eula != existing_eula(&source)? {
            return Err("The server EULA changed. Refresh before testing.".into());
        }
        self.trial_with_eula(&prepared.manifest, &staged, deadline, progress, &eula)
            .map_err(|(message, _private_logs)| message)?;
        progress("Removing the disposable update workspace", 97);
        remove_modpack_update_workspace(&self.instance_root, &staged)?;
        Ok(json!({
            "instance_id": instance_id, "installed_version_id": installed_version_id,
            "version_id": version_id, "version_number": candidate.version_number,
            "fresh_world": true, "updated": false, "local_files": copied,
            "managed_files": prepared.lock.managed_files.len(),
            "excluded_files": prepared.scan.excluded.len(), "warnings": prepared.scan.warnings.len()
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    fn lock() -> ModpackLock {
        ModpackLock {
            schema_version: 1,
            provider: helix_privd::ModpackProvider::Modrinth,
            project_id: "project".into(),
            version_id: "installed".into(),
            managed_files: ["config/tuning.toml", "mods/removed.jar", "mods/new.jar"]
                .iter()
                .map(|path| ManagedModpackFile {
                    path: (*path).to_owned(),
                    sha256: "a".repeat(64),
                })
                .collect(),
        }
    }

    #[test]
    fn trial_requires_preexisting_unambiguous_eula_and_never_changes_it() {
        let root = tempfile::tempdir().unwrap();
        let dir = File::open(root.path()).unwrap();
        let path = root.path().join("eula.txt");
        assert!(existing_eula(&dir).is_err());
        assert!(!path.exists());
        for text in [
            "eula=false",
            "eula=true\neula=false",
            "eula=true\nsetting=something",
        ] {
            fs::write(&path, text).unwrap();
            assert!(existing_eula(&dir).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), text);
        }
        let accepted = b"# Agreed\r\neula=true\r\n";
        fs::write(&path, accepted).unwrap();
        assert_eq!(existing_eula(&dir).unwrap(), accepted);
        fs::rename(&path, root.path().join("other")).unwrap();
        symlink("other", &path).unwrap();
        assert!(existing_eula(&dir).is_err());
    }

    #[test]
    fn overlay_preserves_local_files_without_cloning_worlds_credentials_or_old_mods() {
        let source = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        let old = source.path();
        let new = target.path();
        for folder in ["config", "mods"] {
            fs::create_dir(old.join(folder)).unwrap();
            fs::create_dir(new.join(folder)).unwrap();
        }
        fs::create_dir(old.join("world")).unwrap();
        fs::write(old.join("world/level.dat"), "precious").unwrap();
        fs::write(old.join("server.properties"), "sensitive").unwrap();
        fs::write(old.join("mods/removed.jar"), "old").unwrap();
        fs::write(old.join("mods/new.jar"), "old").unwrap();
        fs::write(old.join("mods/extra.jar"), "extra").unwrap();
        fs::write(new.join("mods/new.jar"), "new").unwrap();
        fs::write(old.join("config/tuning.toml"), "owner").unwrap();
        fs::write(new.join("config/tuning.toml"), "publisher").unwrap();
        let preserved = HashSet::from(["config/tuning.toml".to_owned()]);
        let dir = File::open(old).unwrap();
        let count = overlay_local_inputs(
            &dir,
            new,
            &lock(),
            &preserved,
            Instant::now() + INSTALL_DEADLINE,
        )
        .unwrap();
        assert_eq!(count, 2);
        assert_eq!(fs::read(new.join("mods/new.jar")).unwrap(), b"new");
        assert_eq!(fs::read(new.join("config/tuning.toml")).unwrap(), b"owner");
        for path in ["world", "mods/removed.jar", "server.properties"] {
            assert!(!new.join(path).exists());
        }
        fs::write(new.join("mods/extra.jar"), "trial").unwrap();
        assert_eq!(fs::read(old.join("mods/extra.jar")).unwrap(), b"extra");
        assert_eq!(fs::read(old.join("mods/removed.jar")).unwrap(), b"old");
    }

    #[test]
    fn overlay_rejects_links_and_expired_deadlines() {
        let source = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        let dir = File::open(source.path()).unwrap();
        let mods = source.path().join("mods");
        fs::create_dir(&mods).unwrap();
        let attempt = |deadline| {
            overlay_local_inputs(&dir, target.path(), &lock(), &HashSet::new(), deadline)
        };
        assert!(attempt(Instant::now()).is_err());
        let outside = source.path().join("private");
        fs::write(&outside, "sensitive").unwrap();
        let link = mods.join("bad.jar");
        symlink(&outside, &link).unwrap();
        assert!(attempt(Instant::now() + INSTALL_DEADLINE).is_err());
        fs::remove_file(&link).unwrap();
        fs::hard_link(outside, &link).unwrap();
        assert!(attempt(Instant::now() + INSTALL_DEADLINE).is_err());
        assert!(!target.path().join("mods/bad.jar").exists());
    }
}

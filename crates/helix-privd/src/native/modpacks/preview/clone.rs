//! Disposable clone of the installed runtime, never registered as a server.
//! Only the private copy is visible to the offline container.
use super::*;
use crate::native::{
    MAX_PROPERTIES_BYTES, import_trial::TRIAL_PROPERTIES, native_id, parse_properties,
};

fn plugin_server(software: MinecraftSoftware) -> bool {
    matches!(
        software,
        MinecraftSoftware::Paper
            | MinecraftSoftware::Folia
            | MinecraftSoftware::Purpur
            | MinecraftSoftware::Leaves
            | MinecraftSoftware::Pufferfish
    )
}

fn require_default_world(root: &File, software: MinecraftSoftware) -> Result<(), String> {
    let error =
        "World tests require one default world folder with level.dat and no separate dimensions.";
    if plugin_server(software) {
        return Err("Use a fresh world for plugin servers with split dimension storage.".into());
    }
    let settings =
        File::from(sys::openat(root, "server.properties", READ, Mode::empty()).map_err(|_| error)?);
    let info = settings.metadata().map_err(|_| error)?;
    if !info.is_file() || info.nlink() != 1 || info.len() > MAX_PROPERTIES_BYTES {
        return Err(error.into());
    }
    let mut text = String::new();
    settings
        .take(MAX_PROPERTIES_BYTES + 1)
        .read_to_string(&mut text)
        .map_err(|_| error)?;
    if text.len() as u64 > MAX_PROPERTIES_BYTES
        || parse_properties(&text)
            .get("level-name")
            .is_some_and(|name| name != "world")
    {
        return Err(error.into());
    }
    for name in ["world_nether", "world_the_end"] {
        if !matches!(
            sys::statat(root, name, sys::AtFlags::SYMLINK_NOFOLLOW),
            Err(rustix::io::Errno::NOENT)
        ) {
            return Err(error.into());
        }
    }
    let world =
        sys::openat(root, "world", READ | OFlags::DIRECTORY, Mode::empty()).map_err(|_| error)?;
    let data =
        sys::statat(world, "level.dat", sys::AtFlags::SYMLINK_NOFOLLOW).map_err(|_| error)?;
    if sys::FileType::from_raw_mode(data.st_mode) != sys::FileType::RegularFile || data.st_size <= 0
    {
        return Err(error.into());
    }
    Ok(())
}

fn copy_clone(
    source: &File,
    root: &Path,
    software: MinecraftSoftware,
    minecraft: &str,
    include_world: bool,
    deadline: Instant,
) -> Result<usize, String> {
    let eula = existing_eula(source)?;
    if include_world {
        require_default_world(source, software)?;
    }
    let failed = "Could not stage the isolated clone.";
    let seed = root.join("seed");
    let mods = root.join("mods");
    fs::create_dir(&seed).map_err(|_| failed)?;
    fs::create_dir(&mods).map_err(|_| failed)?;
    let mut inputs = LocalInputs {
        staged: root,
        managed: HashSet::new(),
        preserved: &HashSet::new(),
        deadline,
        entries: 40_000,
        bytes: fs2::available_space(root)
            .unwrap_or(0)
            .saturating_sub(2 << 30)
            .min(12 << 30),
        copied: 0,
    };
    // Mods are a separate read-only bind mount and do not consume the seed tmpfs.
    if matches!(
        software,
        MinecraftSoftware::Fabric
            | MinecraftSoftware::Quilt
            | MinecraftSoftware::Forge
            | MinecraftSoftware::NeoForge
    ) {
        match sys::statat(source, "mods", sys::AtFlags::SYMLINK_NOFOLLOW) {
            Ok(meta) if sys::FileType::from_raw_mode(meta.st_mode) == sys::FileType::Directory => {
                inputs.visit(source, "mods", "mods")?
            }
            Err(rustix::io::Errno::NOENT) => {}
            _ => return Err("Unsafe mods directory.".into()),
        }
    }

    inputs.staged = &seed;
    // Keep at least 512 MiB of the 1.5 GiB test filesystem for generated files.
    inputs.bytes = inputs.bytes.min(1 << 30);
    inputs.visit(source, "server.jar", "server.jar")?;
    let vanilla = format!("minecraft_server.{minecraft}.jar");
    if vanilla.contains(['/', '\\']) {
        return Err(failed.into());
    }
    let mut names = vec![
        "libraries",
        "versions",
        "cache",
        "config",
        "defaultconfigs",
        ".fabric",
        ".quilt",
        "kubejs",
        "scripts",
        "minecraft_server.jar",
        &vanilla,
    ];
    if plugin_server(software) {
        names.extend([
            "plugins",
            "bukkit.yml",
            "spigot.yml",
            "paper.yml",
            "purpur.yml",
            "leaves.yml",
            "pufferfish.yml",
        ]);
    }
    for name in names {
        match sys::statat(source, name, sys::AtFlags::SYMLINK_NOFOLLOW) {
            Ok(_) => inputs.visit(source, name, name)?,
            Err(rustix::io::Errno::NOENT) => {}
            Err(_) => return Err(failed.into()),
        }
    }
    if include_world {
        inputs.visit(source, "world", "world")?;
        if !seed.join("world/level.dat").is_file() {
            return Err("The selected world changed while preparing the trial.".into());
        }
    }
    let level = if include_world { "world" } else { "trial" };
    let settings = TRIAL_PROPERTIES.replace("level-name=trial", &format!("level-name={level}"));
    write_new_file(&seed.join("server.properties"), settings.as_bytes(), 0o600)?;
    write_new_file(&seed.join("eula.txt"), &eula, 0o600)?;
    Ok(inputs.copied)
}

impl NativeManager {
    pub(crate) fn clone_server_trial(
        &self,
        instance_id: &str,
        include_world: bool,
        progress: &JobProgress<'_>,
    ) -> Result<Value, String> {
        let id = native_id(instance_id);
        let _guard = self.begin_instance_operation(id, "an isolated server clone")?;
        let manifest = self.load_manifest(id)?;
        if !manifest.is_minecraft()
            || matches!(
                manifest.software,
                MinecraftSoftware::Custom | MinecraftSoftware::Pumpkin | MinecraftSoftware::Calcite
            )
        {
            return Err("Choose a managed Java runtime for this trial.".into());
        }
        self.check_import_target(&manifest)?;
        let source = File::from(
            sys::open(
                self.instance_path(id)?,
                READ | OFlags::DIRECTORY,
                Mode::empty(),
            )
            .map_err(|_| "Could not access the installed server safely.")?,
        );
        let root = self
            .instance_root
            .join(format!(".helix-modpack-update-clone-{}", Uuid::new_v4()));
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&root)
            .map_err(|_| "Could not reserve a private clone workspace.")?;
        let _workspace = UpdateWorkspace {
            root: &self.instance_root,
            path: &root,
        };
        let deadline = Instant::now() + Duration::from_secs(30 * 60);
        progress("Copying installed runtime files to private storage", 15);
        let count = copy_clone(
            &source,
            &root,
            manifest.software,
            &manifest.minecraft_version,
            include_world,
            deadline,
        )?;
        self.check_import_target(&manifest)?;
        progress("Preparing the isolated offline container", 65);
        self.run_installed_clone(&manifest, &root, deadline, progress)?;
        progress("Removing the temporary clone", 97);
        remove_modpack_update_workspace(&self.instance_root, &root)?;
        Ok(
            json!({"instance_id": instance_id, "included_world": include_world, "copied_files": count, "removed": true}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_clone_never_mounts_source_and_cleans_private_storage() {
        let mut fixture = crate::native::restore_tests::Fixture::new();
        let manager = &mut fixture.manager;
        let id = &fixture.id;
        let data = manager.instance_path(id).unwrap();
        let mut manifest = manager.load_manifest(id).unwrap();
        manifest.runtime_image = format!("eclipse-temurin@sha256:{}", "a".repeat(64));
        if manifest.run_uid == 0 {
            manifest.run_uid = 20000;
        }
        write_manifest(&manager.manifest_path(id).unwrap(), &manifest).unwrap();
        let docker = manager.state_root.join("test-docker");
        fs::write(
            &docker,
            r#"#!/bin/sh
set -eu
case "$1" in
    container) exit 0 ;;
    create) echo "$@" > "$0.args"; printf '%064d\n' 1 ;;
    start) exit 1 ;;
    rm) test "$4" = "$(printf '%064d' 1)" && touch "$0.removed" ;;
    *) exit 2 ;;
esac
"#,
        )
        .unwrap();
        fs::set_permissions(&docker, fs::Permissions::from_mode(0o700)).unwrap();
        manager.docker_binary = docker.clone();
        let attempt = || {
            manager
                .clone_server_trial(id, false, &|_, _| {})
                .unwrap_err()
        };
        assert!(attempt().contains("pending"));
        fs::remove_file(manager.pending_path(id).unwrap().join("draft")).unwrap();
        assert!(attempt().contains("EULA"));
        assert!(!docker.with_extension("args").exists());
        fs::write(data.join("eula.txt"), b"eula=true\n").unwrap();
        fs::write(data.join("server.jar"), b"runtime").unwrap();
        let _error = attempt();
        let args = fs::read_to_string(docker.with_extension("args")).unwrap();
        assert!(args.contains("--network=none") && !args.contains("--publish"));
        assert!(!args.contains(data.to_str().unwrap()));
        assert!(docker.with_extension("removed").exists());
        assert_eq!(fs::read(data.join("world")).unwrap(), b"current");
        assert_eq!(fs::read(data.join("server.jar")).unwrap(), b"runtime");
        assert!(!fs::read_dir(&manager.instance_root).unwrap().any(|e| {
            e.unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with(".helix-modpack-update-clone-")
        }));
    }

    #[test]
    fn clone_is_a_private_copy_with_credentials_removed_and_explicit_world_opt_in() {
        let live = tempfile::tempdir().unwrap();
        let src = live.path();
        fs::create_dir(src.join("world")).unwrap();
        fs::create_dir(src.join("mods")).unwrap();
        fs::write(src.join("mods/local.jar"), b"jar").unwrap();
        fs::write(src.join("world/level.dat"), b"world").unwrap();
        fs::write(src.join("server.jar"), b"runtime").unwrap();
        fs::write(src.join("eula.txt"), b"eula=true\n").unwrap();
        fs::write(
            src.join("server.properties"),
            b"level-name=world\nrcon.password=private\n",
        )
        .unwrap();
        let root = File::open(src).unwrap();
        for include in [false, true] {
            let scratch = tempfile::tempdir().unwrap();
            let path = scratch.path();
            copy_clone(
                &root,
                path,
                MinecraftSoftware::Fabric,
                "26.4.1",
                include,
                Instant::now() + INSTALL_DEADLINE,
            )
            .unwrap();
            let seed = path.join("seed");
            assert_eq!(seed.join("world/level.dat").exists(), include);
            let properties = fs::read_to_string(seed.join("server.properties")).unwrap();
            assert!(!properties.contains("private"));
            assert!(properties.contains("server-ip=127.0.0.1"));
            assert_eq!(properties.contains("level-name=world"), include);
            if include {
                fs::write(seed.join("world/level.dat"), b"changed").unwrap();
            }
            fs::write(path.join("mods/local.jar"), b"changed").unwrap();
            assert_eq!(fs::read(src.join("mods/local.jar")).unwrap(), b"jar");
            assert_eq!(fs::read(src.join("world/level.dat")).unwrap(), b"world");
        }
        assert!(require_default_world(&root, MinecraftSoftware::Paper).is_err());
        fs::write(src.join("server.properties"), b"level-name=other").unwrap();
        assert!(require_default_world(&root, MinecraftSoftware::Vanilla).is_err());
        fs::write(src.join("server.properties"), b"level-name=world").unwrap();
        fs::create_dir(src.join("world_nether")).unwrap();
        assert!(require_default_world(&root, MinecraftSoftware::Fabric).is_err());
    }
}

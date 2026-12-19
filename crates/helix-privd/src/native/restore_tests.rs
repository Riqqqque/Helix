use super::*;

// /bin/true models Docker returning no matching runtime. These tests never
// contact a daemon or write to any server directory outside the fixture.
pub(super) struct Fixture {
    _temp: tempfile::TempDir,
    pub(super) manager: NativeManager,
    pub(super) id: String,
    data: PathBuf,
    pending: PathBuf,
}

impl Fixture {
    pub(super) fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let manager = NativeManager::new(NativeConfig {
            state_root: temp.path().join("state"),
            instance_root: temp.path().join("instances"),
            backup_root: temp.path().join("backups"),
            docker_binary: PathBuf::from("/bin/true"),
            console_history_max_bytes: default_console_history_max_bytes(),
            console_history_files: default_console_history_files(),
            backup_trash_retention_days: 30,
            custom_artifact_roots: Vec::new(),
        })
        .unwrap();
        let id = Uuid::new_v4().to_string();
        let manifest: InstanceManifest = serde_json::from_value(json!({
            "schema_version": MANIFEST_VERSION, "id": id, "name": "Current",
            "instance_name": "fixture", "container_name": format!("helix-game-{id}"),
            "software": "paper", "minecraft_version": "1.21.8", "build": "1",
            "java_version": 21, "runtime_image": "test", "artifact_url": "https://example.invalid/",
            "artifact_sha256": "a".repeat(64), "memory_mb": 4096, "max_players": 20,
            "game_port": 25565, "rcon_port": 30000, "rcon_password": "",
            "start_on_boot": false, "run_uid": rustix::process::geteuid().as_raw(),
            "created_at_unix_ms": 1,
        }))
        .unwrap();
        write_manifest(&manager.manifest_path(&id).unwrap(), &manifest).unwrap();
        let data = manager.instance_path(&id).unwrap();
        fs::create_dir(&data).unwrap();
        fs::write(data.join("world"), b"current").unwrap();
        let pending = manager.pending_path(&id).unwrap();
        fs::create_dir_all(&pending).unwrap();
        for path in [pending.parent().unwrap(), pending.as_path()] {
            fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
        }
        fs::write(pending.join("draft"), b"unsaved").unwrap();
        Self {
            _temp: temp,
            manager,
            id,
            data,
            pending,
        }
    }

    fn old_backup(&self) -> PathBuf {
        let mut old = self.manager.load_manifest(&self.id).unwrap();
        old.name = "Older".into();
        fs::write(self.data.join("world"), b"older").unwrap();
        let archive = self.manager.archive_data(&old).unwrap();
        fs::write(self.data.join("world"), b"current").unwrap();
        archive
    }

    fn assert_current(&self) {
        assert_eq!(fs::read(self.data.join("world")).unwrap(), b"current");
        assert_eq!(
            self.manager.load_manifest(&self.id).unwrap().name,
            "Current"
        );
        assert_eq!(fs::read(self.pending.join("draft")).unwrap(), b"unsaved");
    }
}

#[test]
fn archive_check_decodes_without_touching_current_files_or_pending_changes() {
    for format in [BackupCompression::Gzip, BackupCompression::Zstd] {
        let fixture = Fixture::new();
        let mut manifest = fixture.manager.load_manifest(&fixture.id).unwrap();
        manifest.backup_compression = format;
        write_manifest(
            &fixture.manager.manifest_path(&fixture.id).unwrap(),
            &manifest,
        )
        .unwrap();
        let archive = fixture.old_backup();
        let id = backup_id_from_path(&archive);
        let check = || fixture.manager.verify_backup(&fixture.id, &id, |_| {});
        let result = check().unwrap();
        assert_eq!(result["backup_id"], id);
        assert!(result["decoded_bytes"].as_u64().unwrap() >= 5);
        fixture.assert_current();
        let checked_at = || {
            fixture.manager.list_backups(&fixture.id).unwrap()["backups"][0]["checked_at_unix_ms"]
                .clone()
        };
        assert_eq!(checked_at(), result["checked_at_unix_ms"]);
        let mut bytes = fs::read(&archive).unwrap();
        bytes.pop();
        fs::write(&archive, bytes).unwrap();
        assert!(checked_at().is_null());
        assert!(check().is_err());
        fixture.assert_current();
    }
}

#[test]
fn missing_and_corrupt_backups_preserve_the_world_and_staged_edits() {
    let fixture = Fixture::new();
    let manager = &fixture.manager;
    assert!(
        manager
            .restore_backup(&fixture.id, "1000000000001")
            .is_err()
    );
    fixture.assert_current();
    let archive = fixture.old_backup();
    fs::write(&archive, b"invalid archive").unwrap();
    assert!(
        manager
            .restore_backup(&fixture.id, &backup_id_from_path(&archive))
            .is_err()
    );
    fixture.assert_current();
    assert_eq!(
        manager.list_backups(&fixture.id).unwrap()["backups"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        fs::read_dir(manager.instance_root.join(".failed"))
            .unwrap()
            .count(),
        0
    );
}

#[test]
fn restore_keeps_the_previous_tree_and_retires_stale_edits() {
    let fixture = Fixture::new();
    let manager = &fixture.manager;
    let archive = fixture.old_backup();
    let result = manager
        .restore_backup(&fixture.id, &backup_id_from_path(&archive))
        .unwrap();
    assert_eq!(result["online"], false);
    assert_eq!(manager.load_manifest(&fixture.id).unwrap().name, "Older");
    assert_eq!(fs::read(fixture.data.join("world")).unwrap(), b"older");
    let previous = Path::new(result["previous_files_recovery"].as_str().unwrap());
    assert_eq!(fs::read(previous.join("world")).unwrap(), b"current");
    assert_ne!(result["safety_backup"], result["backup_id"]);
    assert!(!fixture.pending.exists());
    assert_eq!(
        fs::read_dir(manager.state_root.join("pending"))
            .unwrap()
            .count(),
        0
    );
}

#[test]
fn zstd_restore_keeps_the_current_gzip_policy_for_the_safety_backup() {
    if !zstd_available() {
        return;
    }
    let fixture = Fixture::new();
    let manager = &fixture.manager;
    let mut old = manager.load_manifest(&fixture.id).unwrap();
    old.backup_compression = BackupCompression::Zstd;
    fs::write(fixture.data.join("world"), b"older").unwrap();
    let archive = manager.archive_data(&old).unwrap();
    assert_eq!(archive.extension().unwrap(), "zst");
    fs::write(fixture.data.join("world"), b"current").unwrap();
    let result = manager
        .restore_backup(&fixture.id, &backup_id_from_path(&archive))
        .unwrap();
    assert_eq!(fs::read(fixture.data.join("world")).unwrap(), b"older");
    assert_eq!(
        manager
            .load_manifest(&fixture.id)
            .unwrap()
            .backup_compression,
        BackupCompression::Gzip
    );
    let safety_id = result["safety_backup"].as_str().unwrap();
    let safety =
        find_backup_archive(&manager.backup_path(&fixture.id).unwrap(), safety_id).unwrap();
    assert_eq!(safety.extension().unwrap(), "gz");
}

#[test]
fn failed_start_restores_the_previous_tree_definition_and_staged_edits() {
    let mut fixture = Fixture::new();
    let mut current = fixture.manager.load_manifest(&fixture.id).unwrap();
    // A marker-based server lets the fixture exercise readiness without a
    // network port. Fail only when the older world tries to start.
    current.kind = GameKind::Valheim;
    write_manifest(
        &fixture.manager.manifest_path(&fixture.id).unwrap(),
        &current,
    )
    .unwrap();
    let archive = fixture.old_backup();
    let manager = &mut fixture.manager;
    let docker = manager.state_root.join("test-docker");
    fs::write(
        &docker,
        format!(
            r#"#!/bin/sh
set -eu
root=${{0%/*}}
instance="$root/../instances/{id}"
case "$1" in
    container) echo 'helix-game-{id}|true|{id}' ;;
    inspect) if test -f "$root/running"; then cat "$root/running"; else echo true; fi ;;
    stop) echo false > "$root/running" ;;
    start)
        if test "$(cat "$instance/world")" = older; then
            echo failed > "$root/failed-start"
            exit 1
        fi
        echo true > "$root/running"
        echo ready > "$instance/{READY_MARKER}" ;;
    *) exit 2 ;;
esac
"#,
            id = fixture.id
        ),
    )
    .unwrap();
    fs::set_permissions(&docker, fs::Permissions::from_mode(0o700)).unwrap();
    manager.docker_binary = docker;
    let error = manager
        .restore_backup(&fixture.id, &backup_id_from_path(&archive))
        .unwrap_err();
    assert!(error.contains("original server was retained"), "{error}");
    assert!(manager.state_root.join("failed-start").exists());
    assert!(manager.runtime_running_checked(&current).unwrap());
    fixture.assert_current();
}

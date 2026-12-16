use super::restore_tests::Fixture;
use super::*;

const OLD: &str = "1787799939239";
const NEW: &str = "1787799939240";

fn active(fixture: &Fixture) -> PathBuf {
    let root = fixture.manager.backup_path(&fixture.id).unwrap();
    fs::create_dir_all(&root).unwrap();
    root
}

#[test]
fn mixed_formats_share_keep_rules_and_keep_their_original_names_on_undo() {
    let f = Fixture::new();
    let root = active(&f);
    let archive = root.join(format!("{OLD}.tar.zst"));
    let definition = root.join(format!("{OLD}.json"));
    let manifest = f.manager.load_manifest(&f.id).unwrap();
    write_manifest(&definition, &manifest).unwrap();
    fs::write(&archive, b"older").unwrap();
    fs::write(root.join(format!("{NEW}.tar.gz")), b"newer").unwrap();
    fs::write(root.join("1787799939241.tar.zst.partial"), b"partial").unwrap();

    let catalog = f
        .manager
        .set_backup_policy(&f.id, 1, 0, None, None)
        .unwrap();
    assert_eq!(catalog["retention_trashed"], json!([OLD]));
    assert_eq!(catalog["backups"].as_array().unwrap().len(), 1);
    assert_eq!(catalog["backups"][0]["id"], NEW);
    assert_eq!(catalog["backups"][0]["compression"], "gzip");
    assert_eq!(catalog["trash"][0]["compression"], "zstd");
    assert_eq!(catalog["trash"][0]["size_bytes"], 5);
    assert!(!archive.exists() && !definition.exists());

    // A replacement in the other format still owns the original ID.
    let trash_id = catalog["trash"][0]["trash_id"].as_str().unwrap();
    let collision = root.join(format!("{OLD}.tar.gz"));
    fs::write(&collision, b"other").unwrap();
    assert!(f.manager.restore_trashed_backup(&f.id, trash_id).is_err());
    assert_eq!(fs::read(&collision).unwrap(), b"other");
    assert!(!archive.exists() && !definition.exists());
    fs::remove_file(collision).unwrap();
    f.manager.restore_trashed_backup(&f.id, trash_id).unwrap();
    assert_eq!(fs::read(archive).unwrap(), b"older");
    assert_eq!(read_manifest(&definition).unwrap().id, f.id);
    let after = f.manager.list_backups(&f.id).unwrap();
    assert_eq!(after["backups"][1]["compression"], "zstd");
    assert_eq!(after["backups"][1]["definition_present"], true);
    assert_eq!(after["trash"], json!([]));
}

#[test]
fn purge_counts_zstd_bytes_and_can_finish_an_interrupted_purge() {
    let f = Fixture::new();
    let root = active(&f);
    for id in [OLD, NEW] {
        fs::write(root.join(format!("{id}.tar.zst")), b"sample").unwrap();
        let result = f.manager.trash_backup(&f.id, id).unwrap();
        if id == OLD {
            let trash = f.manager.backup_trash_path(&f.id).unwrap();
            let entry = trash.join(result["trash_id"].as_str().unwrap());
            fs::remove_file(entry.join(format!("{id}.tar.zst"))).unwrap();
        }
    }
    let purge = f.manager.purge_backup_trash_older_than(&f.id, 0).unwrap();
    assert_eq!(purge["purged_bytes"], 6);
    assert_eq!(purge["purged"].as_array().unwrap().len(), 2);
    assert_eq!(purge["errors"], json!([]));
    assert_eq!(f.manager.list_backups(&f.id).unwrap()["trash"], json!([]));
}

#[test]
fn conflicting_formats_and_symlinks_never_select_an_archive_for_deletion() {
    let f = Fixture::new();
    let root = active(&f);
    let gzip = root.join(format!("{OLD}.tar.gz"));
    let zstd = root.join(format!("{OLD}.tar.zst"));
    fs::write(&gzip, b"gzip").unwrap();
    fs::write(&zstd, b"zstd").unwrap();
    assert!(f.manager.list_backups(&f.id).is_err());
    assert!(f.manager.trash_backup(&f.id, OLD).is_err());
    assert_eq!(fs::read(&gzip).unwrap(), b"gzip");
    assert_eq!(fs::read(&zstd).unwrap(), b"zstd");

    fs::remove_file(gzip).unwrap();
    let result = f.manager.trash_backup(&f.id, OLD).unwrap();
    let trash_id = result["trash_id"].as_str().unwrap();
    let entry = f.manager.backup_trash_path(&f.id).unwrap().join(trash_id);
    let foreign = root.join("other");
    fs::write(&foreign, b"other").unwrap();
    std::os::unix::fs::symlink(&foreign, entry.join(format!("{OLD}.tar.gz"))).unwrap();
    assert!(f.manager.purge_backup_trash(&f.id, trash_id).is_err());
    assert!(f.manager.restore_trashed_backup(&f.id, trash_id).is_err());
    assert_eq!(fs::read(foreign).unwrap(), b"other");
    assert!(entry.join("trash.json").is_file());
    assert_eq!(
        fs::read(entry.join(format!("{OLD}.tar.zst"))).unwrap(),
        b"zstd"
    );
}

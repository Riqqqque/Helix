//! Independent archives. A private definition is durable before the archive becomes visible.
use super::*;
use rustix::fs::{CWD, RenameFlags, renameat_with};

const ZSTD: &str = "/usr/bin/zstd";

pub(super) fn zstd_available() -> bool {
    fs::metadata(ZSTD).is_ok_and(|m| m.is_file() && m.mode() & 0o111 != 0)
}

pub(super) fn gzip_default(format: &BackupCompression) -> bool {
    *format == BackupCompression::Gzip
}

pub(super) fn backup_compression(path: &Path) -> BackupCompression {
    if path.extension().is_some_and(|x| x == "zst") {
        BackupCompression::Zstd
    } else {
        BackupCompression::Gzip
    }
}

pub(super) fn backup_archive_path(root: &Path, id: &str, format: BackupCompression) -> PathBuf {
    let suffix = match format {
        BackupCompression::Gzip => "gz",
        BackupCompression::Zstd => "zst",
    };
    root.join(format!("{id}.tar.{suffix}"))
}

pub(super) fn optional_backup_archive(root: &Path, id: &str) -> Result<Option<PathBuf>, String> {
    if !valid_backup_id(id) {
        return Err("invalid backup ID".to_owned());
    }
    let mut archive = None;
    for format in [BackupCompression::Gzip, BackupCompression::Zstd] {
        let path = backup_archive_path(root, id, format);
        match fs::symlink_metadata(&path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err("could not inspect the selected backup archive".to_owned()),
            Ok(meta) if !meta.is_file() => {
                return Err("the selected backup archive is invalid".to_owned());
            }
            Ok(_) if archive.is_some() => {
                return Err("multiple archives have the same backup ID".to_owned());
            }
            Ok(_) => archive = Some(path),
        }
    }
    Ok(archive)
}

pub(super) fn find_backup_archive(root: &Path, id: &str) -> Result<PathBuf, String> {
    optional_backup_archive(root, id)?
        .ok_or_else(|| "the selected backup archive is unavailable".to_owned())
}

pub(super) fn backup_extract_argument(path: &Path) -> String {
    match backup_compression(path) {
        BackupCompression::Zstd => format!("--use-compress-program={ZSTD}"),
        BackupCompression::Gzip if Path::new(PIGZ).is_file() => {
            format!("--use-compress-program={PIGZ} -p 2")
        }
        BackupCompression::Gzip => "--gzip".to_owned(),
    }
}

pub(super) struct Capture {
    partial: PathBuf,
    root: PathBuf,
    started: u64,
    compression: BackupCompression,
}

impl Drop for Capture {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.partial);
    }
}

impl Capture {
    pub(super) fn verify_and_publish(self, manifest: &InstanceManifest) -> Result<PathBuf, String> {
        let checker = match self.compression {
            BackupCompression::Zstd => ZSTD,
            BackupCompression::Gzip if Path::new(PIGZ).is_file() => PIGZ,
            BackupCompression::Gzip => "/usr/bin/gzip",
        };
        run_program(
            Path::new(checker),
            &[
                "--test".to_owned(),
                self.partial.to_string_lossy().into_owned(),
            ],
            30 * 60,
        )
        .map_err(|error| format!("the completed backup failed its integrity check: {error}"))?;
        let file = File::open(&self.partial).map_err(|_| "could not open the completed backup")?;
        file.set_permissions(fs::Permissions::from_mode(0o600))
            .and_then(|()| file.sync_all())
            .map_err(|_| "could not persist the completed backup")?;
        let body = serde_json::to_vec_pretty(manifest)
            .map_err(|_| "could not encode the backup definition")?;
        // The server lock excludes other captures. Trash undo can race independently.
        // Reserve the ID without ever replacing an older archive or its definition.
        for timestamp in self.started..self.started.saturating_add(128) {
            let id = timestamp.to_string();
            if optional_backup_archive(&self.root, &id)?.is_some() {
                continue;
            }
            let definition = self.root.join(format!("{id}.json"));
            let mut output = match OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&definition)
            {
                Ok(file) => file,
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(_) => return Err("could not create the backup definition".to_owned()),
            };
            let destination = backup_archive_path(&self.root, &id, self.compression);
            let publish = (|| {
                output
                    .write_all(&body)
                    .and_then(|()| output.sync_all())
                    .map_err(|_| "could not persist the backup definition")?;
                sync_directory(&self.root)?;
                if optional_backup_archive(&self.root, &id)?.is_some() {
                    return Err("backup ID already in use".to_owned());
                }
                renameat_with(
                    CWD,
                    &self.partial,
                    CWD,
                    &destination,
                    RenameFlags::NOREPLACE,
                )
                .map_err(|_| "could not commit the completed backup".to_owned())
            })();
            if let Err(error) = publish {
                let _ = fs::remove_file(&definition);
                return Err(error);
            }
            sync_directory(&self.root)?;
            return Ok(destination);
        }
        Err("could not reserve a unique backup ID".to_owned())
    }
}

// Resume on every capture exit, including failure and panic. Verification only
// reads the closed archive and never requires the world to stay frozen.
struct PausedWorld<'a>(Option<&'a InstanceManifest>);

impl Drop for PausedWorld<'_> {
    fn drop(&mut self) {
        if let Some(manifest) = self.0 {
            let _ = resume_world_saves(manifest);
        }
    }
}

impl NativeManager {
    pub(super) fn archive_data(&self, manifest: &InstanceManifest) -> Result<PathBuf, String> {
        self.capture_archive(manifest, false)?
            .verify_and_publish(manifest)
    }

    pub(super) fn archive_paused_world(
        &self,
        manifest: &InstanceManifest,
    ) -> Result<PathBuf, String> {
        self.archive_paused_world_reporting(manifest, &|_, _| {})
    }

    pub(super) fn archive_paused_world_reporting(
        &self,
        manifest: &InstanceManifest,
        progress: &JobProgress<'_>,
    ) -> Result<PathBuf, String> {
        let mut guard = PausedWorld(Some(manifest));
        let capture = self.capture_archive_reporting(manifest, true, Some((progress, 35)));
        progress("Resuming Minecraft world saves", 65);
        let resumed = resume_world_saves(manifest);
        guard.0 = None;
        let archive = capture.and_then(|c| {
            progress("Checking backup integrity and saving its definition", 80);
            c.verify_and_publish(manifest)
        });
        match (archive, resumed) {
            (Ok(path), Ok(())) => Ok(path),
            (Err(error), Ok(())) => Err(error),
            (Ok(path), Err(error)) => Err(format!(
                "backup {} completed, but Minecraft did not confirm that world saving resumed: {error}",
                backup_id_from_path(&path)
            )),
            (Err(backup), Err(resume)) => Err(format!(
                "backup failed: {backup}; Minecraft also did not confirm that world saving resumed: {resume}"
            )),
        }
    }

    pub(super) fn capture_archive(
        &self,
        manifest: &InstanceManifest,
        live: bool,
    ) -> Result<Capture, String> {
        self.capture_archive_reporting(manifest, live, None)
    }

    pub(super) fn capture_archive_reporting(
        &self,
        manifest: &InstanceManifest,
        live: bool,
        report: Option<(&JobProgress<'_>, u8)>,
    ) -> Result<Capture, String> {
        let root = self.backup_path(&manifest.id)?;
        fs::create_dir_all(&root).map_err(|_| "could not create the backup directory")?;
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700))
            .map_err(|_| "could not protect the backup directory")?;
        let compression = manifest.backup_compression;
        let compressor = match compression {
            BackupCompression::Gzip => parallel_gzip(),
            BackupCompression::Zstd if zstd_available() => {
                Some(format!("{ZSTD} -T2 -3 -q --check"))
            }
            BackupCompression::Zstd => {
                return Err(
                    "Zstandard is unavailable. Install zstd or select gzip in Backups.".to_owned(),
                );
            }
        };
        let capture = Capture {
            partial: root.join(format!(".{}.partial", Uuid::new_v4())),
            root,
            started: now_unix_ms(),
            compression,
        };
        let args = backup_tar_arguments(
            manifest,
            &capture.partial,
            &self.instance_path(&manifest.id)?,
            compressor.as_deref(),
        );
        let write = || {
            run_program_output_bounded(
                Path::new("/usr/bin/tar"),
                &args,
                30 * 60,
                MAX_NATIVE_COMMAND_OUTPUT_BYTES,
                &[],
            )
        };
        let output = if let Some((progress, milestone)) = report {
            let format = match compression {
                BackupCompression::Zstd => "Zstandard",
                BackupCompression::Gzip => "gzip",
            };
            let stage = format!("Writing the {format} backup");
            progress(&stage, milestone);
            watch_output(
                &capture.partial,
                |bytes| {
                    progress(
                        &format!("{stage} · {} KiB written", bytes / 1024),
                        milestone,
                    );
                },
                write,
            )
        } else {
            write()
        }?;
        match output.status.code() {
            Some(0) => Ok(capture),
            // A running server can change plugin data while tar is reading it.
            Some(1) if live => Ok(capture),
            Some(124) => Err("the backup timed out".to_owned()),
            _ => {
                let detail = one_line_tail(&String::from_utf8_lossy(&output.stderr), 700);
                Err(if detail.is_empty() {
                    "the backup archive could not be written".to_owned()
                } else {
                    detail
                })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::restore_tests::Fixture;
    use super::*;

    #[test]
    fn failed_check_drops_partial_and_never_publishes() {
        let f = Fixture::new();
        let manifest = f.manager.load_manifest(&f.id).unwrap();
        let capture = f.manager.capture_archive(&manifest, false).unwrap();
        let root = capture.root.clone();
        assert!(
            f.manager.list_backups(&f.id).unwrap()["backups"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        fs::write(&capture.partial, b"broken").unwrap();
        assert!(capture.verify_and_publish(&manifest).is_err());
        assert_eq!(fs::read_dir(root).unwrap().count(), 0);
    }

    #[test]
    fn publication_never_overwrites_an_older_archive_or_definition() {
        let f = Fixture::new();
        let manifest = f.manager.load_manifest(&f.id).unwrap();
        let capture = f.manager.capture_archive(&manifest, false).unwrap();
        let root = capture.root.clone();
        let timestamp = capture.started;
        let foreign = root.join(format!("{timestamp}.tar.zst"));
        let previous = root.join(format!("{}.json", timestamp + 1));
        fs::write(&foreign, b"foreign").unwrap();
        fs::write(&previous, b"previous").unwrap();
        let archive = capture.verify_and_publish(&manifest).unwrap();
        assert_eq!(backup_id_from_path(&archive), (timestamp + 2).to_string());
        assert_eq!(fs::read(foreign).unwrap(), b"foreign");
        assert_eq!(fs::read(previous).unwrap(), b"previous");
        assert_eq!(fs::metadata(archive).unwrap().mode() & 0o777, 0o600);
        assert_eq!(
            read_manifest(&root.join(format!("{}.json", timestamp + 2)))
                .unwrap()
                .id,
            f.id
        );
    }

    #[test]
    fn switching_compression_does_not_reapply_cleanup() {
        let f = Fixture::new();
        let m = &f.manager;
        m.set_backup_policy(&f.id, 1, 0, None, None).unwrap();
        let manifest = m.load_manifest(&f.id).unwrap();
        m.archive_data(&manifest).unwrap();
        m.archive_data(&manifest).unwrap();
        let choice = if zstd_available() {
            BackupCompression::Zstd
        } else {
            BackupCompression::Gzip
        };
        let result = m
            .set_backup_policy(&f.id, 1, 0, None, Some(choice))
            .unwrap();
        assert_eq!(result["policy"]["compression"], json!(choice));
        assert_eq!(result["backups"].as_array().unwrap().len(), 2);
        assert_eq!(result["trash"], json!([]));
        let saved = m.load_manifest(&f.id).unwrap();
        let path = m.archive_data(&saved).unwrap();
        assert_eq!(backup_compression(&path), choice);
    }
}

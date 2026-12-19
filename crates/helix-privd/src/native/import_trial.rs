//! Import and modpack update rehearsals. Never mount a staged or live instance in a trial:
//! even a staged tree can contain hard links into the previous installation.
use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use std::os::unix::fs::DirBuilderExt as _;

type TrialResult = Result<(), (String, Option<String>)>;

pub(super) const TRIAL_PROPERTIES: &str = "server-port=25565\nserver-ip=127.0.0.1\nenable-status=true\n\
    enable-rcon=false\nenable-query=false\nonline-mode=false\nmax-players=1\n\
    view-distance=3\nsimulation-distance=3\nspawn-protection=0\nlevel-name=trial\n";

// Send the same handshake as minecraft_status, then ping to let the server
// close the connection. No published ports, host sockets or additional image.
const STATUS: &str = r#"exec 3<>/dev/tcp/127.0.0.1/25565 || exit 1
printf '\x13\x00\xff\xff\xff\xff\x0f\x09127.0.0.1\x63\xdd\x01\x01\x00\x09\x01\x00\x00\x00\x00\x00\x00\x00\x00' >&3
timeout 2 head -c 2097160 <&3 | base64 -w0"#;

fn status_ok(encoded: &str) -> bool {
    let Ok(bytes) = STANDARD.decode(encoded.trim()) else {
        return false;
    };
    let mut packet = bytes.as_slice();
    let Ok(length) = read_varint(&mut packet) else {
        return false;
    };
    if !(1..=2_097_152).contains(&length) || packet.len() < length as usize {
        return false;
    }
    let mut body = &packet[..length as usize];
    read_varint(&mut body) == Ok(0)
        && read_varint(&mut body) == Ok(body.len() as i32)
        && serde_json::from_slice::<Value>(body).is_ok_and(|value| {
            value.pointer("/version/name").is_some_and(Value::is_string)
                && value.pointer("/players/online").is_some_and(Value::is_u64)
        })
}

struct CopyBudget {
    entries: usize,
    bytes: u64,
    deadline: Instant,
}

impl CopyBudget {
    fn copy(&mut self, source: &Path, destination: &Path, depth: u8) -> Result<(), String> {
        if depth > 32 || self.entries == 0 || Instant::now() >= self.deadline {
            return Err("The import trial exceeded its file or time limit.".into());
        }
        self.entries -= 1;
        let failed = |_| "Could not prepare a private copy for the import trial.";
        let info = fs::symlink_metadata(source).map_err(failed)?;
        if info.is_dir() {
            fs::create_dir(destination).map_err(failed)?;
            for entry in fs::read_dir(source).map_err(failed)? {
                let entry = entry.map_err(failed)?;
                self.copy(
                    &entry.path(),
                    &destination.join(entry.file_name()),
                    depth + 1,
                )?;
            }
        } else if info.is_file() {
            self.bytes = self
                .bytes
                .checked_sub(info.len())
                .ok_or("Not enough scratch space for this import trial.")?;
            let mut input = File::open(source).map_err(failed)?.take(info.len() + 1);
            let mut output = File::options()
                .create_new(true)
                .write(true)
                .mode(0o600)
                .open(destination)
                .map_err(failed)?;
            if std::io::copy(&mut input, &mut output).map_err(failed)? != info.len() {
                return Err("An import trial input changed while being copied.".into());
            }
        } else {
            return Err("The import trial cannot use links or special files.".into());
        }
        Ok(())
    }

    fn select(&mut self, source: &Path, target: &Path, names: &[&str]) -> Result<(), String> {
        for name in names {
            let path = source.join(name);
            match fs::symlink_metadata(&path) {
                Ok(_) => self.copy(&path, &target.join(name), 0)?,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(_) => return Err("Cannot inspect import trial inputs.".into()),
            }
        }
        Ok(())
    }
}

fn trial_args(m: &InstanceManifest, root: &Path, bootstrap: bool) -> Result<Vec<String>, String> {
    let image = &m.runtime_image;
    if !image
        .strip_prefix("eclipse-temurin@sha256:")
        .is_some_and(|hash| valid_hex(hash, 64))
        || m.run_uid == 0
        || !m.is_minecraft()
        || (bootstrap && m.software != MinecraftSoftware::Fabric)
        || matches!(
            m.software,
            MinecraftSoftware::Custom | MinecraftSoftware::Pumpkin | MinecraftSoftware::Calcite
        )
    {
        return Err(
            "The import trial requires a pinned Helix Java loader and an isolated user.".into(),
        );
    }
    let root = root
        .to_str()
        .filter(|s| s.starts_with('/') && !s.contains([',', '"', '\n', '\r']))
        .ok_or("Invalid trial storage path.")?;
    let uid = m.run_uid;
    let heap = m.memory_mb.min(if bootstrap { 1536 } else { 12_288 });
    let memory = format!("{}m", heap + if bootstrap { 768 } else { 1536 });
    let cpu = if m.cpu_millis == 0 {
        4000
    } else {
        m.cpu_millis.min(4000)
    };
    let mut args = vec![
        "create".to_owned(),
        "--restart=no".into(),
        "--read-only".into(),
        "--cap-drop=ALL".into(),
        "--security-opt=no-new-privileges:true".into(),
        "--pids-limit=1024".into(),
        "--ulimit=nofile=65536:65536".into(),
        "--log-opt=max-size=5m".into(),
        "--log-opt=max-file=2".into(),
        "--label=io.helix.import-trial=true".into(),
        format!("--cpus={}", format_docker_cpus(cpu)),
        format!("--memory={memory}"),
        format!("--memory-swap={memory}"),
        format!("--user={uid}:{uid}"),
        "--env=HOME=/data".into(),
        "--tmpfs=/tmp:rw,exec,nosuid,nodev,size=256m,mode=1777".into(),
        "--workdir=/data".into(),
        "--entrypoint=/bin/bash".into(),
    ];
    let command = if bootstrap {
        args.extend([
            "--network=bridge".into(),
            format!("--mount=type=bind,src={root}/bootstrap,dst=/data"),
        ]);
        "exec timeout -s KILL 600 java \"$@\" 2>&1"
    } else {
        args.extend([
            "--network=none".into(),
            format!("--tmpfs=/data:rw,exec,nodev,nosuid,size=1536m,uid={uid},gid={uid},mode=0700"),
            format!("--mount=type=bind,src={root}/seed,dst=/seed,readonly"),
            format!("--mount=type=bind,src={root}/mods,dst=/data/mods,readonly"),
        ]);
        "test -d /data/mods && cp -R /seed/. /data/ && exec timeout -s KILL 1200 java \"$@\" 2>&1"
    };
    args.extend([
        image.clone(),
        "-c".into(),
        command.into(),
        "trial".into(),
        format!("-Xmx{heap}M"),
    ]);
    if bootstrap {
        args.extend(["-jar".into(), "server.jar".into(), "--initSettings".into()]);
    } else {
        args.extend(minecraft_jvm_flags(heap));
        if let Some(path) = &m.unix_args {
            if !path.starts_with("libraries/")
                || !path.ends_with("/unix_args.txt")
                || path.contains("..")
            {
                return Err("Unsupported Java loader launch arguments.".into());
            }
            args.extend([format!("@{path}"), "nogui".into()]);
        } else {
            args.extend(["-jar".into(), "server.jar".into(), "--nogui".into()]);
        }
    }
    Ok(args)
}

fn no_retry(reason: String) -> (String, Option<String>) {
    (reason, None)
}

fn trial_diagnostic(logs: &str) -> &'static str {
    let lower = logs.to_ascii_lowercase();
    for (needle, hint) in [
        ("outofmemoryerror", "The Java heap was exhausted."),
        (
            "no space left on device",
            "The disposable trial storage limit was reached.",
        ),
        (
            "invalid dist dedicated_server",
            "A mod used a client class on a dedicated server.",
        ),
        (
            "incompatible mod",
            "Check mod versions and required dependencies.",
        ),
        (
            "missing mandatory dependencies",
            "Check for missing required mods.",
        ),
        (
            "unknownhostexception",
            "A required download was unavailable in offline mode.",
        ),
        (
            "read-only file system",
            "A mod tried to write to a read-only trial directory.",
        ),
        (
            "unsupportedclassversionerror",
            "Check the Java version required by these mods.",
        ),
    ] {
        if lower.contains(needle) {
            return hint;
        }
    }
    "Check the loader, dependencies and configuration."
}

impl NativeManager {
    fn run_trial(
        &self,
        args: &[String],
        bootstrap: bool,
        deadline: Instant,
        progress: &JobProgress<'_>,
    ) -> TrialResult {
        if Instant::now() >= deadline {
            return Err(no_retry("The isolated import trial timed out.".into()));
        }
        let created = self.docker_owned(args, 90).map_err(no_retry)?;
        let id = created.trim();
        if !valid_hex(id, 64) {
            return Err(no_retry(
                "Docker returned an invalid import trial ID.".into(),
            ));
        }
        let result = (|| {
            self.docker(["start", id], 60).map_err(no_retry)?;
            let start = Instant::now();
            let mut ready = false;
            loop {
                let state = self.container_startup_state(id).map_err(no_retry)?;
                if state.restarting || state.restart_count != 0 || state.oom_killed {
                    return Err(no_retry(if state.oom_killed {
                        "The isolated trial exhausted its memory limit.".into()
                    } else {
                        "The isolated trial restarted unexpectedly.".into()
                    }));
                }
                if !state.running {
                    if bootstrap && state.exit_code == 0 {
                        return Ok(());
                    }
                    let logs = self
                        .docker(["logs", "--tail", "500", id], 20)
                        .unwrap_or_default();
                    let detail = if bootstrap {
                        "Could not prepare the clean launcher. Check access to Minecraft and the loader repository."
                    } else {
                        "The isolated server exited before confirming readiness."
                    };
                    // A mod can print private settings. Keep raw evidence internal
                    // for crash attribution instead of persisting it in a job.
                    let summary = trial_diagnostic(&logs);
                    let evidence = (!bootstrap && logs.len() <= 512 * 1024 && !logs.is_empty())
                        .then_some(logs);
                    return Err((
                        format!("{detail} Exit {}. {summary}", state.exit_code),
                        evidence,
                    ));
                }
                let elapsed = start.elapsed().as_secs();
                if Instant::now() >= deadline {
                    return Err(no_retry("The isolated import trial timed out.".into()));
                }
                let stage = if bootstrap {
                    "Preparing clean loader dependencies"
                } else if ready {
                    "Confirming the isolated server stays online"
                } else {
                    "Testing startup in the isolated offline world"
                };
                progress(
                    &format!("{stage} · {elapsed}s"),
                    if bootstrap { 73 } else { 74 },
                );
                if !bootstrap {
                    let responds = self
                        .docker(["exec", id, "/bin/bash", "-c", STATUS], 6)
                        .is_ok_and(|output| status_ok(&output));
                    if responds && ready {
                        let state = self.container_startup_state(id).map_err(no_retry)?;
                        if state.running
                            && !state.restarting
                            && !state.oom_killed
                            && state.restart_count == 0
                        {
                            return Ok(());
                        }
                    }
                    ready = responds;
                }
                thread::sleep(Duration::from_secs(3));
            }
        })();
        self.docker(["rm", "--force", "--volumes", id], 45)
            .map_err(|e| {
                no_retry(format!(
                    "Could not remove the temporary import container {id}. {e}"
                ))
            })?;
        result
    }

    pub(super) fn run_installed_clone(
        &self,
        manifest: &InstanceManifest,
        root: &Path,
        deadline: Instant,
        progress: &JobProgress<'_>,
    ) -> Result<(), String> {
        let args = trial_args(manifest, root, false)?;
        for path in [root.join("seed"), root.join("mods")] {
            self.chown_instance(&path, manifest.run_uid)?;
        }
        self.run_trial(&args, false, deadline, progress)
            .map_err(|(message, _private_logs)| message)
    }

    pub(super) fn trial_client_import(
        &self,
        manifest: &InstanceManifest,
        candidate: &Path,
        deadline: Instant,
        progress: &JobProgress<'_>,
    ) -> TrialResult {
        self.trial_with_eula(manifest, candidate, deadline, progress, b"eula=true\n")
    }

    pub(super) fn trial_with_eula(
        &self,
        manifest: &InstanceManifest,
        candidate: &Path,
        deadline: Instant,
        progress: &JobProgress<'_>,
        eula: &[u8],
    ) -> TrialResult {
        progress("Preparing a private copy for the isolated trial", 73);
        let root = self
            .instance_root
            .join(format!(".trial-{}", Uuid::new_v4()));
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&root)
            .map_err(|_| no_retry("Could not reserve private import trial storage.".into()))?;
        let root = &root;
        let result = (|| {
            let args = trial_args(manifest, root, false).map_err(no_retry)?;
            let seed = root.join("seed");
            let mut budget = CopyBudget {
                entries: 40_000,
                bytes: fs2::available_space(root)
                    .unwrap_or(0)
                    .saturating_sub(2 << 30)
                    .min(12 << 30),
                deadline,
            };
            fs::create_dir(&seed).map_err(|_| no_retry("Cannot create trial seed.".into()))?;
            budget
                .copy(&candidate.join("server.jar"), &seed.join("server.jar"), 0)
                .map_err(no_retry)?;
            let needs_launcher = manifest.software == MinecraftSoftware::Fabric;
            let cache = ".fabric";
            let bootstrap = root.join("bootstrap");
            // Never network-enable any candidate files other than the exact
            // publisher launcher. Use installed caches offline when present.
            let cached = fs::symlink_metadata(candidate.join(cache)).is_ok_and(|m| m.is_dir());
            let runtime = if needs_launcher && !cached {
                if !file_sha256(&seed.join("server.jar"))
                    .map_err(no_retry)?
                    .eq_ignore_ascii_case(&manifest.artifact_sha256)
                {
                    return Err(no_retry("The local launcher differs from the pinned loader. Cannot safely download its dependencies.".into()));
                }
                fs::create_dir(&bootstrap)
                    .map_err(|_| no_retry("Cannot create a clean launcher directory.".into()))?;
                budget
                    .copy(&seed.join("server.jar"), &bootstrap.join("server.jar"), 0)
                    .map_err(no_retry)?;
                self.chown_instance(&bootstrap, manifest.run_uid)
                    .map_err(no_retry)?;
                self.run_trial(
                    &trial_args(manifest, root, true).map_err(no_retry)?,
                    true,
                    deadline,
                    progress,
                )?;
                &bootstrap
            } else {
                candidate
            };
            let vanilla = format!("minecraft_server.{}.jar", manifest.minecraft_version);
            if vanilla.contains('/') {
                return Err(no_retry("Invalid loader version.".into()));
            }
            budget
                .select(
                    runtime,
                    &seed,
                    &[
                        "libraries",
                        "versions",
                        ".fabric",
                        ".quilt",
                        &vanilla,
                        "minecraft_server.jar",
                    ],
                )
                .map_err(no_retry)?;
            budget
                .select(
                    candidate,
                    &seed,
                    &["config", "defaultconfigs", "kubejs", "scripts"],
                )
                .map_err(no_retry)?;
            budget
                .select(candidate, root, &["mods"])
                .map_err(no_retry)?;
            let mods = root.join("mods");
            if !mods.exists() {
                fs::create_dir(&mods)
                    .map_err(|_| no_retry("Could not prepare trial mods.".into()))?;
            }
            write_new_file(
                &seed.join("server.properties"),
                TRIAL_PROPERTIES.as_bytes(),
                0o600,
            )
            .map_err(no_retry)?;
            write_new_file(&seed.join("eula.txt"), eula, 0o600).map_err(no_retry)?;
            for path in [&mods, &seed] {
                self.chown_instance(path, manifest.run_uid)
                    .map_err(no_retry)?;
            }
            self.run_trial(&args, false, deadline, progress)
        })();
        fs::remove_dir_all(root)
            .map_err(|_| no_retry("Could not remove the temporary import trial files.".into()))?;
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest() -> InstanceManifest {
        serde_json::from_value(json!({
            "schema_version": 1, "id":"unused", "name":"Official", "instance_name":"production",
            "container_name":"protected", "software":"fabric", "minecraft_version":"1.21.1",
            "build":"loader-0.16.10", "java_version":21,
            "runtime_image": format!("eclipse-temurin@sha256:{}", "a".repeat(64)),
            "artifact_url":"https://example.invalid", "artifact_sha256":"x",
            "memory_mb":4096, "max_players":20, "game_port":25567,"rcon_port":30000,
            "rcon_password":"do-not-copy","custom_jvm_flags":["-Dunsafe=test"],
            "start_on_boot":true, "run_uid":20000, "created_at_unix_ms":1
        }))
        .unwrap()
    }

    #[test]
    fn trial_has_no_network_ports_custom_flags_or_writable_host_mounts() {
        let mut m = manifest();
        let path = Path::new("/scratch");
        let trial = trial_args(&m, path, false).unwrap();
        for expected in [
            "--network=none",
            "--read-only",
            "--restart=no",
            "--cap-drop=ALL",
            "--user=20000:20000",
        ] {
            assert!(trial.iter().any(|a| a == expected));
        }
        let binds: Vec<_> = trial.iter().filter(|a| a.starts_with("--mount")).collect();
        assert_eq!(binds.len(), 2);
        assert!(binds.iter().all(|a| a.ends_with(",readonly")));
        for forbidden in [
            "protected",
            "do-not-copy",
            "--publish",
            "-Dunsafe",
            "--network=bridge",
            "bootstrap",
        ] {
            assert!(!trial.join(" ").contains(forbidden));
        }
        let setup = trial_args(&m, path, true).unwrap();
        assert!(setup.iter().any(|a| a == "--network=bridge"));
        assert_eq!(setup.iter().filter(|a| a.starts_with("--mount")).count(), 1);
        assert!(
            setup
                .iter()
                .any(|a| a == "--mount=type=bind,src=/scratch/bootstrap,dst=/data")
        );
        for software in [MinecraftSoftware::Vanilla, MinecraftSoftware::Paper] {
            m.software = software;
            assert!(
                trial_args(&m, path, false)
                    .unwrap()
                    .iter()
                    .any(|a| a == "--network=none")
            );
            assert!(trial_args(&m, path, true).is_err());
        }
        m.software = MinecraftSoftware::Custom;
        assert!(trial_args(&m, path, false).is_err());
        m.software = MinecraftSoftware::NeoForge;
        m.unix_args = Some("libraries/net/neoforged/unix_args.txt".into());
        assert!(
            trial_args(&m, path, false)
                .unwrap()
                .iter()
                .any(|a| a == "@libraries/net/neoforged/unix_args.txt")
        );
        m.unix_args = Some("libraries/../unix_args.txt".into());
        assert!(trial_args(&m, path, false).is_err());
        m.run_uid = 0;
        assert!(trial_args(&m, path, false).is_err());
    }

    #[test]
    fn trial_never_copies_worlds_credentials_or_links() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("candidate");
        let dst = dir.path().join("private");
        fs::create_dir_all(src.join("mods")).unwrap();
        fs::create_dir(&dst).unwrap();
        fs::write(src.join("server.properties"), "private").unwrap();
        fs::create_dir(src.join("world")).unwrap();
        fs::write(src.join("mods/a.jar"), "original").unwrap();
        let mut budget = CopyBudget {
            entries: 10,
            bytes: 64,
            deadline: Instant::now() + Duration::from_secs(5),
        };
        budget.select(&src, &dst, &["mods"]).unwrap();
        assert!(!dst.join("world").exists() && !dst.join("server.properties").exists());
        fs::write(dst.join("mods/a.jar"), "trial").unwrap();
        assert_eq!(fs::read(src.join("mods/a.jar")).unwrap(), b"original");
        std::os::unix::fs::symlink(src.join("world"), src.join("config")).unwrap();
        assert!(budget.select(&src, &dst, &["config"]).is_err());
        budget.bytes = 0;
        assert!(
            budget
                .copy(&src.join("server.properties"), &dst.join("other"), 0)
                .is_err()
        );
    }

    #[test]
    fn trial_requires_a_complete_minecraft_status_reply() {
        let json = br#"{"version":{"name":"1.21.1"},"players":{"online":0}}"#;
        let mut packet = vec![json.len() as u8 + 2, 0, json.len() as u8];
        packet.extend(json);
        assert!(status_ok(&STANDARD.encode(&packet)));
        packet.pop();
        assert!(!status_ok(&STANDARD.encode(&packet)));
        assert!(!status_ok(&STANDARD.encode(b"Done (10s)! For help")));
    }

    #[test]
    fn trial_removes_its_own_container_even_on_start_failure_and_oom() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let docker = root.join("test-docker");
        fs::write(
            &docker,
            r#"#!/bin/sh
set -eu
root=${0%/*}
case "$1" in
    create) printf '%064d\n' 1 ;;
    start) test ! -e "$root/start-error" ;;
    inspect) cat "$root/state" ;;
    logs) echo 'invalid dist DEDICATED_SERVER, private log detail' ;;
    rm) test "$4" = "$(printf '%064d' 1)" && echo removed >> "$root/cleaned" ;;
    *) exit 2 ;;
esac
"#,
        )
        .unwrap();
        fs::set_permissions(&docker, fs::Permissions::from_mode(0o700)).unwrap();
        let manager = NativeManager::new(
            serde_json::from_value(json!({
                "state_root":root.join("state-root"),"instance_root":root.join("instances"),
                "backup_root":root.join("backups"),"docker_binary":docker
            }))
            .unwrap(),
        )
        .unwrap();
        let run = || {
            manager
                .run_trial(
                    &["create".into()],
                    false,
                    Instant::now() + Duration::from_secs(15),
                    &|_, _| {},
                )
                .unwrap_err()
        };
        fs::write(root.join("state"), "false|false|false|0|0").unwrap();
        let (reason, evidence) = run();
        assert!(reason.contains("client class") && !reason.contains("private log detail"));
        assert!(evidence.unwrap().contains("DEDICATED_SERVER"));
        fs::write(root.join("state"), "false|false|true|137|0").unwrap();
        assert!(run().1.is_none());
        fs::write(root.join("start-error"), "").unwrap();
        assert!(run().1.is_none());
        assert_eq!(
            fs::read_to_string(root.join("cleaned"))
                .unwrap()
                .lines()
                .count(),
            3
        );
    }
}

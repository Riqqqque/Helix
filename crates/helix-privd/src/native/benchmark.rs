//! Temporary servers are explicitly marked in the protected instance manifest.
//! Diagnostics never accept a destination, executable or arbitrary Docker flags.
use super::{
    InstanceManifest, JobProgress, LOOPBACK_NETWORK, MAX_PROPERTIES_BYTES, MinecraftCreateSpec,
    NativeManager, native_id, now_unix_ms, parse_properties, property_bool,
    read_small_regular_file, write_manifest, write_new_file,
};
use helix_privd::ServerNetworkExposure;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    os::unix::fs::DirBuilderExt,
    thread,
    time::{Duration, Instant},
};
use uuid::Uuid;

const MINUTE: u64 = 60_000;
const CONNECT_BUDGET: u64 = 100;
// The bundled client exits with this code once it has tried to join and could not
// keep every player connected. Keep it in step with deploy/benchmark/client.mjs.
const FAILED_LOAD: &str = "20";
const ASSETS: &[(&str, &[u8])] = &[
    (
        "Dockerfile",
        include_bytes!("../../../../deploy/benchmark/Dockerfile"),
    ),
    (
        "package.json",
        include_bytes!("../../../../deploy/benchmark/package.json"),
    ),
    (
        "package-lock.json",
        include_bytes!("../../../../deploy/benchmark/package-lock.json"),
    ),
    (
        "client.mjs",
        include_bytes!("../../../../deploy/benchmark/client.mjs"),
    ),
];

pub(super) fn validate_request(spec: &MinecraftCreateSpec) -> Result<(), String> {
    if let Some(minutes) = spec.benchmark_minutes
        && (!(5..=180).contains(&minutes)
            || spec.network_exposure != ServerNetworkExposure::Loopback
            || spec.online_mode
            || spec.start_on_boot)
    {
        return Err("Benchmarks require 5–180 minutes, loopback networking, offline clients and automatic startup disabled".into());
    }
    Ok(())
}

// A broker interruption during the first launch must not leave an unbounded test server.
pub(super) fn pending_expiry(minutes: Option<u16>) -> Option<u64> {
    minutes.map(|_| now_unix_ms() + 60 * MINUTE)
}

fn temporary(manifest: &InstanceManifest) -> bool {
    manifest.is_minecraft()
        && manifest.loopback_only
        && manifest.benchmark_expires_at_unix_ms.is_some()
}

// Keep this range aligned with the protocol table tested by the bundled client.
fn supported_protocol(version: &str) -> bool {
    [("1.20", 6), ("1.21", 11), ("26.1", 2)]
        .into_iter()
        .any(|(base, max)| {
            version == base
                || version
                    .strip_prefix(base)
                    .and_then(|v| v.strip_prefix('.'))
                    .is_some_and(|patch| {
                        !patch.starts_with('0')
                            && patch.bytes().all(|b| b.is_ascii_digit())
                            && patch.parse::<u8>().is_ok_and(|n| (1..=max).contains(&n))
                    })
        })
}

fn validate_load(m: &InstanceManifest, players: u8, seconds: u16, now: u64) -> Result<(), String> {
    if !temporary(m) || m.start_on_boot {
        return Err("Simulated players require a temporary loopback benchmark server".into());
    }
    if !supported_protocol(&m.minecraft_version) {
        return Err(
            "Simulated clients support Java 1.20–1.20.6, 1.21–1.21.11 and 26.1–26.1.2".into(),
        );
    }
    if !(1..=16).contains(&players)
        || u16::from(players) > m.max_players
        || !(10..=300).contains(&seconds)
    {
        return Err("Choose 1–16 players within the server slot limit and 10–300 seconds".into());
    }
    if m.benchmark_expires_at_unix_ms
        .unwrap_or_default()
        .saturating_sub(now)
        < (u64::from(seconds) + CONNECT_BUDGET + 10) * 1_000
    {
        return Err(
            "Insufficient benchmark time remaining for the connection phase and test".into(),
        );
    }
    Ok(())
}

impl NativeManager {
    pub(super) fn arm_benchmark(
        &self,
        manifest: &InstanceManifest,
        minutes: Option<u16>,
    ) -> Result<Option<u64>, String> {
        let Some(minutes) = minutes else {
            return Ok(None);
        };
        let mut ready = manifest.clone();
        ready.benchmark_expires_at_unix_ms = Some(now_unix_ms() + u64::from(minutes) * MINUTE);
        write_manifest(&self.manifest_path(&ready.id)?, &ready)?;
        Ok(ready.benchmark_expires_at_unix_ms)
    }

    pub(super) fn sweep_expired_benchmarks(&self, manifests: &[InstanceManifest]) {
        for manifest in manifests {
            if temporary(manifest)
                && manifest
                    .benchmark_expires_at_unix_ms
                    .is_some_and(|t| t <= now_unix_ms())
                && let Err(error) = self.expire_benchmark(&manifest.id)
            {
                eprintln!(
                    "helix-privd: could not retire expired benchmark {}: {error}",
                    manifest.id
                );
            }
        }
    }

    fn expire_benchmark(&self, id: &str) -> Result<(), String> {
        let Ok(_lock) = self
            .operations
            .exclusive(id, "benchmark expiry", Duration::ZERO, |_| {})
        else {
            return Ok(());
        };
        let m = self.load_manifest(id)?;
        if !temporary(&m)
            || m.benchmark_expires_at_unix_ms
                .is_none_or(|t| t > now_unix_ms())
        {
            return Ok(());
        }
        // Stop even if the recovery catalog is full. Never purge another server to make room.
        if let Some((managed, owner)) = self.exact_container_identity(&m.container_name)? {
            if managed != "true" || owner != m.id {
                return Err("benchmark container identity changed".into());
            }
            if self.runtime_running_checked(&m)? {
                self.stop_runtime_for_files(&m)?;
            }
        }
        self.trash_locked_server(&m).map(|_| ())
    }

    pub fn check_player_load(&self, id: &str, players: u8, seconds: u16) -> Result<(), String> {
        let manifest = self.load_manifest(native_id(id))?;
        validate_load(&manifest, players, seconds, now_unix_ms())
    }

    fn benchmark_target(&self, m: &InstanceManifest) -> Result<String, String> {
        let path = self.instance_path(&m.id)?.join("server.properties");
        let settings = read_small_regular_file(&path, MAX_PROPERTIES_BYTES, "benchmark settings")?;
        if property_bool(&parse_properties(&settings), "online-mode", true) {
            return Err("This benchmark is not configured for offline test clients".into());
        }
        self.ensure_loopback_network()?;
        let raw = self.docker(["container","inspect","--format",
            r#"{{.Id}}|{{.State.Running}}|{{index .Config.Labels "io.helix.managed"}}|{{index .Config.Labels "io.helix.instance"}}|{{.HostConfig.NetworkMode}}|{{json .HostConfig.PortBindings}}"#,
            &m.container_name], 15)?;
        verified_target(raw.trim(), &m.id, m.game_port)
    }

    fn player_image(&self, progress: &JobProgress<'_>) -> Result<String, String> {
        let mut hash = Sha256::new();
        for (name, body) in ASSETS {
            hash.update(name);
            hash.update(body);
        }
        use std::fmt::Write;
        let mut tag = String::from("helix-benchmark:");
        for byte in hash.finalize() {
            write!(tag, "{byte:02x}").expect("writing to a string");
        }
        let inspect = || self.docker(["image", "inspect", "--format", "{{.Id}}", &tag], 15);
        if let Ok(id) = inspect() {
            return Ok(id.trim().to_owned());
        }
        progress("Preparing the isolated player client for the first run", 6);
        let staging = self
            .state_root
            .join(format!(".benchmark-{}", Uuid::new_v4()));
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&staging)
            .map_err(|_| "could not stage the player client")?;
        let result = (|| {
            for (name, body) in ASSETS {
                write_new_file(&staging.join(name), body, 0o600)?;
            }
            let path = staging.to_str().ok_or("invalid benchmark build path")?;
            self.docker(["build", "--quiet", "--tag", &tag, path], 300)
                .map_err(|_| {
                    "could not build the isolated player client, check Docker and registry access"
                        .to_owned()
                })?;
            inspect().map(|id| id.trim().to_owned())
        })();
        fs::remove_dir_all(staging).map_err(|_| "could not clean up the player client build")?;
        result
    }

    pub fn run_player_load(
        &self,
        id: &str,
        players: u8,
        seconds: u16,
        progress: &JobProgress<'_>,
    ) -> Result<Value, String> {
        // Serialize simulated load so independent tests don't distort one another.
        let _slot = self
            .operations
            .exclusive(
                "__player_load__",
                "player load test",
                Duration::ZERO,
                |_| {},
            )
            .map_err(|_| "another simulated load test is running")?;
        let _guard = self.begin_instance_operation(native_id(id), "player load test")?;
        let m = self.load_manifest(native_id(id))?;
        validate_load(&m, players, seconds, now_unix_ms())?;
        let target = self.benchmark_target(&m)?;
        let image = self.player_image(progress)?;
        if self.benchmark_target(&m)? != target {
            return Err("benchmark server changed during preparation".into());
        }
        validate_load(&m, players, seconds, now_unix_ms())?;
        progress(
            "Sampling server performance before simulated players join",
            12,
        );
        let baseline = self.server_tick_metrics(id).ok();
        let name = format!("helix-player-load-{}", Uuid::new_v4().simple());
        let created = self.docker(
            [
                "create",
                "--name",
                &name,
                "--network",
                &format!("container:{target}"),
                "--user",
                "1000:1000",
                "--cap-drop",
                "ALL",
                "--security-opt",
                "no-new-privileges",
                "--read-only",
                "--tmpfs",
                "/tmp:rw,nosuid,nodev,noexec,size=32m",
                "--memory",
                "1024m",
                "--memory-swap",
                "1024m",
                "--pids-limit",
                "64",
                "--cpus",
                "1",
                "--restart",
                "no",
                "--env",
                &format!("MC_VERSION={}", m.minecraft_version),
                "--env",
                &format!("GAME_PORT={}", m.game_port),
                "--env",
                &format!("PLAYERS={players}"),
                "--env",
                &format!("DURATION_SECONDS={seconds}"),
                &image,
            ],
            30,
        )?;
        let worker = created.trim();
        if !container_id(worker) {
            return Err("could not verify the player client container".into());
        }
        let result = (|| {
            progress(&format!("Connecting {players} simulated players"), 16);
            self.docker(["start", worker], 20)?;
            let started = Instant::now();
            let mut ready: Option<Instant> = None;
            let mut samples = Vec::new();
            let mut next = Duration::ZERO;
            loop {
                let elapsed = started.elapsed().as_secs();
                if elapsed > CONNECT_BUDGET + u64::from(seconds) + 10
                    || now_unix_ms() >= m.benchmark_expires_at_unix_ms.unwrap_or_default()
                {
                    return Err("player load test timed out".into());
                }
                let state = self.docker(
                    [
                        "inspect",
                        "--format",
                        "{{.State.Running}}|{{.State.ExitCode}}",
                        worker,
                    ],
                    10,
                )?;
                if state.trim() != "true|0" {
                    if state.trim() != "false|0" {
                        return Err(failed_client(state.trim()));
                    }
                    let logs = self.docker(["logs", "--tail", "4", worker], 10)?;
                    let load = verified_result(&logs, players, seconds)?;
                    return Ok(
                        json!({"instance_id":id,"load":load,"baseline":baseline,"samples":samples,
                        "sample_count":samples.len(),"elapsed_seconds":elapsed}),
                    );
                }
                if ready.is_none()
                    && self
                        .docker(["logs", "--tail", "3", worker], 10)?
                        .lines()
                        .any(|line| line == "HELIX_LOAD_READY")
                {
                    ready = Some(Instant::now());
                }
                if let Some(begin) = ready {
                    let running = begin.elapsed();
                    if running >= next && running.as_secs() < u64::from(seconds) {
                        progress(
                            &format!(
                                "{players} players connected · {} of {seconds} s · {} samples",
                                running.as_secs(),
                                samples.len()
                            ),
                            20 + (running.as_secs() * 75 / u64::from(seconds)) as u8,
                        );
                        let sample = self.server_tick_metrics(id);
                        if self
                            .docker(["inspect", "--format", "{{.State.Running}}", worker], 10)?
                            .trim()
                            == "true"
                            && let Ok(value) = sample
                        {
                            samples.push(value);
                        }
                        next = running + Duration::from_secs(5);
                    }
                } else if elapsed.is_multiple_of(5) {
                    progress(
                        &format!("Waiting for {players} simulated players · {elapsed} s"),
                        18,
                    );
                }
                thread::sleep(Duration::from_secs(1));
            }
        })();
        self.docker(["rm", "--force", worker], 25)
            .map_err(|_| format!("could not remove the isolated player client {name}"))?;
        result
    }
}

// Uses only the exit code. Client and server output can hold arbitrary text.
fn failed_client(state: &str) -> String {
    let code = state.rsplit('|').next().unwrap_or_default();
    if code == FAILED_LOAD {
        return "The simulated players did not complete the test. Check the server version, available slots, whitelist and client mod requirements.".into();
    }
    let code = code
        .parse::<u8>()
        .map_or_else(|_| "unknown".to_owned(), |code| code.to_string());
    format!(
        "The simulated player client stopped unexpectedly (exit code {code}). This is a problem with the client container, not a server setting."
    )
}

fn container_id(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

fn verified_target(raw: &str, id: &str, port: u16) -> Result<String, String> {
    if let [target, "true", "true", owner, network, ports] =
        raw.splitn(6, '|').collect::<Vec<_>>()[..]
        && container_id(target)
        && owner == id
        && network == LOOPBACK_NETWORK
        && let Ok(Value::Object(bindings)) = serde_json::from_str(ports)
        && bindings.contains_key(&format!("{port}/tcp"))
        && bindings.values().all(|list| {
            list.as_array().is_some_and(|list| {
                !list.is_empty() && list.iter().all(|binding| binding["HostIp"] == "127.0.0.1")
            })
        })
    {
        return Ok(target.to_owned());
    }
    Err(
        "player load requires the running, isolated benchmark container with verified local ports"
            .into(),
    )
}

fn verified_result(logs: &str, players: u8, seconds: u16) -> Result<Value, String> {
    let value: Value = serde_json::from_str(logs.lines().last().unwrap_or_default())
        .map_err(|_| "incomplete player load result")?;
    if value["joined"] != players
        || value["requested"] != players
        || value["active_peak"] != players
        || value["duration_seconds"] != seconds
        || value["disconnected"] != 0
        || value["player_seconds"] != u64::from(players) * u64::from(seconds)
    {
        return Err("player load test did not sustain the requested population".into());
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn benchmark_access_is_explicit_and_bounded() {
        let mut spec: MinecraftCreateSpec = serde_json::from_value(json!({
            "software":"vanilla","version":"1.21.1","name":"Demo","max_players":8,
            "network_exposure":"loopback","online_mode":false,"memory_mb":2048,"eula_accepted":true,
            "start_on_boot":false,"benchmark_minutes":30
        }))
        .unwrap();
        validate_request(&spec).unwrap();
        for minutes in [0, 4, 181] {
            spec.benchmark_minutes = Some(minutes);
            assert!(validate_request(&spec).is_err());
        }
        spec.benchmark_minutes = Some(5);
        spec.start_on_boot = true;
        assert!(validate_request(&spec).is_err());
        spec.start_on_boot = false;
        spec.network_exposure = ServerNetworkExposure::Private;
        assert!(validate_request(&spec).is_err());
        spec.network_exposure = ServerNetworkExposure::Loopback;
        spec.online_mode = true;
        assert!(validate_request(&spec).is_err());
        assert_eq!(pending_expiry(None), None);
        for version in ["1.20", "1.20.6", "1.21.1", "1.21.11", "26.1.2"] {
            assert!(supported_protocol(version));
        }
        for version in ["1.20.7", "1.21.0", "1.21.02", "1.21.12", "26.2", "latest"] {
            assert!(!supported_protocol(version));
        }
    }

    #[test]
    fn expiry_skips_regular_and_busy_servers_and_keeps_recovery_data() {
        let fixture = super::super::restore_tests::Fixture::new();
        let manager = &fixture.manager;
        let id = &fixture.id;
        let mut m = manager.load_manifest(id).unwrap();
        let path = manager.manifest_path(id).unwrap();
        let data = manager.instance_path(id).unwrap();
        m.loopback_only = true;
        write_manifest(&path, &m).unwrap();
        assert!(manager.check_player_load(id, 1, 10).is_err());
        manager.expire_benchmark(id).unwrap();
        assert!(data.is_dir());

        m.benchmark_expires_at_unix_ms = pending_expiry(Some(30));
        write_manifest(&path, &m).unwrap();
        let expires = manager.arm_benchmark(&m, Some(30)).unwrap().unwrap();
        let active = manager.load_manifest(id).unwrap();
        assert_eq!(active.benchmark_expires_at_unix_ms, Some(expires));
        validate_load(&active, 8, 60, now_unix_ms()).unwrap();
        for (players, duration) in [(0, 60), (17, 60), (1, 301), (1, 9)] {
            assert!(validate_load(&active, players, duration, now_unix_ms()).is_err());
        }
        assert!(validate_load(&active, 1, 60, expires - 1000).is_err());
        m.benchmark_expires_at_unix_ms = Some(1);
        // A stale sweep must recheck the live manifest after acquiring the lock.
        manager.sweep_expired_benchmarks(std::slice::from_ref(&m));
        assert!(data.is_dir());
        write_manifest(&path, &m).unwrap();
        let busy = manager.begin_instance_operation(id, "test").unwrap();
        manager.sweep_expired_benchmarks(std::slice::from_ref(&m));
        assert!(data.is_dir());
        drop(busy);
        manager.expire_benchmark(id).unwrap();
        assert!(!path.exists() && !data.exists());
        let trash = manager.list_trashed_servers().unwrap();
        let trash_id = trash["servers"][0]["trash_id"].as_str().unwrap();
        assert_eq!(
            fs::read(
                manager
                    .server_trash_data_path(trash_id)
                    .unwrap()
                    .join("world")
            )
            .unwrap(),
            b"current"
        );
    }

    #[test]
    fn a_client_that_never_ran_is_not_blamed_on_the_server() {
        let load = failed_client("false|20");
        assert!(load.contains("whitelist"));
        for code in ["1", "124", "137"] {
            let message = failed_client(&format!("false|{code}"));
            assert!(message.contains(&format!("exit code {code}")));
            assert!(!message.contains("whitelist"));
        }
        assert!(failed_client("false|<b>server text</b>").contains("exit code unknown"));
        // Both sides of the contract ship in this binary.
        let asset = |name| {
            let (_, body) = ASSETS.iter().find(|(asset, _)| *asset == name).unwrap();
            std::str::from_utf8(body).unwrap()
        };
        assert!(asset("client.mjs").contains(&format!("exitCode = {FAILED_LOAD}\n")));
        let dockerfile = asset("Dockerfile");
        let readable = dockerfile
            .find("RUN chmod 0644 client.mjs package.json package-lock.json")
            .unwrap();
        assert!(dockerfile.find("COPY client.mjs").unwrap() < readable);
        assert!(readable < dockerfile.find("USER node").unwrap());
    }

    #[test]
    fn worker_only_joins_the_managed_private_network_namespace() {
        let target = "e".repeat(64);
        let valid = format!(
            r#"{target}|true|true|test|{LOOPBACK_NETWORK}|{{"25565/tcp":[{{"HostIp":"127.0.0.1"}}]}}"#
        );
        assert_eq!(verified_target(&valid, "test", 25565).unwrap(), target);
        for (a, b) in [
            ("true", "false"),
            ("test", "other"),
            (LOOPBACK_NETWORK, "bridge"),
            ("127.0.0.1", "0.0.0.0"),
            ("25565", "25566"),
        ] {
            assert!(verified_target(&valid.replace(a, b), "test", 25565).is_err());
        }
        let output = "HELIX_LOAD_READY\n{\"joined\":2,\"requested\":2,\"active_peak\":2,\"disconnected\":0,\"player_seconds\":20,\"duration_seconds\":10}\n";
        assert!(verified_result(output, 2, 10).is_ok());
        assert!(verified_result(output, 3, 10).is_err());
        assert!(verified_result(output, 2, 20).is_err());
        assert!(
            verified_result(
                &output.replace("disconnected\":0", "disconnected\":1"),
                2,
                10
            )
            .is_err()
        );
    }
}

use super::*;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Purpose {
    Dashboard,
    Ports,
    Players,
}

struct Sample {
    taken: Instant,
    cpu: f64,
    memory_mb: u64,
}

#[derive(Default)]
pub(super) struct ResourceSamples(Mutex<HashMap<String, Sample>>);

impl NativeManager {
    // Lifecycle and player checks always use fresh Docker state. Only display
    // metrics can be shared between overlapping detail and list requests.
    pub(super) fn runtime_states(
        &self,
        manifests: &[InstanceManifest],
        purpose: Purpose,
    ) -> Result<HashMap<String, RuntimeState>, String> {
        let mut states = HashMap::new();
        if manifests.is_empty() {
            return Ok(states);
        }
        let output = self.docker(
            [
                "ps",
                "--all",
                "--no-trunc",
                "--filter",
                "label=io.helix.managed=true",
                "--format",
                "{{.Names}}|{{.State}}|{{.ID}}",
            ],
            15,
        )?;
        let mut running = HashMap::new();
        for line in output.lines() {
            let mut fields = line.split('|');
            let invalid = || "Docker returned an incomplete server inventory".to_owned();
            let name = fields
                .next()
                .filter(|v| !v.is_empty())
                .ok_or_else(invalid)?;
            let state = fields.next().ok_or_else(invalid)?;
            let id = fields
                .next()
                .filter(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit()))
                .ok_or_else(invalid)?;
            if fields.next().is_some() || states.contains_key(name) {
                return Err(invalid());
            }
            match state {
                "running" => {
                    running.insert(name, id);
                }
                "exited" | "created" | "dead" => {}
                "paused" | "restarting" | "removing" if purpose != Purpose::Players => {}
                _ => return Err("Docker could not confirm a stable game server state".to_owned()),
            }
            states.insert(
                name.to_owned(),
                RuntimeState {
                    running: state == "running",
                    ..Default::default()
                },
            );
        }
        if purpose == Purpose::Dashboard {
            self.sample_resources(manifests, &running, &mut states);
        }
        Ok(states)
    }

    fn sample_resources(
        &self,
        manifests: &[InstanceManifest],
        running: &HashMap<&str, &str>,
        states: &mut HashMap<String, RuntimeState>,
    ) {
        let mut samples = self
            .resource_samples
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let active: HashSet<_> = running.values().copied().collect();
        samples.retain(|id, value| {
            active.contains(id.as_str()) && value.taken.elapsed() < Duration::from_secs(4)
        });
        let missing: Vec<_> = manifests
            .iter()
            .filter_map(|manifest| running.get(manifest.container_name.as_str()).copied())
            .filter(|id| !samples.contains_key(*id))
            .collect();
        if !missing.is_empty() {
            let args = [
                "stats",
                "--no-stream",
                "--no-trunc",
                "--format",
                "{{.ID}}|{{.CPUPerc}}|{{.MemUsage}}",
            ];
            if let Ok(output) = self.docker(args.into_iter().chain(missing.iter().copied()), 8) {
                let taken = Instant::now();
                for line in output.lines() {
                    let Some((id, metrics)) = line.split_once('|') else {
                        continue;
                    };
                    let Some((cpu, memory)) = metrics.split_once('|') else {
                        continue;
                    };
                    let Some(cpu) = cpu
                        .trim_end_matches('%')
                        .parse::<f64>()
                        .ok()
                        .filter(|v| v.is_finite() && *v >= 0.0)
                    else {
                        continue;
                    };
                    let Some(bytes) = memory.split('/').next().and_then(parse_human_bytes) else {
                        continue;
                    };
                    if active.contains(id) {
                        samples.insert(
                            id.to_owned(),
                            Sample {
                                taken,
                                cpu,
                                memory_mb: bytes / 1024 / 1024,
                            },
                        );
                    }
                }
            }
        }
        for (name, id) in running {
            if let Some(sample) = samples.get(*id)
                && let Some(state) = states.get_mut(*name)
            {
                state.cpu_percent = sample.cpu;
                state.memory_used_mb = sample.memory_mb;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_display_samples_are_reused_and_replacement_invalidates_them() {
        let mut fixture = super::super::restore_tests::Fixture::new();
        let manager = &mut fixture.manager;
        let root = &manager.state_root;
        let script = root.join("docker");
        let inventory = root.join("inventory");
        let calls = root.join("calls");
        let name = format!("helix-game-{}", fixture.id);
        fs::write(
            &script,
            format!(
                r#"#!/bin/sh
cd '{}' || exit 1
case "$1" in
ps) cat inventory ;;
stats) echo stats >> calls; cut -d '|' -f3 inventory | sed 's/$/|42.5%|256MiB \/ 1GiB/' ;;
*) exit 1 ;;
esac
"#,
                root.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o700)).unwrap();
        manager.docker_binary = script;
        let manifests = manager.load_manifests().unwrap();
        let check = |purpose| manager.runtime_states(&manifests, purpose);
        let set = |state: &str, c: &str| {
            fs::write(&inventory, format!("{name}|{state}|{}\n", c.repeat(64))).unwrap()
        };
        set("running", "a");
        assert!(check(Purpose::Players).unwrap()[&name].running);
        assert_eq!(check(Purpose::Ports).unwrap()[&name].cpu_percent, 0.0);
        assert!(!calls.exists());
        for _ in 0..2 {
            let states = check(Purpose::Dashboard).unwrap();
            assert_eq!(states[&name].cpu_percent, 42.5);
            assert_eq!(states[&name].memory_used_mb, 256);
        }
        assert_eq!(fs::read_to_string(&calls).unwrap().lines().count(), 1);
        set("running", "b");
        check(Purpose::Dashboard).unwrap();
        assert_eq!(fs::read_to_string(&calls).unwrap().lines().count(), 2);
        set("exited", "b");
        let states = check(Purpose::Dashboard).unwrap();
        assert!(!states[&name].running);
        assert_eq!(states[&name].memory_used_mb, 0);
        set("paused", "b");
        assert!(check(Purpose::Players).is_err());
        fs::write(&inventory, "malformed").unwrap();
        assert!(check(Purpose::Players).is_err());
        fs::remove_file(inventory).unwrap();
        assert!(manager.player_inventory().is_err());
    }
}

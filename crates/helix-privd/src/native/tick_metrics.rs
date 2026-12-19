//! On-demand telemetry for automation. The dashboard's minute cache, console
//! history and server operation locks are intentionally outside this path.

use super::{
    MINECRAFT_TPS_CONNECT_TIMEOUT, MINECRAFT_TPS_IO_TIMEOUT, MinecraftSoftware, NativeManager,
    native_id, now_unix_ms, rcon_command_timed, strip_minecraft_formatting,
};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

const GAMETIME: &str = "time query gametime";
const TICK_QUERY: &str = "tick query";
const SAMPLE_INTERVAL: Duration = Duration::from_secs(1);
const PROBE_BUDGET: Duration = Duration::from_millis(2400);

struct Metric {
    value: f64,
    source: &'static str,
    seconds: Option<f64>,
}

#[derive(Default)]
struct Sample {
    tps: Option<Metric>,
    mspt: Option<Metric>,
}

impl Sample {
    fn report(self) -> Value {
        let tps = self.tps.as_ref();
        let mspt = self.mspt.as_ref();
        let a = tps.map(|m| m.source);
        let b = mspt.map(|m| m.source);
        let source = match (a, b) {
            (Some(first), Some(second)) if first != second => format!("{first} + {second}"),
            _ => a.or(b).unwrap_or("unavailable").to_owned(),
        };
        json!({
            "sampled_at_unix_ms": now_unix_ms(),
            "source": source,
            "tps": tps.map(|m| m.value),
            "mspt": mspt.map(|m| m.value),
            "tps_source": a,
            "mspt_source": b,
            "tps_method": a.map(|source| if source == GAMETIME {"gametime_delta"} else {"reported"}),
            "tps_unit": "ticks/s",
            "mspt_unit": "ms/tick",
            "tps_window_seconds": tps.and_then(|m| m.seconds),
            "mspt_window_seconds": mspt.and_then(|m| m.seconds),
        })
    }
}

impl NativeManager {
    pub fn server_tick_metrics(&self, instance_id: &str) -> Result<Value, String> {
        let manifest = self.load_manifest(native_id(instance_id))?;
        if !manifest.is_minecraft() {
            return Err("tick metrics require a Minecraft server".to_owned());
        }
        // Verify the live owner before using its local console credential. A
        // stopped container's port can have been reassigned to another process.
        let state = self.docker([
            "container", "inspect", "--format",
            r#"{{index .Config.Labels "io.helix.managed"}}|{{index .Config.Labels "io.helix.instance"}}|{{.State.Running}}|{{.State.Restarting}}"#,
            &manifest.container_name,
        ], 2)?;
        if state.trim() != format!("true|{}|true|false", manifest.id)
            || !manifest.uses_minecraft_rcon()
            || manifest.rcon_port == 0
            || manifest.rcon_password.is_empty()
        {
            return Ok(Sample::default().report());
        }
        let deadline = Instant::now() + PROBE_BUDGET;
        let mut failed = false;
        let mut query = |command: &'static str| {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if failed || remaining < Duration::from_millis(50) {
                return None;
            }
            let result = rcon_command_timed(
                manifest.rcon_port,
                &manifest.rcon_password,
                command,
                remaining.min(MINECRAFT_TPS_CONNECT_TIMEOUT),
                remaining.min(MINECRAFT_TPS_IO_TIMEOUT),
            );
            failed = result.is_err();
            result
                .ok()
                .map(|text| strip_minecraft_formatting(&text).to_ascii_lowercase())
        };
        let mut sample = reported_metrics(manifest.software, &mut query);
        if sample.tps.is_none()
            && deadline.saturating_duration_since(Instant::now()) > SAMPLE_INTERVAL
        {
            sample.tps = measure_gametime(&mut query, deadline);
        }
        Ok(sample.report())
    }
}

fn reported_metrics(
    software: MinecraftSoftware,
    query: &mut impl FnMut(&'static str) -> Option<String>,
) -> Sample {
    use MinecraftSoftware::*;
    let mut sample = Sample::default();
    let loader = match software {
        Forge => Some("forge tps"),
        NeoForge => Some("neoforge tps"),
        _ => None,
    };
    if let Some(command) = loader {
        if let Some((tps, mspt)) = query(command).as_deref().and_then(overall) {
            // Both loaders report a mean over their own buffer. Its duration
            // depends on tick rate and version, so never claim a fixed window.
            let metric = |value| {
                Some(Metric {
                    value,
                    source: command,
                    seconds: None,
                })
            };
            return Sample {
                tps: metric(tps),
                mspt: metric(mspt),
            };
        }
    } else if matches!(
        software,
        Paper | Purpur | Folia | Pufferfish | Leaves | Custom
    ) {
        sample.tps = query("tps").as_deref().and_then(paper_tps);
        sample.mspt = query("mspt").as_deref().and_then(paper_mspt);
    }
    if sample.mspt.is_none() {
        sample.mspt = query(TICK_QUERY).as_deref().and_then(average_tick);
    }
    sample
}

fn decimal(input: &str) -> Option<f64> {
    let input = input.trim().trim_matches('*');
    if !input
        .bytes()
        .all(|c| c.is_ascii_digit() || matches!(c, b'.' | b','))
    {
        return None;
    }
    let value = input.replace(',', ".").parse::<f64>().ok()?;
    value.is_finite().then_some(value)
}

fn overall(text: &str) -> Option<(f64, f64)> {
    // Ignore dimension-specific statistics even when RCON joins all lines.
    let line = text.rsplit_once("overall:")?.1.trim();
    if let Some(pair) = line.strip_prefix("mean tick time:") {
        let (mspt, tps) = pair.split_once(" ms. mean tps:")?;
        Some((decimal(tps)?, decimal(mspt)?))
    } else {
        let (tps, mspt) = line.split_once(" tps (")?;
        Some((decimal(tps)?, decimal(mspt.strip_suffix(" ms/tick)")?)?))
    }
}

fn paper_tps(text: &str) -> Option<Metric> {
    let (windows, values) = text.split_once("tps from last ")?.1.split_once(':')?;
    let window = match windows.split(',').next()?.trim() {
        "1m" | "1 minute" => 60.0,
        "5s" | "5 seconds" => 5.0,
        _ => return None,
    };
    let value = decimal(values.trim().split(", ").next()?)?;
    Some(Metric {
        value,
        source: "tps",
        seconds: Some(window),
    })
}

fn paper_mspt(text: &str) -> Option<Metric> {
    let (_, values) = text.split_once("tick times (avg/min/max) from last 5s, 10s, 1m:")?;
    let avg = values
        .split('/')
        .next()?
        .trim()
        .trim_start_matches(['◴', '◷', '◶', '◵']);
    Some(Metric {
        value: decimal(avg)?,
        source: "mspt",
        seconds: Some(5.0),
    })
}

fn average_tick(text: &str) -> Option<Metric> {
    // Vanilla reports a *target* tick rate. It is not an observed TPS.
    let value = text
        .split_once("average time per tick:")?
        .1
        .split_once("ms")?
        .0;
    Some(Metric {
        value: decimal(value)?,
        source: TICK_QUERY,
        seconds: None,
    })
}

fn gametime(response: &str) -> Option<u32> {
    let text = response.trim();
    let value = text.strip_prefix("the time is ").or_else(|| {
        text.strip_prefix("the game time is ")?
            .strip_suffix(" tick(s)")
    })?;
    value.parse().ok()
}

fn measure_gametime(
    query: &mut impl FnMut(&'static str) -> Option<String>,
    deadline: Instant,
) -> Option<Metric> {
    let mut read_ticks = || {
        let start = Instant::now();
        let response = query(GAMETIME)?;
        let elapsed = start.elapsed();
        // Avoid turning a stalled console into an apparent TPS change.
        if elapsed > Duration::from_millis(200) {
            return None;
        }
        let ticks = gametime(&response)?;
        Some((ticks, start + elapsed / 2))
    };
    let (before, start) = read_ticks()?;
    if deadline.saturating_duration_since(Instant::now()) < SAMPLE_INTERVAL {
        return None;
    }
    std::thread::sleep(SAMPLE_INTERVAL);
    let (after, end) = read_ticks()?;
    tick_delta(before, after, end.saturating_duration_since(start))
}

fn tick_delta(before: u32, after: u32, elapsed: Duration) -> Option<Metric> {
    let seconds = elapsed.as_secs_f64();
    if elapsed < SAMPLE_INTERVAL || elapsed > SAMPLE_INTERVAL * 2 {
        return None;
    }
    let value = f64::from(after.checked_sub(before)?) / seconds;
    Some(Metric {
        value,
        source: GAMETIME,
        seconds: Some(seconds),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paper_samples_use_the_first_reported_window() {
        let mut commands = Vec::new();
        let sample = reported_metrics(MinecraftSoftware::Purpur,&mut |command|{
            commands.push(command);
            Some(match command {
                "tps"=>"tps from last 1m, 5m, 15m: *19.81, 19.90, 20.00",
                "mspt"=>"server tick times (avg/min/max) from last 5s, 10s, 1m:\n◴ 28.7/10.1/100.1, 22/8/100, 25/7/101",
                _=>panic!("unexpected query"),
            }.to_owned())
        }).report();
        assert_eq!(commands, ["tps", "mspt"]);
        assert_eq!(sample["tps"], 19.81);
        assert_eq!(sample["mspt"], 28.7);
        assert_eq!(sample["tps_window_seconds"], 60.0);
        assert_eq!(sample["mspt_window_seconds"], 5.0);
        assert!(sample["sampled_at_unix_ms"].is_u64());
    }

    #[test]
    fn vanilla_never_confuses_target_with_measured_tps() {
        let sample = reported_metrics(MinecraftSoftware::Vanilla,&mut |command|{
            assert_eq!(command,TICK_QUERY);
            Some("target tick rate: 20.0 per second.\naverage time per tick: 72.4ms (target: 50.0ms)percentiles: p50: 44ms".to_owned())
        }).report();
        assert!(sample["tps"].is_null());
        assert_eq!(sample["mspt"], 72.4);
        assert_eq!(gametime("the time is 3020"), Some(3020));
        assert_eq!(gametime("the game time is 3020 tick(s)"), Some(3020));
        assert_eq!(gametime("clock overworld is at 3020 tick(s)"), None);
        assert_eq!(
            tick_delta(200, 220, Duration::from_millis(1250))
                .unwrap()
                .value,
            16.0
        );
        assert!(tick_delta(200, 100, SAMPLE_INTERVAL).is_none());
        assert!(tick_delta(200, 220, Duration::ZERO).is_none());
    }

    #[test]
    fn loader_results_must_describe_the_whole_server() {
        assert_eq!(
            overall(
                "dim 0: mean tick time: 1.00 ms. mean tps: 20.00overall: mean tick time: 70.500 ms. mean tps: 14.184"
            ),
            Some((14.184, 70.5))
        );
        assert_eq!(
            overall("overworld: 20 tps (1.0 ms/tick)overall: 19,880 tps (51,120 ms/tick)"),
            Some((19.88, 51.12))
        );
        assert!(overall("minecraft:overworld: 20 tps (0.1 ms/tick)").is_none());
        assert!(overall("overall: nan tps (-1 ms/tick)").is_none());
        for software in [MinecraftSoftware::NeoForge, MinecraftSoftware::Paper] {
            let missing =
                reported_metrics(software, &mut |_| Some("unknown command 1.21.1".to_owned()))
                    .report();
            assert!(missing["tps"].is_null() && missing["mspt"].is_null());
            assert_eq!(missing["source"], "unavailable");
        }
    }
}

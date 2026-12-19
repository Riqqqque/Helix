//! Explicit snapshots of public sysfs attributes only. No device nodes, probes,
//! executable helpers or client-supplied device names.
use serde::Serialize;
use std::{
    fs,
    io::Read,
    os::unix::fs::PermissionsExt,
    path::Path,
    sync::Mutex,
    time::{Duration, Instant},
};

const MAX_DRIVES: usize = 16;
const MAX_ENTRIES: usize = 128;
const MAX_ATTRIBUTE: u64 = 64;
static SENSOR_READ: Mutex<Option<Instant>> = Mutex::new(None);

#[derive(Serialize)]
pub struct Snapshot {
    drives: Vec<Reading>,
    limited: bool,
    temperatures_requested: bool,
    collected_at_unix_ms: u64,
}

#[derive(Serialize)]
struct Reading {
    name: String,
    state: Option<String>,
    read_only: Option<bool>,
    reads_in_flight: Option<u32>,
    writes_in_flight: Option<u32>,
    temperature_millicelsius: Option<i32>,
}

pub fn collect(temperatures: bool) -> Result<Snapshot, String> {
    // A sensor read can wake a disk. Never run two requests at once or let
    // repeated clicks cause a burst of hardware queries.
    if temperatures {
        let mut last = SENSOR_READ.try_lock().map_err(|_| "drive readings busy")?;
        if last.is_some_and(|at| at.elapsed() < Duration::from_secs(10)) {
            return Err("drive readings busy".to_owned());
        }
        *last = Some(Instant::now());
        return snapshot(Path::new("/sys"), true);
    }
    snapshot(Path::new("/sys"), false)
}

fn attribute(directory: &Path, name: &str) -> Option<String> {
    let path = directory.join(name);
    let meta = fs::symlink_metadata(&path).ok()?;
    if !meta.is_file() || meta.permissions().mode() & 0o004 == 0 {
        return None;
    }
    let mut value = String::new();
    let bytes = fs::File::open(path)
        .ok()?
        .take(MAX_ATTRIBUTE + 1)
        .read_to_string(&mut value)
        .ok()?;
    (bytes as u64 <= MAX_ATTRIBUTE).then(|| value.trim().to_owned())
}

fn temperature(device: &Path, name: &str) -> Option<i32> {
    // NVMe registers hwmon at the controller. The SCSI drivetemp driver
    // registers under the device's hwmon subdirectory.
    let expected = if name.starts_with("nvme") {
        "nvme"
    } else if name.starts_with("sd") {
        "drivetemp"
    } else {
        return None;
    };
    for parent in [device.join("hwmon"), device.to_path_buf()] {
        if !fs::symlink_metadata(&parent).is_ok_and(|meta| meta.is_dir()) {
            continue;
        }
        let Ok(entries) = fs::read_dir(parent) else {
            continue;
        };
        for entry in entries.take(64).flatten() {
            let filename = entry.file_name();
            let Some(id) = filename.to_str().and_then(|s| s.strip_prefix("hwmon")) else {
                continue;
            };
            if id.is_empty()
                || !id.bytes().all(|b| b.is_ascii_digit())
                || !entry.file_type().is_ok_and(|kind| kind.is_dir())
            {
                continue;
            }
            if attribute(&entry.path(), "name").as_deref() != Some(expected) {
                continue;
            }
            let value = attribute(&entry.path(), "temp1_input")?
                .parse::<i32>()
                .ok()?;
            return (-273_150..=200_000).contains(&value).then_some(value);
        }
    }
    None
}

fn inflight(raw: &str) -> Option<(u32, u32)> {
    let mut fields = raw.split_ascii_whitespace();
    let read = fields.next()?.parse().ok()?;
    let write = fields.next()?.parse().ok()?;
    fields.next().is_none().then_some((read, write))
}

fn snapshot(sys: &Path, temperatures: bool) -> Result<Snapshot, String> {
    let entries = fs::read_dir(sys.join("block")).map_err(|_| "block state unavailable")?;
    let devices = sys.join("devices");
    let mut drives = Vec::new();
    let mut limited = false;
    for (index, item) in entries.take(MAX_ENTRIES + 1).enumerate() {
        if index >= MAX_ENTRIES {
            limited = true;
            break;
        }
        let Ok(entry) = item else {
            limited = true;
            continue;
        };
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.len() > 48
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            continue;
        }
        let Ok(block) = entry.path().canonicalize() else {
            continue;
        };
        if !block.starts_with(&devices) || block.starts_with(devices.join("virtual")) {
            continue;
        }
        let Ok(device) = block.join("device").canonicalize() else {
            continue;
        };
        if !device.starts_with(&devices) {
            continue;
        }
        if drives.len() >= MAX_DRIVES {
            limited = true;
            break;
        }
        let state = attribute(&device, "state").filter(|s| {
            !s.is_empty()
                && s.len() <= 32
                && s.bytes()
                    .all(|b| b.is_ascii_lowercase() || b == b'-' || b == b'_')
        });
        let read_only = match attribute(&block, "ro").as_deref() {
            Some("0") => Some(false),
            Some("1") => Some(true),
            _ => None,
        };
        let io = attribute(&block, "inflight").and_then(|value| inflight(&value));
        let temperature_millicelsius = if temperatures {
            temperature(&device, &name)
        } else {
            None
        };
        drives.push(Reading {
            name,
            state,
            read_only,
            reads_in_flight: io.map(|(r, _)| r),
            writes_in_flight: io.map(|(_, w)| w),
            temperature_millicelsius,
        });
    }
    drives.sort_unstable_by(|a, b| a.name.cmp(&b.name));
    Ok(Snapshot {
        drives,
        limited,
        temperatures_requested: temperatures,
        collected_at_unix_ms: super::now_unix_ms(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{os::unix::fs::symlink, path::PathBuf};

    fn fixture(sys: &Path, disk: &str) -> PathBuf {
        let controller = sys.join("devices").join(disk);
        let block = controller.join("block").join(disk);
        fs::create_dir_all(&block).unwrap();
        fs::create_dir_all(sys.join("block")).unwrap();
        symlink(&block, sys.join("block").join(disk)).unwrap();
        symlink(&controller, block.join("device")).unwrap();
        for (file, value) in [
            (block.join("ro"), "0\n"),
            (block.join("inflight"), "2 4\n"),
            (controller.join("state"), "live\n"),
        ] {
            fs::write(&file, value).unwrap();
            fs::set_permissions(&file, fs::Permissions::from_mode(0o444)).unwrap();
        }
        controller
    }

    #[test]
    fn public_temperatures_only_on_explicit_request() {
        let temp = tempfile::tempdir().unwrap();
        for (disk, path, name) in [
            ("nvme0n1", "hwmon1", "nvme"),
            ("sda", "hwmon/hwmon5", "drivetemp"),
        ] {
            let sensor = fixture(temp.path(), disk).join(path);
            fs::create_dir_all(&sensor).unwrap();
            for (file, value) in [("name", name), ("temp1_input", "45050\n")] {
                fs::write(sensor.join(file), value).unwrap();
                fs::set_permissions(sensor.join(file), fs::Permissions::from_mode(0o444)).unwrap();
            }
        }
        let passive = snapshot(temp.path(), false).unwrap();
        assert_eq!(passive.drives.len(), 2);
        assert!(
            passive
                .drives
                .iter()
                .all(|row| row.temperature_millicelsius.is_none())
        );
        let active = snapshot(temp.path(), true).unwrap();
        for row in &active.drives {
            assert_eq!(row.temperature_millicelsius, Some(45050));
            assert_eq!(row.state.as_deref(), Some("live"));
            assert_eq!(row.read_only, Some(false));
            assert_eq!(row.reads_in_flight, Some(2));
            assert_eq!(row.writes_in_flight, Some(4));
        }
    }

    #[test]
    fn missing_restricted_malformed_and_unrelated_sensors_are_ignored() {
        let temp = tempfile::tempdir().unwrap();
        let device = fixture(temp.path(), "sda");
        let sensor = device.join("hwmon/hwmon0");
        fs::create_dir_all(&sensor).unwrap();
        for (file, value) in [("name", "coretemp"), ("temp1_input", "45000")] {
            fs::write(sensor.join(file), value).unwrap();
            fs::set_permissions(sensor.join(file), fs::Permissions::from_mode(0o444)).unwrap();
        }
        assert!(temperature(&device, "sda").is_none());
        fs::set_permissions(device.join("state"), fs::Permissions::from_mode(0o600)).unwrap();
        symlink(temp.path().join("devices/sda/state"), sensor.join("other")).unwrap();
        assert!(attribute(&sensor, "other").is_none());
        fs::write(sensor.join("oversized"), "1".repeat(100)).unwrap();
        assert!(attribute(&sensor, "oversized").is_none());
        assert!(inflight("2 3 4").is_none());
        symlink(temp.path(), temp.path().join("block/invalid")).unwrap();
        let snapshot = snapshot(temp.path(), true).unwrap();
        assert_eq!(snapshot.drives.len(), 1);
        assert!(snapshot.drives[0].state.is_none());
        assert!(snapshot.drives[0].temperature_millicelsius.is_none());
    }

    #[test]
    fn device_count_is_bounded() {
        let temp = tempfile::tempdir().unwrap();
        for index in 0..=MAX_DRIVES {
            fixture(temp.path(), &format!("sd{index}"));
        }
        let snapshot = snapshot(temp.path(), false).unwrap();
        assert!(snapshot.limited);
        assert_eq!(snapshot.drives.len(), MAX_DRIVES);
    }
}

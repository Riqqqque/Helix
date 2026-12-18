//! Player analytics for Minecraft servers.
//!
//! The broker pings every Minecraft server once a minute and appends the count to
//! a monthly file, so the numbers do not depend on a browser being open. Who played
//! comes from the join and leave lines in the console, read as they are archived.
//! The minute counts stay the source of truth for how many players were online; a
//! sample of zero, or a stopped server, also closes sessions whose leave line never
//! appeared, such as after a crash.

use super::*;

const SAMPLE_STOPPED: i64 = -1;
const SAMPLE_NOT_ANSWERING: i64 = -2;
const RETENTION_MONTHS: u64 = 24;
const MAX_LISTED_PLAYERS: usize = 100;
const DAY_SECONDS: u64 = 24 * 60 * 60;
/// Extra history read before a range, so sessions crossing its start are counted.
const SESSION_LOOKBACK_SECONDS: u64 = 2 * DAY_SECONDS;
const HEATMAP_SECONDS: u64 = 28 * DAY_SECONDS;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum PlayerEventKind {
    Join,
    Leave,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct PlayerEvent {
    pub(super) unix_ms: u64,
    pub(super) kind: PlayerEventKind,
    pub(super) name: String,
}

#[derive(Clone, Debug, PartialEq)]
struct Session {
    name: String,
    start: u64,
    end: u64,
    open: bool,
}

/// `(range seconds, bucket seconds)` for a range name.
fn range_window(range: &str) -> Option<(u64, u64)> {
    match range {
        "24h" => Some((DAY_SECONDS, 5 * 60)),
        "7d" => Some((7 * DAY_SECONDS, 30 * 60)),
        "30d" => Some((30 * DAY_SECONDS, 2 * 60 * 60)),
        "90d" => Some((90 * DAY_SECONDS, 6 * 60 * 60)),
        "1y" => Some((365 * DAY_SECONDS, DAY_SECONDS)),
        _ => None,
    }
}

/// Days since 1970-01-01 for a proleptic Gregorian date.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year.rem_euclid(400);
    let shifted_month = (month + 9) % 12;
    let day_of_year = (153 * shifted_month + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/// `(year, month)` for a Unix time.
fn year_month(unix_seconds: u64) -> (i64, i64) {
    let days = i64::try_from(unix_seconds / DAY_SECONDS).unwrap_or(0) + 719_468;
    let era = days.div_euclid(146_097);
    let day_of_era = days.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month)
}

fn month_key(unix_seconds: u64) -> String {
    let (year, month) = year_month(unix_seconds);
    format!("{year:04}-{month:02}")
}

/// Docker's `2026-10-23T00:35:05.123456789Z` as Unix milliseconds.
fn docker_time_ms(value: &str) -> Option<u64> {
    let number = |range: std::ops::Range<usize>| value.get(range)?.parse::<i64>().ok();
    let days = days_from_civil(number(0..4)?, number(5..7)?, number(8..10)?);
    let seconds = days * 86_400 + number(11..13)? * 3_600 + number(14..16)? * 60 + number(17..19)?;
    let fraction = value
        .get(19..)
        .and_then(|rest| rest.strip_prefix('.'))
        .map_or(0, |rest| {
            let digits = rest.trim_end_matches('Z');
            format!("{digits:0<3}")
                .get(..3)
                .and_then(|text| text.parse::<u64>().ok())
                .unwrap_or(0)
        });
    u64::try_from(seconds)
        .ok()?
        .checked_mul(1_000)?
        .checked_add(fraction)
}

fn valid_player_name(name: &str) -> bool {
    (1..=32).contains(&name.len())
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.*-".contains(&byte))
}

/// Reads a join or leave from an archived console line. Only the server's own
/// message counts: the whole text after the log prefix must be one player name and
/// the phrase, so chat such as `<Bob> Steve joined the game` never matches.
pub(super) fn parse_player_event(line: &str) -> Option<PlayerEvent> {
    let timestamp = docker_log_timestamp(line)?;
    let unix_ms = docker_time_ms(timestamp)?;
    let cleaned = strip_terminal_sequences(line.get(timestamp.len()..)?);
    let message = cleaned.trim();
    if !message.starts_with('[') {
        return None;
    }
    let (_, text) = message.split_once("]: ")?;
    let text = text.strip_prefix("System chat: ").unwrap_or(text);
    let (subject, kind) = if let Some(subject) = text.strip_suffix(" joined the game") {
        (subject, PlayerEventKind::Join)
    } else {
        (text.strip_suffix(" left the game")?, PlayerEventKind::Leave)
    };
    let name = subject
        .split_once(" (formerly known as ")
        .map_or(subject, |(name, _)| name);
    valid_player_name(name).then(|| PlayerEvent {
        unix_ms,
        kind,
        name: name.to_owned(),
    })
}

fn append_line(path: &Path, line: &str) -> std::io::Result<()> {
    use std::os::unix::fs::OpenOptionsExt as _;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(path)?;
    file.write_all(line.as_bytes())
}

pub(super) fn record_player_event(root: &Path, event: &PlayerEvent) {
    let kind = match event.kind {
        PlayerEventKind::Join => 'j',
        PlayerEventKind::Leave => 'l',
    };
    let path = root.join(format!("{}.events", month_key(event.unix_ms / 1_000)));
    let line = format!("{} {kind} {}\n", event.unix_ms, event.name);
    if let Err(error) = append_line(&path, &line) {
        eprintln!("helix-privd: could not record a player event: {error}");
    }
}

fn month_keys_between(from: u64, to: u64) -> Vec<String> {
    let mut keys = Vec::new();
    let mut cursor = from;
    loop {
        let key = month_key(cursor);
        if keys.last() != Some(&key) {
            keys.push(key);
        }
        if cursor >= to {
            return keys;
        }
        cursor = cursor.saturating_add(DAY_SECONDS).min(to);
    }
}

fn parse_samples(text: &str, from: u64, to: u64, samples: &mut Vec<(u64, i64)>) {
    samples.extend(text.lines().filter_map(|line| {
        let (time, value) = line.split_once(' ')?;
        let time = time.parse::<u64>().ok()?;
        (from..=to)
            .contains(&time)
            .then_some((time, value.parse::<i64>().ok()?))
    }));
}

fn read_samples(root: &Path, from: u64, to: u64) -> Vec<(u64, i64)> {
    let mut samples = Vec::new();
    for key in month_keys_between(from, to) {
        if let Ok(text) = fs::read_to_string(root.join(format!("{key}.samples"))) {
            parse_samples(&text, from, to, &mut samples);
        }
    }
    samples.sort_unstable_by_key(|sample| sample.0);
    samples.dedup_by_key(|sample| sample.0);
    samples
}

fn parse_events(text: &str, events: &mut Vec<PlayerEvent>) {
    events.extend(text.lines().filter_map(|line| {
        let mut parts = line.split(' ');
        let unix_ms = parts.next()?.parse::<u64>().ok()?;
        let kind = match parts.next()? {
            "j" => PlayerEventKind::Join,
            "l" => PlayerEventKind::Leave,
            _ => return None,
        };
        let name = parts.next().filter(|name| valid_player_name(name))?;
        Some(PlayerEvent {
            unix_ms,
            kind,
            name: name.to_owned(),
        })
    }));
}

fn read_all_events(root: &Path) -> Vec<PlayerEvent> {
    let mut events = Vec::new();
    for entry in fs::read_dir(root).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) == Some("events")
            && let Ok(text) = fs::read_to_string(&path)
        {
            parse_events(&text, &mut events);
        }
    }
    events.sort_by(|left, right| {
        (left.unix_ms, &left.name, left.kind == PlayerEventKind::Join).cmp(&(
            right.unix_ms,
            &right.name,
            right.kind == PlayerEventKind::Join,
        ))
    });
    // A console reconnect can replay a line.
    events.dedup();
    events
}

/// Pairs joins with leaves. A sample of zero players or a stopped server closes
/// anything still open, and a second join closes the first, so a missing leave line
/// cannot run a session on forever. `live` names who is online right now.
fn build_sessions(
    events: &[PlayerEvent],
    samples: &[(u64, i64)],
    now: u64,
    live: Option<u64>,
) -> Vec<Session> {
    let mut sessions = Vec::new();
    let mut open: HashMap<String, u64> = HashMap::new();
    let close_all = |open: &mut HashMap<String, u64>, sessions: &mut Vec<Session>, at: u64| {
        open.retain(|name, start| {
            if *start > at {
                return true;
            }
            sessions.push(Session {
                name: name.clone(),
                start: *start,
                end: at,
                open: false,
            });
            false
        });
    };
    let mut samples = samples.iter().peekable();
    for event in events {
        let seconds = event.unix_ms / 1_000;
        while let Some(&&(time, value)) = samples.peek() {
            if time > seconds {
                break;
            }
            if value == 0 || value == SAMPLE_STOPPED {
                close_all(&mut open, &mut sessions, time);
            }
            samples.next();
        }
        match event.kind {
            PlayerEventKind::Join => {
                if let Some(start) = open.insert(event.name.clone(), seconds) {
                    sessions.push(Session {
                        name: event.name.clone(),
                        start,
                        end: seconds,
                        open: false,
                    });
                }
            }
            PlayerEventKind::Leave => {
                if let Some(start) = open.remove(&event.name) {
                    sessions.push(Session {
                        name: event.name.clone(),
                        start,
                        end: seconds,
                        open: false,
                    });
                }
            }
        }
    }
    let mut last_sample = None;
    for &(time, value) in samples {
        last_sample = Some(time);
        if value == 0 || value == SAMPLE_STOPPED {
            close_all(&mut open, &mut sessions, time);
        }
    }
    if live.unwrap_or(0) == 0 {
        close_all(
            &mut open,
            &mut sessions,
            last_sample.unwrap_or(now).max(now),
        );
    }
    sessions.extend(open.into_iter().map(|(name, start)| Session {
        name,
        start,
        end: now,
        open: true,
    }));
    sessions
}

#[derive(Debug, Default, PartialEq)]
struct Summary {
    peak: Option<i64>,
    peak_at: Option<u64>,
    average: Option<f64>,
    player_minutes: u64,
    online_minutes: u64,
    down_minutes: u64,
    sessions: u64,
    session_seconds: u64,
    unique_players: u64,
}

fn summarize(samples: &[(u64, i64)], sessions: &[Session], from: u64, to: u64) -> Summary {
    let mut summary = Summary::default();
    for &(time, value) in samples {
        if time < from || time >= to {
            continue;
        }
        if value < 0 {
            summary.down_minutes += 1;
            continue;
        }
        summary.online_minutes += 1;
        summary.player_minutes += value.unsigned_abs();
        if summary.peak.is_none_or(|peak| value > peak) {
            summary.peak = Some(value);
            summary.peak_at = Some(time);
        }
    }
    if summary.online_minutes > 0 {
        summary.average = Some(summary.player_minutes as f64 / summary.online_minutes as f64);
    }
    let mut names = HashSet::new();
    for session in sessions {
        if session.end >= from && session.start < to {
            names.insert(session.name.as_str());
        }
        if session.start >= from && session.start < to {
            summary.sessions += 1;
            summary.session_seconds += session.end.saturating_sub(session.start);
        }
    }
    summary.unique_players = names.len() as u64;
    summary
}

fn summary_json(summary: &Summary) -> Value {
    let measured = summary.online_minutes + summary.down_minutes;
    json!({
        "peak": summary.peak,
        "peak_at_unix_ms": summary.peak_at.map(|time| time * 1_000),
        "average": summary.average.map(|value| (value * 100.0).round() / 100.0),
        "player_hours": (summary.player_minutes as f64 / 6.0).round() / 10.0,
        "unique_players": summary.unique_players,
        "sessions": summary.sessions,
        "average_session_seconds": (summary.sessions > 0).then(|| summary.session_seconds / summary.sessions),
        "uptime_percent": (measured > 0).then(|| (summary.online_minutes as f64 * 1_000.0 / measured as f64).round() / 10.0),
    })
}

fn series_json(samples: &[(u64, i64)], start: u64, end: u64, bucket: u64) -> Vec<Value> {
    #[derive(Clone, Default)]
    struct Bucket {
        peak: Option<i64>,
        total: u64,
        online: u64,
        down: u64,
    }
    let count = usize::try_from(end.saturating_sub(start).div_ceil(bucket)).unwrap_or(0);
    let mut buckets = vec![Bucket::default(); count];
    for &(time, value) in samples {
        if time < start || time >= end {
            continue;
        }
        let Some(entry) = usize::try_from((time - start) / bucket)
            .ok()
            .and_then(|index| buckets.get_mut(index))
        else {
            continue;
        };
        if value < 0 {
            entry.down += 1;
        } else {
            entry.online += 1;
            entry.total += value.unsigned_abs();
            entry.peak = Some(entry.peak.map_or(value, |peak| peak.max(value)));
        }
    }
    buckets
        .iter()
        .enumerate()
        .map(|(index, entry)| {
            json!({
                "t": (start + index as u64 * bucket) * 1_000,
                "peak": entry.peak,
                "average": (entry.online > 0).then(|| (entry.total as f64 * 100.0 / entry.online as f64).round() / 100.0),
                "online_minutes": entry.online,
                "down_minutes": entry.down,
            })
        })
        .collect()
}

fn players_json(
    events: &[PlayerEvent],
    sessions: &[Session],
    from: u64,
    to: u64,
) -> (Vec<Value>, u64) {
    #[derive(Default)]
    struct Player {
        sessions: u64,
        seconds: u64,
        last_seen: u64,
        online: bool,
    }
    let mut first_seen: HashMap<&str, u64> = HashMap::new();
    for event in events {
        if event.kind == PlayerEventKind::Join {
            first_seen
                .entry(event.name.as_str())
                .or_insert(event.unix_ms / 1_000);
        }
    }
    let mut players: HashMap<&str, Player> = HashMap::new();
    for session in sessions {
        let begin = session.start.max(from);
        let end = session.end.min(to);
        if end < begin {
            continue;
        }
        let player = players.entry(session.name.as_str()).or_default();
        player.seconds += end - begin;
        player.last_seen = player.last_seen.max(session.end);
        player.online |= session.open;
        if session.start >= from {
            player.sessions += 1;
        }
    }
    let new_players = players
        .keys()
        .filter(|name| first_seen.get(**name).is_some_and(|first| *first >= from))
        .count() as u64;
    let mut ranked = players.into_iter().collect::<Vec<_>>();
    ranked.sort_by(|left, right| {
        right
            .1
            .seconds
            .cmp(&left.1.seconds)
            .then_with(|| left.0.cmp(right.0))
    });
    let listed = ranked
        .into_iter()
        .take(MAX_LISTED_PLAYERS)
        .map(|(name, player)| {
            json!({
                "name": name,
                "online": player.online,
                "sessions": player.sessions,
                "playtime_seconds": player.seconds,
                "last_seen_unix_ms": player.last_seen * 1_000,
                "first_seen_unix_ms": first_seen.get(name).map(|time| time * 1_000),
            })
        })
        .collect();
    (listed, new_players)
}

impl NativeManager {
    pub(super) fn analytics_path(&self, id: &str) -> Result<PathBuf, String> {
        validate_id(id)?;
        Ok(self.state_root.join("analytics").join(id))
    }

    /// Records one sample for every Minecraft server. Runs once a minute.
    pub fn sample_player_counts(&self) {
        let Ok(manifests) = self.load_manifests() else {
            return;
        };
        let now = now_unix_ms() / 1_000;
        let minute = now - now % 60;
        for manifest in manifests.iter().filter(|manifest| manifest.is_minecraft()) {
            let Ok(root) = self.analytics_path(&manifest.id) else {
                continue;
            };
            let value = if self.container_running(&manifest.container_name) {
                // Joins are read from the console, so its capture must be running
                // even if nobody has opened the server page since a broker restart.
                let _ = self.ensure_console_archiver(manifest);
                let status = minecraft_status(manifest.game_port, Duration::from_secs(2))
                    .or_else(|_| minecraft_status(manifest.game_port, Duration::from_secs(3)));
                status.map_or(SAMPLE_NOT_ANSWERING, |status| {
                    i64::try_from(status.players_online).unwrap_or(0)
                })
            } else {
                SAMPLE_STOPPED
            };
            let path = root.join(format!("{}.samples", month_key(minute)));
            if let Err(error) = append_line(&path, &format!("{minute} {value}\n")) {
                eprintln!("helix-privd: could not record a player sample: {error}");
            }
            if minute.is_multiple_of(DAY_SECONDS) {
                prune_analytics(&root, minute);
            }
        }
        self.sweep_expired_benchmarks(&manifests);
    }

    pub fn player_analytics(&self, id: &str, range: &str) -> Result<Value, String> {
        let (span, bucket) =
            range_window(range).ok_or_else(|| "choose 24h, 7d, 30d, 90d, or 1y".to_owned())?;
        let manifest = self.load_manifest(native_id(id))?;
        let instance_id = format!("helix:{}", manifest.id);
        if !manifest.is_minecraft() {
            return Ok(json!({"instance_id": instance_id, "supported": false, "range": range}));
        }
        let root = self.analytics_path(&manifest.id)?;
        let now = now_unix_ms() / 1_000;
        let end = now + 60;
        let start = (now - span) / bucket * bucket;
        let previous_start = start.saturating_sub(span);
        let earliest = previous_start.min(now.saturating_sub(HEATMAP_SECONDS));
        let read_from = earliest.saturating_sub(SESSION_LOOKBACK_SECONDS);
        let samples = read_samples(&root, read_from, end);
        let events = read_all_events(&root);

        let running = self.container_running(&manifest.container_name);
        let live = running
            .then(|| minecraft_status(manifest.game_port, Duration::from_secs(2)).ok())
            .flatten();
        let live_count = live.as_ref().map(|status| status.players_online);
        let recent_events = events
            .iter()
            .filter(|event| event.unix_ms / 1_000 >= read_from)
            .cloned()
            .collect::<Vec<_>>();
        let sessions = build_sessions(&recent_events, &samples, now, live_count);

        let summary = summarize(&samples, &sessions, start, end);
        let (players, new_players) = players_json(&events, &sessions, start, end);
        let tracking_since = tracking_start(&root);
        let previous = tracking_since
            .filter(|since| *since <= start.saturating_sub(span / 2))
            .map(|_| summary_json(&summarize(&samples, &sessions, previous_start, start)));
        let measured_from = tracking_since.map_or(end, |since| since.max(start));
        let measured = summary.online_minutes + summary.down_minutes;
        let coverage = (end.saturating_sub(measured_from) / 60).max(1);
        let mut names = sessions
            .iter()
            .filter(|session| session.open)
            .map(|session| session.name.clone())
            .collect::<Vec<_>>();
        names.sort();
        names.dedup();
        let heatmap_start = (now - HEATMAP_SECONDS) / 3_600 * 3_600;
        let heatmap = series_json(&samples, heatmap_start, end, 3_600)
            .into_iter()
            .filter(|entry| entry["online_minutes"].as_u64().unwrap_or(0) > 0)
            .map(|entry| json!({"t": entry["t"], "average": entry["average"], "peak": entry["peak"]}))
            .collect::<Vec<_>>();
        let mut current = summary_json(&summary);
        current["new_players"] = json!(new_players);
        Ok(json!({
            "instance_id": instance_id,
            "supported": true,
            "range": range,
            "bucket_seconds": bucket,
            "generated_at_unix_ms": now * 1_000,
            "tracking_since_unix_ms": tracking_since.map(|since| since * 1_000),
            "coverage_percent": (measured as f64 * 100.0 / coverage as f64).min(100.0).round(),
            "now": {
                "online": live.is_some(),
                "players": live_count,
                "max_players": live.as_ref().map(|status| status.max_players),
                "names": names,
            },
            "summary": current,
            "previous": previous,
            "series": series_json(&samples, start, end, bucket),
            "heatmap": heatmap,
            "players": players,
        }))
    }
}

/// When the oldest kept sample was taken.
fn tracking_start(root: &Path) -> Option<u64> {
    let mut files = fs::read_dir(root)
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().and_then(|value| value.to_str()) == Some("samples"))
        .collect::<Vec<_>>();
    files.sort();
    let text = fs::read_to_string(files.first()?).ok()?;
    let line = text.lines().next()?;
    line.split(' ').next()?.parse().ok()
}

/// Removes monthly files older than the retention window.
fn prune_analytics(root: &Path, now: u64) {
    let (year, month) = year_month(now);
    let oldest = year * 12 + month - i64::try_from(RETENTION_MONTHS).unwrap_or(24);
    for entry in fs::read_dir(root).into_iter().flatten().flatten() {
        let path = entry.path();
        let Some(stem) = path.file_stem().and_then(|value| value.to_str()) else {
            continue;
        };
        let Some((year, month)) = stem.split_once('-') else {
            continue;
        };
        if let (Ok(year), Ok(month)) = (year.parse::<i64>(), month.parse::<i64>())
            && year * 12 + month < oldest
        {
            let _ = fs::remove_file(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(message: &str) -> String {
        format!("2026-11-01T12:00:05.250000000Z {message}")
    }

    fn event(line_text: &str) -> Option<(PlayerEventKind, String)> {
        parse_player_event(&line(line_text)).map(|event| (event.kind, event.name))
    }

    #[test]
    fn real_join_and_leave_lines_are_read() {
        let parsed = parse_player_event(&line(
            "[23:09:46 INFO]: System chat: Riqqqque joined the game",
        ))
        .unwrap();
        assert_eq!(parsed.name, "Riqqqque");
        assert_eq!(parsed.kind, PlayerEventKind::Join);
        assert_eq!(
            parsed.unix_ms,
            docker_time_ms("2026-11-01T12:00:05.25Z").unwrap()
        );
        assert_eq!(
            event("[00:35:05] [Server thread/INFO]: Steve left the game"),
            Some((PlayerEventKind::Leave, "Steve".to_owned()))
        );
        assert_eq!(
            event(
                "[12:00:00] [Server thread/INFO] [minecraft/DedicatedServer]: Steve joined the game"
            ),
            Some((PlayerEventKind::Join, "Steve".to_owned()))
        );
        assert_eq!(
            event("\u{1b}[33m[12:00:00 INFO]: .BedrockName joined the game\u{1b}[0m"),
            Some((PlayerEventKind::Join, ".BedrockName".to_owned()))
        );
        assert_eq!(
            event("[12:00:00 INFO]: Bob (formerly known as Alice) joined the game"),
            Some((PlayerEventKind::Join, "Bob".to_owned()))
        );
    }

    #[test]
    fn chat_and_plugin_text_cannot_fake_a_player() {
        for fake in [
            "[12:00:00 INFO]: <Bob> Steve joined the game",
            "[12:00:00 INFO]: [Not Secure] <Bob> Steve left the game",
            "[12:00:00 INFO]: [Server] Steve joined the game",
            "[12:00:00 INFO]: [AllFather] Steve joined the game",
            "[12:00:00 INFO]: <Bob> hey ]: Steve joined the game",
            "Steve joined the game",
            "[12:00:00 INFO]: Steve joined the game today",
        ] {
            assert_eq!(event(fake), None, "{fake}");
        }
    }

    #[test]
    fn dates_convert_exactly() {
        assert_eq!(docker_time_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(
            docker_time_ms("2026-10-23T00:35:05.123456789Z"),
            Some(1_792_715_705_123)
        );
        assert_eq!(month_key(0), "1970-01");
        assert_eq!(month_key(1_792_715_705), "2026-10");
        assert_eq!(month_key(1_709_164_800), "2024-02");
        assert_eq!(
            month_keys_between(1_792_000_000, 1_798_000_000),
            ["2026-10", "2026-11", "2026-12"]
        );
    }

    #[test]
    fn sessions_close_on_leave_empty_server_stop_and_rejoin() {
        let event = |unix_seconds: u64, kind, name: &str| PlayerEvent {
            unix_ms: unix_seconds * 1_000,
            kind,
            name: name.to_owned(),
        };
        let join = PlayerEventKind::Join;
        let leave = PlayerEventKind::Leave;
        let events = [
            event(100, join, "Alex"),
            event(160, leave, "Alex"),
            // Crash with no leave line: the stopped sample closes it.
            event(200, join, "Crash"),
            // A second join closes the first session.
            event(400, join, "Twice"),
            event(500, join, "Twice"),
            event(560, leave, "Twice"),
            // A count of zero closes it.
            event(600, join, "Lost"),
            // Still here.
            event(900, join, "Here"),
        ];
        let samples = [
            (120, 1),
            (240, 1),
            (300, SAMPLE_STOPPED),
            (420, 1),
            (660, 1),
            (720, 0),
            (960, 1),
            // A lag spike must not end anything.
            (1_020, SAMPLE_NOT_ANSWERING),
        ];
        let mut sessions = build_sessions(&events, &samples, 1_080, Some(1));
        sessions.sort_by_key(|session| session.start);
        let summary = sessions
            .iter()
            .map(|session| {
                (
                    session.name.as_str(),
                    session.start,
                    session.end,
                    session.open,
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(
            summary,
            [
                ("Alex", 100, 160, false),
                ("Crash", 200, 300, false),
                ("Twice", 400, 500, false),
                ("Twice", 500, 560, false),
                ("Lost", 600, 720, false),
                ("Here", 900, 1_080, true),
            ]
        );
    }

    #[test]
    fn a_server_that_reports_nobody_closes_everything() {
        let join = PlayerEvent {
            unix_ms: 100_000,
            kind: PlayerEventKind::Join,
            name: "Gone".to_owned(),
        };
        let sessions = build_sessions(&[join], &[], 200, Some(0));
        assert_eq!(sessions.len(), 1);
        assert!(!sessions[0].open);
    }

    #[test]
    fn offline_time_is_not_counted_as_zero_players() {
        let samples = [
            (0, 2),
            (60, 4),
            (120, 0),
            (180, SAMPLE_STOPPED),
            (240, SAMPLE_NOT_ANSWERING),
        ];
        let summary = summarize(&samples, &[], 0, 300);
        assert_eq!(summary.peak, Some(4));
        assert_eq!(summary.peak_at, Some(60));
        assert_eq!(summary.average, Some(2.0));
        assert_eq!(summary.player_minutes, 6);
        assert_eq!(summary.online_minutes, 3);
        assert_eq!(summary.down_minutes, 2);
        let json = summary_json(&summary);
        assert_eq!(json["uptime_percent"], 60.0);
        assert_eq!(json["player_hours"], 0.1);

        let series = series_json(&samples, 0, 300, 120);
        assert_eq!(series.len(), 3);
        assert_eq!(series[0]["peak"], 4);
        assert_eq!(series[0]["average"], 3.0);
        assert_eq!(series[1]["online_minutes"], 1);
        assert_eq!(series[1]["down_minutes"], 1);
        assert_eq!(series[2]["peak"], Value::Null);
        assert_eq!(series[2]["down_minutes"], 1);
    }

    #[test]
    fn players_are_ranked_and_new_players_counted() {
        let event = |unix_seconds: u64, name: &str| PlayerEvent {
            unix_ms: unix_seconds * 1_000,
            kind: PlayerEventKind::Join,
            name: name.to_owned(),
        };
        let events = [event(100, "Veteran"), event(5_000, "Newcomer")];
        let session = |name: &str, start, end, open| Session {
            name: name.to_owned(),
            start,
            end,
            open,
        };
        let sessions = [
            session("Veteran", 900, 1_500, false),
            session("Newcomer", 5_000, 5_100, true),
        ];
        let (players, new_players) = players_json(&events, &sessions, 1_000, 6_000);
        assert_eq!(new_players, 1);
        assert_eq!(players[0]["name"], "Veteran");
        assert_eq!(players[0]["playtime_seconds"], 500);
        assert_eq!(players[0]["sessions"], 0);
        assert_eq!(players[1]["online"], true);
    }

    #[test]
    fn samples_round_trip_and_old_files_are_pruned() {
        let root = tempfile::tempdir().unwrap();
        let data = [(100, 3), (160, SAMPLE_STOPPED)];
        fs::write(
            root.path().join("1970-01.samples"),
            format!(
                "{} {}
{} {}
",
                data[0].0, data[0].1, data[1].0, data[1].1
            ),
        )
        .unwrap();
        assert_eq!(read_samples(root.path(), 0, 1_000), data);
        assert_eq!(
            read_samples(root.path(), 150, 1_000),
            [(160, SAMPLE_STOPPED)]
        );
        assert_eq!(tracking_start(root.path()), Some(100));
        fs::write(root.path().join("2026-11.samples"), "").unwrap();
        prune_analytics(root.path(), 1_793_500_000);
        assert!(!root.path().join("1970-01.samples").exists());
        assert!(root.path().join("2026-11.samples").exists());
    }
}

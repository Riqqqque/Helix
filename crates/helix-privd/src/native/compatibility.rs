//! Inspect staged, top-level JARs without executing them. Only quarantine
//! uploads in a fresh staging directory, never an existing installation.
//! Never infer a mod's side from its filename, displayTest, a dependency's
//! side, or the presence of client code in an otherwise universal JAR.

use helix_privd::mrpack::{MrpackLimits, validate_relative_path};
use rustix::fs::{self as sys, Mode, OFlags};
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashSet},
    fs::File,
    io::{BufReader, Read},
    os::unix::fs::FileExt,
    path::Path,
};
use zip::ZipArchive;

const MAX_MANIFEST: u64 = 256 * 1024;
const MAX_WARNINGS: usize = 16;
const DESCRIPTORS: [(&str, &str); 4] = [
    ("fabric.mod.json", "fabric"),
    ("quilt.mod.json", "quilt"),
    ("META-INF/mods.toml", "forge"),
    ("META-INF/neoforge.mods.toml", "neoforge"),
];

pub(super) struct Scan {
    pub(super) excluded: Vec<String>,
    pub(super) warnings: Vec<String>,
    pub(super) scanned: usize,
}

#[derive(Default)]
struct Mod {
    ids: HashSet<String>,
    aliases: HashSet<String>,
    requires: HashSet<String>,
    loaders: HashSet<&'static str>,
    client_only: bool,
    minecraft_mismatch: bool,
    client_mixin: bool,
    bundled: bool,
}

impl Mod {
    fn provides(&self) -> impl Iterator<Item = &str> {
        self.ids.iter().chain(&self.aliases).map(String::as_str)
    }

    fn descriptor(&mut self, loader: &'static str, doc: Value, minecraft: &str) -> Option<()> {
        self.loaders.insert(loader);
        let explicit = match loader {
            "fabric" | "quilt" => {
                let quilt = loader == "quilt";
                let info = if quilt {
                    doc.get("quilt_loader")?
                } else {
                    &doc
                };
                self.ids.insert(mod_id(info.get("id")?.as_str()?)?);
                if let Some(aliases) = info.get("provides") {
                    for alias in aliases.as_array()? {
                        self.aliases.insert(dependency_id(alias)?);
                    }
                }
                if let Some(deps) = info.get("depends") {
                    if quilt {
                        for dep in deps.as_array()? {
                            // Alternatives are conservative vetoes for exclusion.
                            for dep in dep
                                .as_array()
                                .map(Vec::as_slice)
                                .unwrap_or(std::slice::from_ref(dep))
                            {
                                if dep["optional"] != true {
                                    self.requires.insert(dependency_id(dep)?);
                                }
                            }
                        }
                    } else {
                        for (id, requirement) in deps.as_object()? {
                            self.requires.insert(mod_id(id)?);
                            if id == "minecraft"
                                && let Some(range) = requirement.as_str()
                            {
                                self.minecraft_mismatch |= incompatible(range, minecraft);
                            }
                        }
                    }
                }
                if quilt {
                    doc["minecraft"]["environment"] == "client"
                } else {
                    doc["environment"] == "client"
                }
            }
            _ => {
                for item in doc.get("mods")?.as_array()? {
                    self.ids.insert(mod_id(item.get("modId")?.as_str()?)?);
                }
                if let Some(deps) = doc.get("dependencies") {
                    for group in deps.as_object()?.values() {
                        for dep in group.as_array()? {
                            if dep["side"] == "CLIENT"
                                || dep["mandatory"] == false
                                || matches!(
                                    dep["type"].as_str(),
                                    Some("optional" | "discouraged" | "incompatible")
                                )
                            {
                                continue;
                            }
                            let id = mod_id(dep["modId"].as_str()?)?;
                            if id == "minecraft"
                                && let Some(range) = dep["versionRange"].as_str()
                                // A bare Maven version is a preference, not a hard range.
                                && range.trim().starts_with(['[', '('])
                            {
                                self.minecraft_mismatch |= incompatible(range, minecraft);
                            }
                            self.requires.insert(id);
                        }
                    }
                }
                // This is file-level Forge metadata, unlike displayTest on a mod.
                loader == "forge" && doc["clientSideOnly"] == true
            }
        };
        self.client_only &= explicit;
        Some(())
    }
}

fn mod_id(value: &str) -> Option<String> {
    (!value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.')))
    .then(|| value.to_owned())
}

fn dependency_id(value: &Value) -> Option<String> {
    let name = value.as_str().or_else(|| value["id"].as_str())?;
    mod_id(name.rsplit(':').next()?)
}

// Warn only on simple numeric pins or inclusive/exclusive Maven ranges.
// Leave snapshots, unions and complex constraints to the real loader.
fn incompatible(requirement: &str, minecraft: &str) -> bool {
    fn version(value: &str) -> Option<[u32; 3]> {
        let mut parts = value.trim().split('.');
        let result = [
            parts.next()?.parse().ok()?,
            parts.next()?.parse().ok()?,
            parts.next().unwrap_or("0").parse().ok()?,
        ];
        parts.next().is_none().then_some(result)
    }
    let Some(actual) = version(minecraft) else {
        return false;
    };
    let range = requirement.trim();
    if range.starts_with(['(', '['])
        && range.ends_with([')', ']'])
        && let Some((lower, upper)) = range[1..range.len() - 1].split_once(',')
    {
        if lower.contains(',') || upper.contains(',') {
            return false;
        }
        return version(lower).is_some_and(|v| actual < v || actual == v && range.starts_with('('))
            || version(upper).is_some_and(|v| actual > v || actual == v && range.ends_with(')'));
    }
    let pin = range
        .strip_prefix('[')
        .and_then(|v| v.strip_suffix(']'))
        .unwrap_or(range.trim_start_matches('='));
    version(pin).is_some_and(|v| v != actual)
}

fn manifest(jar: &mut ZipArchive<BufReader<File>>, name: &str, budget: &mut u64) -> Option<String> {
    let entry = jar.by_name(name).ok()?;
    let size = entry.size();
    if size > MAX_MANIFEST || entry.compressed_size() > MAX_MANIFEST {
        return None;
    }
    *budget = budget.checked_sub(size)?;
    let mut body = String::new();
    (entry.take(size + 1).read_to_string(&mut body).ok()? as u64 == size).then_some(body)
}

fn open_jar(mut file: File) -> Option<ZipArchive<BufReader<File>>> {
    // Bound the central directory before the ZIP reader allocates its index.
    // A comment is rare. Keep the common case to a single short tail read.
    let len = file.metadata().ok()?.len();
    let mut tail = [0_u8; 42];
    let offset = len.checked_sub(tail.len() as u64)?;
    file.read_exact_at(&mut tail, offset).ok()?;
    if &tail[20..24] == b"PK\x05\x06" && tail[40..] == [0, 0] {
        let size = u32::from_le_bytes(tail[32..36].try_into().ok()?);
        let start = u32::from_le_bytes(tail[36..40].try_into().ok()?);
        if &tail[..4] == b"PK\x06\x07"
            || tail[24..28] != [0; 4]
            || tail[28..30] != tail[30..32]
            || u16::from_le_bytes([tail[30], tail[31]]) == u16::MAX
            || size > 16 * 1024 * 1024
            || u64::from(start) + u64::from(size) + 22 != len
        {
            return None;
        }
    } else {
        super::client_import::check_directory(&mut file, usize::from(u16::MAX - 1)).ok()?;
    }
    let jar = ZipArchive::new(BufReader::new(file)).ok()?;
    (!jar.has_duplicate_names()).then_some(jar)
}

fn inspect(file: File, minecraft: &str, budget: &mut u64, crash: bool) -> Option<Mod> {
    let mut jar = open_jar(file)?;
    let mut info = Mod {
        client_only: true,
        ..Mod::default()
    };
    for (name, loader) in DESCRIPTORS {
        if jar.index_for_name(name).is_none() {
            continue;
        }
        let text = manifest(&mut jar, name, budget)?;
        let text = text.trim_start_matches('\u{feff}');
        let doc = if name.ends_with(".toml") {
            toml::from_str(text).ok()?
        } else {
            serde_json::from_str(text).ok()?
        };
        info.descriptor(loader, doc, minecraft)?;
    }
    if info.ids.is_empty() {
        // Plain support libraries cannot declare a loader dependency. Keep
        // them without disabling attribution for the rest of the pack.
        // An unreadable or unknown descriptor still vetoes automatic retries.
        if info.loaders.is_empty()
            && !jar.file_names_raw().any(|name| {
                name.ends_with(b".jar")
                    || matches!(
                        name,
                        b"mcmod.info" | b"quilt.mod.json5" | b"META-INF/jarjar/metadata.json"
                    )
            })
        {
            return Some(Mod::default());
        }
        return None;
    }
    // Euphoria Patcher was shipped in an ATM10 SKY server pack despite
    // loading ClientLevel on the dedicated server. Never split a multi-mod JAR.
    info.client_only |= info.ids.len() == 1 && info.ids.contains("euphoria_patcher");
    if info.client_only || crash {
        info.bundled = jar.file_names_raw().any(|name| name.ends_with(b".jar"));
    }
    if crash && !info.bundled && !info.client_only {
        // A crash on its own can also be a bug in a content mod. Require an
        // independent client-only mixin signal and no packaged world data.
        if jar.file_names_raw().any(|name| name.starts_with(b"data/")) {
            return Some(info);
        }
        let configs: Vec<_> = jar
            .file_names()
            .flatten()
            .filter(|name| {
                name.ends_with(".mixins.json")
                    || name.starts_with("mixins.") && name.ends_with(".json")
            })
            .take(9)
            .map(|name| name.into_owned())
            .collect();
        if !configs.is_empty() && configs.len() <= 8 {
            info.client_mixin = configs.iter().all(|name| {
                manifest(&mut jar, name, budget)
                    .and_then(|text| serde_json::from_str::<Value>(&text).ok())
                    .is_some_and(|cfg| {
                        cfg["client"]
                            .as_array()
                            .is_some_and(|items| !items.is_empty())
                            && ["mixins", "server"].iter().all(|key| {
                                cfg[*key].is_null()
                                    || cfg[*key].as_array().is_some_and(Vec::is_empty)
                            })
                    })
            });
        }
    }
    Some(info)
}

fn inspect_jars<T>(
    root: &Path,
    mut visit: impl FnMut(&str, File) -> Result<T, String>,
) -> Result<BTreeMap<String, T>, String> {
    let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let root = sys::open(root, flags | OFlags::DIRECTORY, Mode::empty())
        .map_err(|_| "could not open the staged pack")?;
    let dir = match sys::openat(&root, "mods", flags | OFlags::DIRECTORY, Mode::empty()) {
        Ok(fd) => fd,
        Err(rustix::io::Errno::NOENT) => return Ok(BTreeMap::new()),
        Err(_) => return Err("could not safely open the mods folder".into()),
    };
    let limits = MrpackLimits::default();
    let mut entries = BTreeMap::new();
    let mut buffer = Vec::<u8>::with_capacity(8192);
    let mut reader = sys::RawDir::new(&dir, buffer.spare_capacity_mut());
    let mut count = 0;
    while let Some(entry) = reader.next() {
        count += 1;
        if count > limits.maximum_archive_entries + 2 {
            return Err("too many files in mods to inspect safely".into());
        }
        let entry = entry.map_err(|_| "could not list mod files")?;
        let name = entry
            .file_name()
            .to_str()
            .map_err(|_| "invalid mod filename")?;
        if name.starts_with('.') || !name.to_ascii_lowercase().ends_with(".jar") {
            continue;
        }
        let path = format!("mods/{name}");
        validate_relative_path(&path, &limits).map_err(|_| "unsafe mod filename")?;
        let fd = sys::openat(&dir, name, flags | OFlags::NONBLOCK, Mode::empty())
            .map_err(|_| "could not safely open a mod file")?;
        let file = File::from(fd);
        if !file.metadata().is_ok_and(|m| m.is_file()) {
            return Err("expected regular mod files".into());
        }
        let info = visit(&path, file)?;
        entries.insert(path, info);
    }
    Ok(entries)
}

type Inventory = BTreeMap<String, Option<Mod>>;

fn inventory(root: &Path, minecraft: &str, crash: bool) -> Result<Inventory, String> {
    let mut budget = 64 * 1024 * 1024;
    inspect_jars(root, |_, file| {
        Ok(inspect(file, minecraft, &mut budget, crash))
    })
}

fn supports(loaders: &HashSet<&str>, loader: &str, minecraft: &str, connector: bool) -> bool {
    loaders.contains(loader)
        || (loader == "quilt" || connector) && loaders.contains("fabric")
        || loader == "neoforge"
            && loaders.contains("forge")
            && matches!(minecraft, "1.20.1" | "1.20.2" | "1.20.3" | "1.20.4")
}

// ZIP readers validate CRC at EOF. Budget the entire batch, including invalid
// JARs, and stream entries without extracting or recursively expanding them.
#[derive(Clone, Copy)]
struct JarBudget {
    bytes: u64,
    entries: usize,
    manifests: u64,
}

#[derive(Clone)]
struct VerifiedJar {
    loaders: HashSet<&'static str>,
    connector: bool,
}

fn verify_jar(file: File, budget: &mut JarBudget) -> Option<VerifiedJar> {
    use std::io::{copy, sink};
    let limits = MrpackLimits::default();
    let mut header = [0; 4];
    file.read_exact_at(&mut header, 0).ok()?;
    if &header != b"PK\x03\x04" || file.metadata().ok()?.len() > limits.maximum_file_bytes {
        return None;
    }
    let mut jar = open_jar(file)?;
    budget.entries = budget.entries.saturating_sub(jar.len());
    if budget.entries == 0 || jar.has_overlapping_entries().ok()? {
        return None;
    }
    let mut info = Mod::default();
    let mut has_class = false;
    for i in 0..jar.len() {
        let mut entry = jar.by_index(i).ok()?;
        let name = entry.name_raw();
        let size = entry.size();
        if entry.encrypted()
            || entry.is_symlink()
            || entry
                .unix_mode()
                .is_some_and(|mode| !matches!(mode & 0o170000, 0 | 0o100000 | 0o040000))
            || name.starts_with(b"/")
            || name.contains(&0)
            || name.contains(&b'\\')
            || name.split(|&c| c == b'/').any(|s| s == b"..")
            || size > limits.maximum_file_bytes
            || size
                > entry
                    .compressed_size()
                    .saturating_mul(limits.maximum_compression_ratio)
        {
            return None;
        }
        budget.bytes = budget.bytes.saturating_sub(size);
        if budget.bytes == 0 {
            return None;
        }
        if let Some((path, loader)) = DESCRIPTORS
            .into_iter()
            .find(|(path, _)| path.as_bytes() == name)
        {
            budget.manifests = budget.manifests.saturating_sub(size);
            if budget.manifests == 0 || size > MAX_MANIFEST {
                return None;
            }
            let mut text = String::new();
            if entry.take(size + 1).read_to_string(&mut text).ok()? as u64 != size {
                return None;
            }
            let text = text.trim_start_matches('\u{feff}');
            let doc = if path.ends_with(".toml") {
                toml::from_str(text).ok()?
            } else {
                serde_json::from_str(text).ok()?
            };
            // Unfamiliar dependency declarations are left to the loader.
            let _ = info.descriptor(loader, doc, "");
            continue;
        }
        let mut remaining = size;
        if name.ends_with(b".class") {
            entry.read_exact(&mut header).ok()?;
            if &header != b"\xca\xfe\xba\xbe" || size < 10 {
                return None;
            }
            has_class = true;
            remaining -= 4;
        }
        if copy(&mut entry.take(remaining + 1), &mut sink()).ok()? != remaining {
            return None;
        }
    }
    // Plain libraries need bytecode. Resource-only mods can use metadata.
    (has_class || !info.ids.is_empty()).then(|| VerifiedJar {
        loaders: info.loaders,
        connector: info.ids.contains("connector"),
    })
}

// The review and the eventual apply use independent private extractions.
// Cache only successful integrity checks by the digest of the staged bytes.
// The destination, dependency graph and choice of loader are always rechecked.
fn checked_jar(file: File, hash: Option<&String>, budget: &mut JarBudget) -> Option<VerifiedJar> {
    use std::sync::{LazyLock, Mutex};
    type Cache = BTreeMap<String, (VerifiedJar, JarBudget)>;
    static VERIFIED: LazyLock<Mutex<Cache>> = LazyLock::new(Mutex::default);
    let Some(hash) = hash else {
        return verify_jar(file, budget);
    };
    if let Some((info, used)) = VERIFIED.lock().ok().and_then(|map| map.get(hash).cloned()) {
        budget.bytes = budget.bytes.saturating_sub(used.bytes);
        budget.entries = budget.entries.saturating_sub(used.entries);
        budget.manifests = budget.manifests.saturating_sub(used.manifests);
        return Some(info);
    }
    let before = *budget;
    let info = verify_jar(file, budget)?;
    if let Ok(mut map) = VERIFIED.lock() {
        if map.len() >= 8192 {
            map.clear();
        }
        map.insert(
            hash.clone(),
            (
                info.clone(),
                JarBudget {
                    bytes: before.bytes - budget.bytes,
                    entries: before.entries - budget.entries,
                    manifests: before.manifests - budget.manifests,
                },
            ),
        );
    }
    Some(info)
}

#[cfg(test)]
fn quarantine_invalid(
    root: &Path,
    loader: &str,
    minecraft: &str,
    existing: Option<&Path>,
) -> Result<Vec<String>, String> {
    quarantine_changed(root, loader, minecraft, existing, &BTreeMap::new())
}

pub(super) fn quarantine_changed(
    root: &Path,
    loader: &str,
    minecraft: &str,
    existing: Option<&Path>,
    hashes: &BTreeMap<String, String>,
) -> Result<Vec<String>, String> {
    // Reserve zero as the exhausted sentinel, including an underflow.
    let mut budget = JarBudget {
        bytes: MrpackLimits::default().maximum_unpacked_bytes + 1,
        entries: 2_000_001,
        manifests: 64 * 1024 * 1024 + 1,
    };
    let incoming = inspect_jars(root, |path, file| {
        let info = checked_jar(file, hashes.get(path), &mut budget);
        if budget.bytes == 0 || budget.entries == 0 || budget.manifests == 0 {
            return Err(
                "JAR inspection exceeded the total unpacked size or entry limit".to_owned(),
            );
        }
        Ok(info)
    })?;
    let mut connector = incoming
        .values()
        .flatten()
        .any(|m| m.connector && supports(&m.loaders, loader, minecraft, false));
    // Consult installed metadata only for the ambiguous cross-loader case.
    // Never run the deep verification or move files on the existing tree.
    if !connector
        && matches!(loader, "forge" | "neoforge")
        && incoming
            .values()
            .flatten()
            .any(|m| m.loaders.contains("fabric") && !m.loaders.contains(loader))
        && let Some(path) = existing
    {
        connector = inventory(path, minecraft, false)?
            .iter()
            .any(|(path, info)| {
                let replaced = incoming
                    .get(path)
                    .and_then(Option::as_ref)
                    .is_some_and(|m| {
                        m.loaders.is_empty() || supports(&m.loaders, loader, minecraft, false)
                    });
                !replaced
                    && info.as_ref().is_some_and(|m| {
                        m.ids.contains("connector")
                            && supports(&m.loaders, loader, minecraft, false)
                    })
            });
    }
    let invalid: Vec<_> = incoming
        .into_iter()
        .filter_map(|(path, info)| {
            let valid = info.is_some_and(|m| {
                m.loaders.is_empty() || supports(&m.loaders, loader, minecraft, connector)
            });
            (!valid).then_some(path)
        })
        .collect();
    if !invalid.is_empty() {
        let disabled = root.join("disabled-mods");
        std::fs::create_dir(&disabled)
            .map_err(|_| "could not create an empty quarantine folder")?;
        for path in &invalid {
            let name = path
                .strip_prefix("mods/")
                .ok_or("invalid quarantine path")?;
            sys::renameat_with(
                sys::CWD,
                root.join(path),
                sys::CWD,
                disabled.join(name),
                sys::RenameFlags::NOREPLACE,
            )
            .map_err(|_| "could not quarantine an invalid or incompatible JAR")?;
        }
    }
    Ok(invalid)
}

pub(super) fn scan(root: &Path, loader: &str, minecraft: &str) -> Result<Scan, String> {
    let report = scan_for_review(root, loader, minecraft)?;
    if report.scanned > 0 && report.excluded.len() == report.scanned {
        return Err("the pack contains no remaining server mods".into());
    }
    Ok(report)
}

pub(super) fn scan_for_review(root: &Path, loader: &str, minecraft: &str) -> Result<Scan, String> {
    let jars = inventory(root, minecraft, false)?;
    Ok(scan_inventory(&jars, None, loader, minecraft))
}

pub(super) fn scan_overlay(
    incoming: &Path,
    existing: &Path,
    loader: &str,
    minecraft: &str,
) -> Result<Scan, String> {
    let additions = inventory(incoming, minecraft, false)?;
    if additions.is_empty() {
        return Ok(scan_inventory(&additions, None, loader, minecraft));
    }
    let paths = additions.keys().cloned().collect();
    let mut jars = inventory(existing, minecraft, false)?;
    jars.extend(additions);
    Ok(scan_inventory(&jars, Some(&paths), loader, minecraft))
}

fn scan_inventory(
    jars: &Inventory,
    incoming: Option<&HashSet<String>>,
    loader: &str,
    minecraft: &str,
) -> Scan {
    let mutable = |path: &String| incoming.is_none_or(|paths| paths.contains(path));
    let mut report = Scan {
        scanned: incoming.map_or(jars.len(), HashSet::len),
        excluded: Vec::new(),
        warnings: Vec::new(),
    };
    // Reserve space for summaries. Libraries and cross-loader packs can
    // otherwise crowd out duplicate IDs or conflicting version pins.
    let mut warn = |text| {
        if report.warnings.len() < MAX_WARNINGS - 4 {
            report.warnings.push(text);
        }
    };
    let mut unverifiable = Vec::new();
    let mut other_loader = Vec::new();
    let mut versions = Vec::new();
    let mut bundles = Vec::new();
    let connector = jars.values().flatten().any(|m| m.ids.contains("connector"));
    let mut keep = HashSet::new();
    let mut candidates = BTreeMap::<&str, Vec<&str>>::new();
    let mut ids = HashSet::<&str>::new();
    let mut pending: Vec<&String> = Vec::new();
    // Existing mods always stay, including any labelled client-only.
    // Seed IDs first so a collision is attributed to the incoming JAR
    // regardless of the order of its filename.
    if let Some(paths) = incoming {
        for (path, info) in jars {
            if !paths.contains(path)
                && let Some(info) = info
            {
                ids.extend(info.ids.iter().map(String::as_str));
                pending.extend(&info.requires);
            }
        }
    }
    for (path, info) in jars {
        if !mutable(path) {
            continue;
        }
        let Some(info) = info.as_ref().filter(|m| !m.ids.is_empty()) else {
            unverifiable.push(path);
            continue;
        };
        if info.client_only && !info.bundled {
            for id in info.provides() {
                candidates.entry(id).or_default().push(path);
            }
            continue;
        }
        if info.client_only {
            bundles.push(path);
        } else if !supports(&info.loaders, loader, minecraft, connector) {
            other_loader.push(path);
        } else if info.minecraft_mismatch {
            versions.push(path);
        }
        let before = ids.len();
        ids.extend(info.ids.iter().map(String::as_str));
        if ids.len() - before != info.ids.len() {
            warn(format!("Check {path} for a duplicate mod ID."));
        }
        pending.extend(&info.requires);
    }
    // A kept mod can require a client-labelled mod which itself requires
    // another. Preserve the entire reachable chain, including aliases.
    while let Some(id) = pending.pop() {
        if let Some(paths) = candidates.remove(id.as_str()) {
            for path in paths {
                if keep.insert(path)
                    && let Some(info) = &jars[path]
                {
                    pending.extend(&info.requires);
                }
            }
        }
    }
    for (path, info) in jars {
        if !mutable(path) {
            continue;
        }
        if keep.contains(path.as_str()) {
            warn(format!("Kept {path} because another mod requires it."));
        } else if info.as_ref().is_some_and(|m| m.client_only && !m.bundled) {
            report.excluded.push(path.clone());
        }
    }
    if let Some(first) = versions.first() {
        let count = versions.len();
        let description = if count == 1 {
            format!("{first} omits Minecraft {minecraft} from its declared versions.")
        } else {
            format!(
                "{count} mod version declarations omit Minecraft {minecraft}, including {first}."
            )
        };
        report.warnings.push(format!(
            "{description} The loader checks compatibility at startup."
        ));
    }
    for (paths, reason) in [
        (other_loader, "other loader metadata"),
        (bundles, "bundled dependencies"),
        (unverifiable, "missing or unreadable mod metadata"),
    ] {
        if let Some(first) = paths.first() {
            let count = paths.len();
            let unit = if count == 1 { "JAR" } else { "JARs" };
            report
                .warnings
                .push(format!("Kept {count} {unit} with {reason} ({first})."));
        }
    }
    report
}

fn failed_client_id(log: &str) -> Option<String> {
    if log.len() > 512 * 1024 {
        return None;
    }
    let mut result = None;
    let mut lines = log.lines().peekable();
    while let Some(line) = lines.next() {
        let Some((prefix, detail)) = line.split_once(") has failed to load correctly") else {
            continue;
        };
        let id = mod_id(prefix.rsplit_once('(')?.1)?;
        let evidence = if detail.trim().is_empty() {
            lines.peek()?.trim()
        } else {
            detail.trim()
        };
        let evidence = evidence
            .strip_prefix("java.lang.RuntimeException: ")
            .unwrap_or(evidence);
        if !evidence.starts_with("Attempted to load class net/minecraft/client/")
            || !evidence.ends_with(" for invalid dist DEDICATED_SERVER")
            || result.as_ref().is_some_and(|prior| prior != &id)
        {
            return None;
        }
        result = Some(id);
    }
    result
}

/// Only for a fresh, isolated trial after its container has terminated.
pub(super) fn crash_candidate(root: &Path, log: &str) -> Option<String> {
    let failed = failed_client_id(log)?;
    let jars = inventory(root, "", true).ok()?;
    if jars.len() < 2 {
        return None;
    }
    let mut candidate = None;
    for (path, info) in &jars {
        let info = info.as_ref()?;
        if info.provides().any(|id| id == failed) {
            if candidate.is_some()
                || !info.ids.contains(&failed)
                || info.ids.len() != 1
                || info.bundled
                || !(info.client_only || info.client_mixin)
            {
                return None;
            }
            candidate = Some((path, info));
        }
    }
    let (path, info) = candidate?;
    if jars
        .values()
        .flatten()
        .any(|other| info.provides().any(|id| other.requires.contains(id)))
    {
        return None;
    }
    Some(path.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, io::Write, os::unix::fs::symlink};
    use zip::{ZipWriter, write::SimpleFileOptions};

    fn jar(root: &Path, file: &str, entries: &[(&str, &str)]) {
        fs::create_dir_all(root.join("mods")).unwrap();
        let mut writer = ZipWriter::new(File::create(root.join("mods").join(file)).unwrap());
        for &(path, text) in entries {
            writer
                .start_file(path, SimpleFileOptions::default())
                .unwrap();
            writer.write_all(text.as_bytes()).unwrap();
        }
        writer.finish().unwrap();
    }

    #[test]
    fn commented_jar_with_utf8_bom_is_checked_on_both_paths() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir(root.join("mods")).unwrap();
        let mut zip = ZipWriter::new(File::create(root.join("mods/client.jar")).unwrap());
        zip.set_comment("build 77").unwrap();
        zip.start_file("fabric.mod.json", SimpleFileOptions::default())
            .unwrap();
        zip.write_all("\u{feff}{\"id\":\"sample\",\"environment\":\"client\"}".as_bytes())
            .unwrap();
        zip.finish().unwrap();
        assert!(
            quarantine_invalid(root, "fabric", "1.21.1", None)
                .unwrap()
                .is_empty()
        );
        let report = scan_for_review(root, "fabric", "1.21.1").unwrap();
        assert_eq!(report.excluded, ["mods/client.jar"]);
    }

    #[test]
    fn overlay_keeps_existing_client_mods_and_dependencies_and_honours_replacements() {
        let base = tempfile::tempdir().unwrap();
        let incoming = tempfile::tempdir().unwrap();
        let client = (
            "fabric.mod.json",
            r#"{"id":"client","environment":"client"}"#,
        );
        let dependency = (
            "fabric.mod.json",
            r#"{"id":"helper","environment":"client"}"#,
        );
        jar(
            base.path(),
            "z.jar",
            &[(
                "fabric.mod.json",
                r#"{"id":"common","depends":{"helper":"*"}}"#,
            )],
        );
        jar(base.path(), "local.jar", &[client]);
        jar(
            incoming.path(),
            "a.jar",
            &[("fabric.mod.json", r#"{"id":"common"}"#)],
        );
        jar(incoming.path(), "helper.jar", &[dependency]);
        let scan = || scan_overlay(incoming.path(), base.path(), "fabric", "1.21.1").unwrap();
        let report = scan();
        assert_eq!(report.scanned, 2);
        assert!(report.excluded.is_empty());
        assert!(
            report
                .warnings
                .iter()
                .any(|w| w.contains("duplicate") && w.contains("mods/a.jar"))
        );
        jar(
            incoming.path(),
            "z.jar",
            &[("fabric.mod.json", r#"{"id":"replacement"}"#)],
        );
        let report = scan();
        assert_eq!(report.scanned, 3);
        assert_eq!(report.excluded, ["mods/helper.jar"]);
        assert!(report.warnings.is_empty());
        assert!(base.path().join("mods/local.jar").is_file());
    }

    #[test]
    fn quarantine_moves_only_unusable_uploads_and_retains_original_bytes() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let good = ("fabric.mod.json", r#"{"id":"ok"}"#);
        jar(root, "valid.jar", &[good]);
        jar(root, "plain.zip.jar", &[("screenshot.png", "picture")]);
        jar(root, "invalid.class.jar", &[good, ("Bad.class", "broken")]);
        jar(root, "malformed.jar", &[("fabric.mod.json", "{")]);
        jar(root, "escape.jar", &[good, ("../file", "no")]);
        jar(
            root,
            "different.jar",
            &[("META-INF/mods.toml", "[[mods]]\nmodId='other'")],
        );
        fs::write(root.join("mods/disguised.jar"), b"not a jar").unwrap();

        // A valid index and descriptor can coexist with a broken asset.
        let path = root.join("mods/corrupt.jar");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        for (name, body) in [good, ("asset", "original asset bytes")] {
            writer
                .start_file(
                    name,
                    SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored),
                )
                .unwrap();
            writer.write_all(body.as_bytes()).unwrap();
        }
        writer.finish().unwrap();
        let mut bytes = fs::read(&path).unwrap();
        let offset = bytes.windows(8).position(|s| s == b"original").unwrap();
        bytes[offset] ^= 1;
        fs::write(&path, &bytes).unwrap();

        let result = quarantine_invalid(root, "fabric", "1.21.1", None).unwrap();
        assert_eq!(
            result,
            [
                "mods/corrupt.jar",
                "mods/different.jar",
                "mods/disguised.jar",
                "mods/escape.jar",
                "mods/invalid.class.jar",
                "mods/malformed.jar",
                "mods/plain.zip.jar",
            ]
        );
        assert_eq!(
            fs::read(root.join("disabled-mods/corrupt.jar")).unwrap(),
            bytes
        );
        assert!(root.join("mods/valid.jar").exists());
        assert_eq!(scan(root, "fabric", "1.21.1").unwrap().scanned, 1);
    }

    #[test]
    fn allow_cross_loader_packs_and_read_existing_connector_without_changing_it() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let old = tempfile::tempdir().unwrap();
        let fabric = ("fabric.mod.json", r#"{"id":"fabricmod"}"#);
        let forge = ("META-INF/mods.toml", "[[mods]]\nmodId='forge'");
        jar(root, "cross.jar", &[fabric, forge]);
        jar(root, "fabric.jar", &[fabric]);
        jar(
            old.path(),
            "connector.jar",
            &[("META-INF/neoforge.mods.toml", "[[mods]]\nmodId='connector'")],
        );
        let connector = old.path().join("mods/connector.jar");
        let before = fs::read(&connector).unwrap();
        assert!(
            quarantine_invalid(root, "quilt", "1.21.1", None)
                .unwrap()
                .is_empty()
        );
        assert!(
            quarantine_invalid(root, "neoforge", "1.21.1", Some(old.path()))
                .unwrap()
                .is_empty()
        );
        assert_eq!(fs::read(connector).unwrap(), before);
        assert_eq!(
            quarantine_invalid(root, "neoforge", "1.20.1", None).unwrap(),
            ["mods/fabric.jar"]
        );
        assert!(root.join("mods/cross.jar").is_file());
    }

    #[test]
    fn quarantine_never_follows_links_or_reuses_an_existing_directory() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let old = tempfile::tempdir().unwrap();
        jar(root, "bad.jar", &[("wrong", "example")]);
        symlink(old.path(), root.join("disabled-mods")).unwrap();
        assert!(quarantine_invalid(root, "fabric", "1.21.1", None).is_err());
        assert!(root.join("mods/bad.jar").is_file());
        assert!(!old.path().join("bad.jar").exists());
        fs::remove_file(root.join("disabled-mods")).unwrap();
        symlink("bad.jar", root.join("mods/link.jar")).unwrap();
        assert!(quarantine_invalid(root, "fabric", "1.21.1", None).is_err());
        assert!(!root.join("disabled-mods").exists());
    }

    #[test]
    fn explicit_whole_jar_side_only() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        jar(
            root,
            "fabric.jar",
            &[("fabric.mod.json", r#"{"id":"fx","environment":"client"}"#)],
        );
        jar(
            root,
            "quilt.jar",
            &[(
                "quilt.mod.json",
                r#"{"quilt_loader":{"id":"ui"},"minecraft":{"environment":"client"}}"#,
            )],
        );
        jar(
            root,
            "forge.jar",
            &[(
                "META-INF/mods.toml",
                "clientSideOnly=true\n[[mods]]\nmodId='view'",
            )],
        );
        jar(
            root,
            "mixed.jar",
            &[
                ("fabric.mod.json", r#"{"id":"test","environment":"client"}"#),
                ("META-INF/mods.toml", "[[mods]]\nmodId='test'"),
            ],
        );
        jar(
            root,
            "common.jar",
            &[(
                "META-INF/neoforge.mods.toml",
                "[[mods]]\nmodId='common'\ndisplayTest='IGNORE_ALL_VERSION'\n[[dependencies.common]]\nmodId='fx'\nside='CLIENT'",
            )],
        );
        jar(
            root,
            "nested.jar",
            &[
                (
                    "fabric.mod.json",
                    r#"{"id":"container","environment":"client"}"#,
                ),
                ("META-INF/jars/other.jar", "nested"),
            ],
        );
        let result = scan(root, "fabric", "1.21.1").unwrap();
        assert_eq!(result.scanned, 6);
        assert_eq!(
            result.excluded,
            ["mods/fabric.jar", "mods/forge.jar", "mods/quilt.jar"]
        );
        assert!(root.join("mods/fabric.jar").is_file());
    }

    #[test]
    fn transitive_dependencies_and_aliases_protect_files() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        jar(
            root,
            "base.jar",
            &[(
                "fabric.mod.json",
                r#"{"id":"base","environment":"client","provides":["shared"]}"#,
            )],
        );
        assert!(scan(root, "fabric", "1.21.1").is_err());
        assert_eq!(
            scan_for_review(root, "fabric", "1.21.1").unwrap().excluded,
            ["mods/base.jar"]
        );
        jar(
            root,
            "mid.jar",
            &[(
                "fabric.mod.json",
                r#"{"id":"mid","environment":"client","depends":{"shared":"*"}}"#,
            )],
        );
        jar(
            root,
            "top.jar",
            &[(
                "fabric.mod.json",
                r#"{"id":"top","depends":{"mid":"*","minecraft":"1.19.4"}}"#,
            )],
        );
        jar(root, "other.jar", &[("fabric.mod.json", r#"{"id":"top"}"#)]);
        let report = scan(root, "fabric", "1.21.1").unwrap();
        assert!(report.excluded.is_empty());
        assert!(report.warnings.iter().any(|s| s.contains("duplicate")));
        assert!(report.warnings.iter().any(|s| s.contains("version")));
        assert!(incompatible("[1.20,1.21.1)", "1.21.1"));
        assert!(!incompatible("[1.20,)", "1.21.1"));
    }

    #[test]
    fn known_bad_mod_needs_unambiguous_id() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        jar(
            root,
            "renamed.jar",
            &[(
                "META-INF/neoforge.mods.toml",
                "[[mods]]\nmodId='euphoria_patcher'",
            )],
        );
        jar(
            root,
            "multi.jar",
            &[(
                "META-INF/neoforge.mods.toml",
                "[[mods]]\nmodId='euphoria_patcher'\n[[mods]]\nmodId='world'",
            )],
        );
        jar(root, "malformed.jar", &[("fabric.mod.json", "invalid")]);
        jar(
            root,
            "oversized.jar",
            &[("fabric.mod.json", &" ".repeat(MAX_MANIFEST as usize + 1))],
        );
        let result = scan(root, "neoforge", "1.21.1").unwrap();
        assert_eq!(result.excluded, ["mods/renamed.jar"]);
        assert_eq!(result.warnings.len(), 1);
        assert!(result.warnings[0].contains("2 JARs"));
        symlink("multi.jar", root.join("mods/link.jar")).unwrap();
        assert!(scan(root, "neoforge", "1.21.1").is_err());
    }

    #[test]
    fn library_metadata_never_crowds_out_actionable_warnings() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        for index in 0..20 {
            jar(
                root,
                &format!("library{index}.jar"),
                &[("library.class", "stub")],
            );
        }
        jar(
            root,
            "z1.jar",
            &[("META-INF/mods.toml", "[[mods]]\nmodId='shared'")],
        );
        jar(
            root,
            "z2.jar",
            &[("META-INF/mods.toml", "[[mods]]\nmodId='shared'")],
        );
        let report = scan(root, "neoforge", "1.20.4").unwrap();
        assert_eq!(report.warnings.len(), 2);
        assert!(report.warnings[0].contains("duplicate"));
        assert!(report.warnings[1].contains("20 JARs"));
        assert!(report.excluded.is_empty());
    }

    #[test]
    fn crash_attribution_requires_independent_evidence_and_no_dependents() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        jar(root, "helper.jar", &[("library.class", "stub")]);
        let log = " - Visual (visual) has failed to load correctly\n    java.lang.RuntimeException: Attempted to load class net/minecraft/client/multiplayer/ClientLevel for invalid dist DEDICATED_SERVER";
        let meta = ("META-INF/neoforge.mods.toml", "[[mods]]\nmodId='visual'");
        jar(root, "visual.jar", &[meta]);
        jar(
            root,
            "other.jar",
            &[("META-INF/neoforge.mods.toml", "[[mods]]\nmodId='world'")],
        );
        assert_eq!(crash_candidate(root, log), None);
        jar(
            root,
            "visual.jar",
            &[meta, ("visual.mixins.json", r#"{"client":["GuiMixin"]}"#)],
        );
        assert_eq!(
            crash_candidate(root, log).as_deref(),
            Some("mods/visual.jar")
        );
        jar(root, "helper.jar", &[("fabric.mod.json", "invalid")]);
        assert_eq!(crash_candidate(root, log), None);
        jar(root, "helper.jar", &[("library.class", "stub")]);
        assert_eq!(
            crash_candidate(
                root,
                "Attempted to load class net/minecraft/client/Gui for invalid dist DEDICATED_SERVER"
            ),
            None
        );
        assert_eq!(
            crash_candidate(root, &format!("{log}\n{}", log.replace("visual", "world"))),
            None
        );
        jar(
            root,
            "other.jar",
            &[(
                "META-INF/neoforge.mods.toml",
                "[[mods]]\nmodId='world'\n[[dependencies.world]]\nmodId='visual'\ntype='required'",
            )],
        );
        assert_eq!(crash_candidate(root, log), None);
    }
}

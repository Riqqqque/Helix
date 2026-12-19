//! Keep version selection and build resolution on the same publisher snapshot.
//! Explicit versions may opt into a preview. "latest" never does.
use super::*;
use std::collections::BTreeMap;

#[derive(Debug, Serialize)]
struct Build {
    version: String,
    loader: String,
    preview: bool,
}

pub(super) struct Catalog(Vec<Build>);

impl NativeManager {
    pub(super) fn loader_versions(&self, software: MinecraftSoftware) -> Result<Catalog, String> {
        match software {
            MinecraftSoftware::Forge => Ok(forge(&self.fetch_json(
                "https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json",
                &["files.minecraftforge.net"],
            )?)),
            MinecraftSoftware::NeoForge => Ok(neoforge(&self.fetch_json(
                "https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge",
                &["maven.neoforged.net"],
            )?)),
            _ => Err("Unsupported loader catalog.".to_owned()),
        }
    }
}

impl Catalog {
    pub(super) fn resolve(&self, requested: &str) -> Result<(&str, &str), String> {
        let build = if requested.eq_ignore_ascii_case("latest") {
            self.0.iter().find(|build| !build.preview)
        } else {
            self.0.iter().find(|build| build.version == requested)
        };
        build
            .map(|build| (build.version.as_str(), build.loader.as_str()))
            .ok_or_else(|| {
                "No matching published loader build. Choose a specific supported Minecraft version."
                    .into()
            })
    }

    pub(super) fn response(&self, software: MinecraftSoftware) -> Result<Value, String> {
        let (latest, _) = self.resolve("latest")?;
        Ok(json!({
            "schema_version": 1,
            "software": software,
            "allows_latest": true,
            "latest_version": latest,
            "versions": self.0.iter().map(|build| &build.version).collect::<Vec<_>>(),
            "loader_builds": self.0,
        }))
    }
}

fn component(value: &str) -> Option<u32> {
    if (value.len() > 1 && value.starts_with('0')) || !value.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    value.parse().ok()
}

pub(super) fn release_version(game: &str) -> bool {
    let mut parts = game.split('.');
    let Some(major) = parts.next().and_then(component) else {
        return false;
    };
    matches!(major, 1 | 26..=99)
        && parts.next().and_then(component).is_some_and(|n| n > 0)
        && parts
            .next()
            .is_none_or(|p| component(p).is_some_and(|n| n > 0))
        && parts.next().is_none()
}

type Builds = BTreeMap<Vec<u32>, Build>;

fn sorted(builds: Builds) -> Catalog {
    Catalog(
        builds
            .into_values()
            .rev()
            .take(MAX_MINECRAFT_VERSION_CATALOG)
            .collect(),
    )
}

fn forge(value: &Value) -> Catalog {
    let mut builds = Builds::new();
    for (key, raw) in value
        .get("promos")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
    {
        let Some((game, promotion @ ("recommended" | "latest"))) = key.rsplit_once('-') else {
            continue;
        };
        let Some(loader) = raw.as_str() else { continue };
        if !release_version(game)
            || !loader.split('.').all(|part| component(part).is_some())
            || !loader.contains('.')
            || validate_version(loader).is_err()
        {
            continue;
        }
        let parts = numeric_version_parts(game);
        if parts.as_slice() < [1, 12].as_slice() {
            continue;
        }
        let preview = promotion != "recommended";
        if !preview || !builds.contains_key(&parts) {
            builds.insert(
                parts,
                Build {
                    version: game.into(),
                    loader: loader.into(),
                    preview,
                },
            );
        }
    }
    sorted(builds)
}

// NeoForge 21.1.265 targets 1.21.1. Starting with 26.1 the complete game
// version precedes the build, including a zero when Minecraft omits the patch.
fn neo_version(loader: &str) -> Option<(Vec<u32>, u32, bool)> {
    if loader.len() > 64 {
        return None;
    }
    let numeric = loader.strip_suffix("-beta").unwrap_or(loader);
    let mut parts = numeric.split('.');
    let first = component(parts.next()?)?;
    let second = component(parts.next()?)?;
    let (major, minor, patch) = match first {
        20 if second >= 2 => (1, first, second),
        21 => (1, first, second),
        26..=99 if second > 0 => (first, second, component(parts.next()?)?),
        _ => return None,
    };
    let build = component(parts.next()?)?;
    if parts.next().is_some() {
        return None;
    }
    let game = if patch == 0 {
        vec![major, minor]
    } else {
        vec![major, minor, patch]
    };
    Some((game, build, numeric != loader))
}

pub(super) fn check_neoforge_pin(game: &str, loader: &str) -> Result<(), String> {
    // 1.20.1 used Forge-style coordinates, retained for pack recovery.
    if game == "1.20.1" && (loader.starts_with("47.") || loader.starts_with("1.20.1-47.")) {
        return Ok(());
    }
    if release_version(game)
        && neo_version(loader).is_some_and(|(parts, _, _)| parts == numeric_version_parts(game))
    {
        return Ok(());
    }
    Err(format!(
        "NeoForge {loader} does not target Minecraft {game}. Check the pack's exact loader version."
    ))
}

fn neoforge(value: &Value) -> Catalog {
    let mut builds = BTreeMap::new();
    for loader in value
        .get("versions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        let Some((parts, number, preview)) = neo_version(loader) else {
            continue;
        };
        let candidate = (!preview, number, loader);
        let best = builds.entry(parts).or_insert(candidate);
        if candidate > *best {
            *best = candidate;
        }
    }
    let rows = builds
        .into_iter()
        .rev()
        .take(MAX_MINECRAFT_VERSION_CATALOG)
        .map(|(parts, (stable, _, loader))| Build {
            version: parts
                .iter()
                .map(u32::to_string)
                .collect::<Vec<_>>()
                .join("."),
            loader: loader.to_owned(),
            preview: !stable,
        })
        .collect();
    Catalog(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dashboard_neoforge_name_and_existing_manifests_round_trip() {
        for name in ["neoforge", "neo_forge"] {
            let value: MinecraftSoftware = serde_json::from_value(json!(name)).unwrap();
            assert_eq!(value, MinecraftSoftware::NeoForge);
            assert_eq!(json!(value), "neo_forge");
        }
    }

    #[test]
    fn forge_includes_year_releases_but_keeps_recommended_default() {
        let c = forge(&json!({"promos":{
            "1.7.10-latest":"10.13.4.1614","1.21.11-recommended":"61.2.6",
            "26.3-latest":"66.1.14","26.3-recommended":"66.1.13",
            "26.4.1-latest":"68.0.1", "26.4-rc-2-latest":"67.0.5", "26.5-latest":"../bad"
        }}));
        assert_eq!(c.resolve("latest").unwrap(), ("26.3", "66.1.13"));
        assert_eq!(c.resolve("26.4.1").unwrap(), ("26.4.1", "68.0.1"));
        assert_eq!(c.0.len(), 3);
        assert!(c.resolve("1.7.10").is_err());
    }

    #[test]
    fn neoforge_matches_patch_and_orders_beta_builds_numerically() {
        let c = neoforge(&json!({"versions":[
            "21.0.8","21.1.265","26.3.0.119","26.4.0.34-beta","26.4.1.10-beta",
            "26.4.1.3-beta","26.3.0.125-beta","0.25w14craftmine.5-beta","26.4.1","26.04.2.0",
            "26.4.0.4-rc","26.4.1.99-beta/../../","26.4.1.1.2","21.1.999-snapshot"
        ]}));
        assert_eq!(c.resolve("latest").unwrap(), ("26.3", "26.3.0.119"));
        assert_eq!(c.resolve("26.4.1").unwrap(), ("26.4.1", "26.4.1.10-beta"));
        assert_eq!(c.resolve("26.4").unwrap(), ("26.4", "26.4.0.34-beta"));
        assert_eq!(c.resolve("1.21.1").unwrap(), ("1.21.1", "21.1.265"));
        assert_eq!(c.resolve("1.21").unwrap(), ("1.21", "21.0.8"));
        assert!(c.resolve("1.26.4").is_err());
        assert_eq!(c.0.len(), 5);
        let response = c.response(MinecraftSoftware::NeoForge).unwrap();
        assert_eq!(response["latest_version"], "26.3");
        assert_eq!(response["loader_builds"][0]["preview"], true);
        assert!(check_neoforge_pin("26.4.1", "26.4.1.3-beta").is_ok());
        assert!(check_neoforge_pin("26.4", "26.4.1.3-beta").is_err());
        assert!(check_neoforge_pin("1.20.1", "47.1.106").is_ok());
        let only_beta = neoforge(&json!({"versions":["26.4.1.0-beta"]}));
        assert!(only_beta.resolve("latest").is_err());
    }
}

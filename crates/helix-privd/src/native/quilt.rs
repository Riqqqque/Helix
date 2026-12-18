//! Quilt publishes a Maven classpath, not a Fabric-style executable server URL.
//! Keep Mojang's checked server.jar and the pinned launch files under libraries/
//! so exact repair, modpack updates and rollback use the existing loader layout.
use super::*;

const LAUNCHER: &str = "org.quiltmc.loader.impl.launch.server.QuiltServerLauncher";
const QUILT: &str = "https://maven.quiltmc.org/repository/release/";
const FABRIC: &str = "https://maven.fabricmc.net/";
const DIR: &str = "libraries/helix-quilt";

fn stable_loader(catalog: &Value) -> Result<String, String> {
    // Quilt's catalog can be unsorted and omit the stable field.
    catalog
        .as_array()
        .into_iter()
        .flatten()
        .filter(|entry| entry.pointer("/loader/stable") != Some(&Value::Bool(false)))
        .filter_map(|entry| entry.pointer("/loader/version")?.as_str())
        .filter_map(|version| semver::Version::parse(version).ok())
        .filter(|version| version.pre.is_empty())
        .max()
        .map(|version| version.to_string())
        .ok_or_else(|| "Quilt has no stable loader for this game version.".into())
}

fn libraries(profile: &Value, game: &str, loader: &str) -> Result<Vec<String>, String> {
    let bad = "Quilt returned an unsupported or inconsistent server profile.";
    if profile["inheritsFrom"] != game || profile["launcherMainClass"] != LAUNCHER {
        return Err(bad.into());
    }
    let entries = profile["libraries"]
        .as_array()
        .filter(|v| !v.is_empty() && v.len() <= 48)
        .ok_or(bad)?;
    let mut seen = HashSet::new();
    let mut found = false;
    let mut urls = Vec::new();
    for entry in entries {
        let base = entry["url"].as_str().ok_or(bad)?;
        let coordinate = entry["name"].as_str().ok_or(bad)?;
        let parts = coordinate.split(':').collect::<Vec<_>>();
        let [group, artifact, version] = parts.as_slice() else {
            return Err(bad.into());
        };
        if !matches!(base, QUILT | FABRIC)
            || parts
                .iter()
                .any(|s| validate_version(s).is_err() || s.contains("..") || s.starts_with('.'))
            || !seen.insert((*group, *artifact))
        {
            return Err(bad.into());
        }
        if *group == "org.quiltmc" && *artifact == "quilt-loader" {
            if *version != loader || base != QUILT {
                return Err(bad.into());
            }
            found = true;
        }
        urls.push(format!(
            "{base}{}/{artifact}/{version}/{artifact}-{version}.jar",
            group.replace('.', "/")
        ));
    }
    if !found {
        return Err(bad.into());
    }
    Ok(urls)
}

fn build_pin(loader: &str, urls: &[String]) -> String {
    let digest = Sha256::digest(urls.join("\n").as_bytes());
    let mut pin = format!("loader-{loader}_profile-");
    for byte in digest {
        let _ = write!(pin, "{byte:02x}");
    }
    pin
}

impl NativeManager {
    pub(super) fn resolve_quilt(&self, requested: &str) -> Result<Artifact, String> {
        let game = resolve_requested_version(requested, &self.quilt_published_versions()?)?;
        let loaders = self.fetch_json(
            &format!("https://meta.quiltmc.org/v3/versions/loader/{game}"),
            &["meta.quiltmc.org"],
        )?;
        self.resolve_pinned_quilt(&game, &stable_loader(&loaders)?)
    }

    fn quilt_libraries(&self, game: &str, loader: &str) -> Result<Vec<String>, String> {
        for value in [game, loader] {
            validate_version(value)?;
            if !value.starts_with(|c: char| c.is_ascii_digit()) || value.contains("..") {
                return Err("Specify exact Quilt and Minecraft versions.".into());
            }
        }
        let profile = self.fetch_json(
            &format!("https://meta.quiltmc.org/v3/versions/loader/{game}/{loader}/server/json"),
            &["meta.quiltmc.org"],
        )?;
        libraries(&profile, game, loader)
    }

    pub(super) fn resolve_pinned_quilt(
        &self,
        game: &str,
        loader: &str,
    ) -> Result<Artifact, String> {
        let urls = self.quilt_libraries(game, loader)?;
        let vanilla = self.resolve_vanilla(game)?;
        Ok(Artifact {
            software: MinecraftSoftware::Quilt,
            build: build_pin(loader, &urls),
            install_server: true,
            ..vanilla
        })
    }

    pub(super) fn install_quilt(
        &self,
        artifact: &Artifact,
        stage: &Path,
        uid: u32,
    ) -> Result<String, String> {
        let (loader, _) = artifact
            .build
            .strip_prefix("loader-")
            .and_then(|s| s.rsplit_once("_profile-"))
            .ok_or("Missing Quilt server profile pin.")?;
        let urls = self.quilt_libraries(&artifact.version, loader)?;
        if build_pin(loader, &urls) != artifact.build {
            return Err(
                "The Quilt server dependencies changed since this profile was selected.".into(),
            );
        }
        let root = stage.join("libraries");
        let dir = stage.join(DIR);
        fs::create_dir(&root)
            .or_else(|err| {
                if err.kind() == std::io::ErrorKind::AlreadyExists
                    && fs::symlink_metadata(&root)?.is_dir()
                {
                    Ok(())
                } else {
                    Err(err)
                }
            })
            .and_then(|()| fs::create_dir(&dir))
            .map_err(|_| "Cannot reserve a private directory for Quilt libraries.")?;
        let deadline = Instant::now() + Duration::from_secs(10 * 60);
        let mut classpath = Vec::new();
        for (index, url) in urls.iter().enumerate() {
            if Instant::now() >= deadline {
                return Err("Quilt library downloads timed out.".into());
            }
            let checksum = dir.join("expected.sha256");
            self.curl_no_redirect(&format!("{url}.sha256"), &checksum, 128, 20)?;
            let expected = fs::read_to_string(&checksum).map_err(|_| "Missing Quilt checksum.")?;
            fs::remove_file(checksum).map_err(|_| "Cannot finish checking Quilt dependencies.")?;
            if !valid_hex(expected.trim(), 64) {
                return Err("Invalid Quilt library checksum.".into());
            }
            let path = format!("{DIR}/{index}.jar");
            let jar = stage.join(&path);
            self.curl_no_redirect(url, &jar, 32 * 1024 * 1024, 60)?;
            if !file_sha256(&jar)?.eq_ignore_ascii_case(expected.trim()) {
                return Err("A Quilt dependency failed its SHA-256 check.".into());
            }
            classpath.push(path);
        }
        // Only broker-generated relative paths and a fixed entry point reach Java.
        let args = format!(
            "-Dloader.gameJarPath=server.jar\n-cp\n{}\n{LAUNCHER}\n",
            classpath.join(":")
        );
        write_new_file(&dir.join("unix_args.txt"), args.as_bytes(), 0o640)?;
        self.chown_instance(&root, uid)?;
        Ok(format!("{DIR}/unix_args.txt"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_catalog_order_and_prereleases() {
        let versions = json!([{"loader":{"version":"0.30.0-beta.1"}},{"loader":{"version":"0.9.2"}},{"loader":{"version":"0.26.4"}},{"loader":{"version":"0.31.0","stable":false}}]);
        assert_eq!(stable_loader(&versions).unwrap(), "0.26.4");
    }

    #[test]
    fn classpath_pins_loader_game_repositories_and_coordinates() {
        let mut profile = json!({"inheritsFrom":"1.21.1","launcherMainClass":LAUNCHER,"libraries":[
            {"name":"org.quiltmc:quilt-loader:0.26.4","url":QUILT},
            {"name":"net.fabricmc:sponge-mixin:0.15.3+mixin.0.8.7","url":FABRIC}
        ]});
        let urls = libraries(&profile, "1.21.1", "0.26.4").unwrap();
        assert_eq!(
            urls[0],
            format!("{QUILT}org/quiltmc/quilt-loader/0.26.4/quilt-loader-0.26.4.jar")
        );
        assert_ne!(build_pin("0.26.4", &urls), build_pin("0.26.4", &urls[..1]));
        assert!(libraries(&profile, "1.21.2", "0.26.4").is_err());
        assert!(libraries(&profile, "1.21.1", "0.26.5").is_err());
        profile["libraries"][1]["url"] = json!("https://example.invalid/");
        assert!(libraries(&profile, "1.21.1", "0.26.4").is_err());
        profile["libraries"][1] = json!({"name":"net.fabricmc:../escape:0","url":FABRIC});
        assert!(libraries(&profile, "1.21.1", "0.26.4").is_err());
    }
}

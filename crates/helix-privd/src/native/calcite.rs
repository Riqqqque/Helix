//! Calcite from calcitemc.com. The release tag and multi-architecture image
//! index must match the same upstream build when the pin changes.
use super::*;

pub(super) const VERSION: &str = "26.4";
const RELEASE: &str = "nightly-2026-12-14";
pub(super) const IMAGE: &str = "ghcr.io/ellipog/calcite@sha256:b5e69e5d5fe835ec611e83cb6df6887071b084fa5193575c27edf41547af9412";
pub(super) const CHANGE_UNAVAILABLE: &str =
    "Calcite is pinned to its verified nightly. Create a separate server to try another build.";

pub(super) fn image_digest() -> Result<&'static str, String> {
    IMAGE
        .strip_prefix("ghcr.io/ellipog/calcite@sha256:")
        .filter(|digest| valid_hex(digest, 64))
        .ok_or_else(|| "The pinned Calcite image descriptor is invalid.".to_owned())
}

pub(super) fn resolve(requested: &str) -> Result<Artifact, String> {
    if !requested.eq_ignore_ascii_case("latest") && requested != VERSION {
        return Err(format!(
            "This Calcite release requires Minecraft {VERSION}."
        ));
    }
    if !matches!(std::env::consts::ARCH, "x86_64" | "aarch64") {
        return Err("Calcite supports Linux x86-64 and ARM64 hosts.".to_owned());
    }
    Ok(Artifact {
        software: MinecraftSoftware::Calcite,
        version: VERSION.to_owned(),
        build: RELEASE.to_owned(),
        java_version: 0,
        url: format!("https://github.com/ellipog/calcite/releases/tag/{RELEASE}"),
        local_source: None,
        expected_hash: None,
        install_server: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_other_builds_and_untrusted_sources() {
        assert!(resolve("26.3").is_err());
        assert!(resolve("nightly").is_err());
        assert!(resolve("https://example.invalid/server").is_err());
    }

    #[test]
    #[cfg(any(target_arch = "x86_64", target_arch = "aarch64"))]
    fn latest_uses_the_pinned_official_calx_image() {
        let artifact = resolve("latest").unwrap();
        assert_eq!(artifact.version, VERSION);
        assert_eq!(artifact.build, RELEASE);
        assert_eq!(artifact.url, resolve(VERSION).unwrap().url);
        assert_eq!(
            artifact.url,
            "https://github.com/ellipog/calcite/releases/tag/nightly-2026-12-14"
        );
        assert_eq!(artifact.java_version, 0);
        assert!(!artifact.install_server);
        assert_eq!(serde_json::to_value(artifact.software).unwrap(), "calcite");
        assert_eq!(image_digest().unwrap().len(), 64);
    }
}

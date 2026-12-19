//! Calcite from calcitemc.com. The release tag and multi-architecture image
//! index must match the same upstream build when the pin changes.
use super::*;

pub(super) const VERSION: &str = "26.4";
const RELEASE: &str = "nightly-2026-12-17";
const IMAGE: &str = "ghcr.io/ellipog/calcite@sha256:4f4d81e7a79504e208f10ad4bf14a90d030b62d9b3a858ef8f3894e9a2f94e37";
pub(super) const CHANGE_UNAVAILABLE: &str =
    "Calcite is pinned to its verified nightly. Create a separate server to try another build.";

// The standard amd64 build requires x86-64-v3. Both digests were checked
// against upstream revision fb7e603977f859dc2e63e9d4616f14285d090b24.
#[cfg(target_arch = "x86_64")]
const LEGACY: &str = "ghcr.io/ellipog/calcite@sha256:026b0f7a7b4710c8cce160e72118e69fc4c81a591860a024b82d51c2a1a412b6";

pub(super) fn image() -> &'static str {
    #[cfg(target_arch = "x86_64")]
    if !(is_x86_feature_detected!("avx2")
        && is_x86_feature_detected!("bmi1")
        && is_x86_feature_detected!("bmi2")
        && is_x86_feature_detected!("f16c")
        && is_x86_feature_detected!("fma")
        && is_x86_feature_detected!("lzcnt")
        && is_x86_feature_detected!("movbe")
        && is_x86_feature_detected!("popcnt")
        && is_x86_feature_detected!("sse4.2")
        && is_x86_feature_detected!("cmpxchg16b"))
    {
        return LEGACY;
    }
    IMAGE
}

pub(super) fn image_digest() -> Result<&'static str, String> {
    image()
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
            "https://github.com/ellipog/calcite/releases/tag/nightly-2026-12-17"
        );
        assert_eq!(artifact.java_version, 0);
        assert!(!artifact.install_server);
        assert_eq!(serde_json::to_value(artifact.software).unwrap(), "calcite");
        assert_eq!(image_digest().unwrap().len(), 64);
    }
}

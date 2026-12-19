import { render } from "preact-render-to-string";
import { describe, expect, it } from "vitest";
import { HelixPreflight, preflightBlocker, type HelixRelease } from "./helix-preflight";

const release: HelixRelease = {
  currentVersion: "1.20.0", latestVersion: "1.21.0", latestTag: "v1.21.0",
  requiredConfirmation: "UPDATE HELIX", composeDetected: true, available: true,
  updateAvailable: true, reasonCode: "github_release_ready", reason: "",
  gitPullUsed: false, releaseUrl: null, releaseNotes: "<script>bad()</script>",
  rollbackClaimed: true, automaticReboot: false,
};

describe("Helix update preflight", () => {
  it("shows the exact versions, workload impact and limits of rollback", () => {
    expect(preflightBlocker(release, release, false)).toBeNull();
    const html = render(<HelixPreflight release={release} blocked={null} />);
    expect(html).toContain("1.20.0");
    expect(html).toContain("1.21.0");
    expect(html).toContain("1 GiB");
    expect(html).toContain("Helix terminals");
    expect(html).toContain("Restoring the database is manual");
    expect(html).toContain("helix-finalize-update");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<button");
  });
  it.each([
    { latestTag: null }, { latestVersion: null }, { latestTag: "v1.22.0" },
    { currentVersion: "1.19.0" }, { available: false }, { updateAvailable: false },
    { composeDetected: false }, { requiredConfirmation: "different" },
  ])("blocks stale or unavailable releases %j", (change) => {
    expect(preflightBlocker(release, { ...release, ...change }, false)).toMatch(/check GitHub/u);
  });
  it("blocks active or paused file transfers", () => {
    const blocked = preflightBlocker(release, release, true);
    const html = render(<HelixPreflight release={release} blocked={blocked} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("upload is active");
  });
});

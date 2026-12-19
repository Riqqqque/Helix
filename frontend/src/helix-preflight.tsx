import { Icon } from "./icons";
import type { SystemPackageInventory } from "./package-api";
import "./helix-preflight.css";

export type HelixRelease = SystemPackageInventory["helixSelfUpdate"];

export function preflightBlocker(
  selected: HelixRelease,
  live: HelixRelease,
  transferring: boolean,
): string | null {
  if (
    !live.available || !live.updateAvailable || !live.composeDetected ||
    !live.latestTag || !live.latestVersion ||
    selected.latestTag !== live.latestTag ||
    selected.latestVersion !== live.latestVersion ||
    selected.currentVersion !== live.currentVersion ||
    selected.requiredConfirmation !== live.requiredConfirmation
  ) {
    return "Release information changed or is incomplete. Close this dialog and check GitHub again.";
  }
  if (transferring) {
    return "An upload is active in this tab. Finish or cancel it before updating.";
  }
  return null;
}

export const checkFinalizer =
  "Check the installed version and helix-finalize-update service log on the host before retrying.";

export function HelixPreflight({ release, blocked }: { release: HelixRelease; blocked: string | null }) {
  return <section class="helix-preflight" aria-label="Update plan">
    <div class="helix-preflight__versions">
      <div><span>Installed</span><strong>{release.currentVersion}</strong></div>
      <div><span>GitHub release</span><strong>{release.latestVersion ?? release.latestTag ?? "Unknown"}</strong></div>
      <div><span>Compose project</span><strong>{release.composeDetected ? "Detected" : "Missing"}</strong></div>
    </div>
    {blocked && <div class="package-safety-note package-safety-note--warning" role="alert">
      <Icon name="warning" size={17} /><div><strong>{blocked}</strong></div>
    </div>}
    <div>
      <strong>Save work in every tab</strong>
      <p>Wait for Home to sync and finish uploads, backups and server changes. Save open files and terminal work. The dashboard, gateway, broker and active Helix terminals restart. Linux and game servers stay running.</p>
    </div>
    <div>
      <strong>Before installation</strong>
      <p>Helix rechecks the release, requires 1 GiB free in update storage and verifies the source checksum. If the dashboard database snapshot fails, installation stops.</p>
    </div>
    <div>
      <strong>Recovery plan</strong>
      <p>If activation or health checks fail, Helix tries to restore the previous images and binaries. Restoring the database is manual. The snapshot excludes game worlds. Keep a separate verified backup.</p>
      <p>{checkFinalizer}</p>
    </div>
    {release.releaseNotes && <details>
      <summary>Release notes</summary>
      <p>{release.releaseNotes}</p>
    </details>}
  </section>;
}

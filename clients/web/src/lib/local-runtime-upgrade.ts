import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";

import type { ReleaseChannelEnum } from "@/generated/api/types.gen";
import { getLocalSetting, setLocalSetting } from "@/utils/local-settings";
import { compareParsed, parseSemver } from "@/utils/semver";

export const RUNTIME_RELEASES_REFETCH_INTERVAL_MS = 20 * 60 * 1000;

/**
 * GitHub repository whose releases local assistants update to. `vellum
 * upgrade` installs from the same repository by default
 * (`cli/src/lib/local-runtime-releases.ts`).
 */
export const RUNTIME_RELEASES_REPO = "hazy-dreams/vellum-assistant";

const DISMISSED_KEY_PREFIX = "vellum:runtimeUpgradeDismissed";
const LEGACY_LOCAL_DISMISSED_KEY_PREFIX = "vellum:localRuntimeUpgradeDismissed";

const LatestReleaseSchema = z.object({ tag_name: z.string() });

/**
 * Tag of the repository's latest release, the one `vellum upgrade` installs
 * when given no version. Null when the repository has no release yet.
 */
export async function fetchLatestRuntimeReleaseTag(): Promise<string | null> {
  const response = await fetch(
    `https://api.github.com/repos/${RUNTIME_RELEASES_REPO}/releases/latest`,
    { headers: { Accept: "application/vnd.github+json" } },
  );
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(
      `Could not look up the latest release (HTTP ${response.status}).`,
    );
  }
  const parsed = LatestReleaseSchema.safeParse(await response.json());
  if (!parsed.success) {
    throw new Error("The latest release has no tag.");
  }
  return parsed.data.tag_name;
}

export const latestRuntimeReleaseQueryOptions = () =>
  queryOptions({
    queryKey: ["runtime-releases", RUNTIME_RELEASES_REPO, "latest"],
    queryFn: fetchLatestRuntimeReleaseTag,
  });

export function isRuntimeUpgradeAvailable(
  currentVersion: string | null | undefined,
  targetVersion: string | null | undefined,
): boolean {
  if (!currentVersion || !targetVersion) {
    return false;
  }
  const target = parseSemver(targetVersion);
  const current = parseSemver(currentVersion);
  if (!target || !current) {
    return targetVersion !== currentVersion;
  }
  return compareParsed(target, current) > 0;
}

export function getVisibleReleaseChannel(
  releaseChannel: ReleaseChannelEnum | undefined,
  previewChannelEnabled: boolean,
): ReleaseChannelEnum {
  return previewChannelEnabled && releaseChannel === "preview"
    ? "preview"
    : "stable";
}

function dismissedKey(
  prefix: string,
  assistantId: string,
  targetVersion: string,
): string {
  return `${prefix}:${assistantId}:${targetVersion}`;
}

export function isRuntimeUpgradeDismissed(
  assistantId: string,
  targetVersion: string,
): boolean {
  return (
    getLocalSetting(
      dismissedKey(DISMISSED_KEY_PREFIX, assistantId, targetVersion),
      "",
    ) === "true" ||
    getLocalSetting(
      dismissedKey(
        LEGACY_LOCAL_DISMISSED_KEY_PREFIX,
        assistantId,
        targetVersion,
      ),
      "",
    ) === "true"
  );
}

export function dismissRuntimeUpgrade(
  assistantId: string,
  targetVersion: string,
): void {
  setLocalSetting(
    dismissedKey(DISMISSED_KEY_PREFIX, assistantId, targetVersion),
    "true",
  );
}

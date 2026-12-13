import { existsSync } from "node:fs";
import path from "node:path";

export function resolvePrivateCliEntry(value: string | undefined): string {
  // "bundled": pack builds the repo CLI into the app (see private-candidate.ts).
  if (value === "bundled") {
    return value;
  }
  if (!value || !path.isAbsolute(value) || !existsSync(value)) {
    throw new Error(
      'VELLUM_PRIVATE_CLI_ENTRY must name an existing absolute CLI entry or be "bundled"; public fallback is disabled.',
    );
  }
  return value;
}

/**
 * Update feed baked into the app. Empty (the default) leaves the updater off.
 * A feed is an https directory URL holding `<environment>-mac.yml` and the zip
 * it names, for example a GitHub repository's
 * `https://github.com/<owner>/<repo>/releases/latest/download/`.
 */
export function resolveUpdateFeedUrl(value: string | undefined): string {
  if (!value) return "";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("VELLUM_UPDATE_FEED_URL must be an absolute URL.");
  }
  if (
    url.protocol !== "https:" ||
    !url.pathname.endsWith("/") ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "VELLUM_UPDATE_FEED_URL must be an https directory URL ending in / with no query or fragment.",
    );
  }
  return url.href;
}

import path from "node:path";

// Private builds never select the public CLI or manage shared installation state.
// The CLI is a runtime on this Mac (an absolute path baked at build time) or,
// for a Mac that only connects to an assistant elsewhere, ships in the app.
declare const __VELLUM_PRIVATE_CLI_ENTRY__: string;
export const BUNDLED_CLI = "bundled";

export function privateCliEntryAt(
  baked: string,
  resourcesPath: string,
): string {
  return baked === BUNDLED_CLI
    ? path.join(resourcesPath, "cli", "vellum.js")
    : baked;
}

export const PRIVATE_CANDIDATE = true;
export const PRIVATE_CLI_ENTRY = privateCliEntryAt(
  typeof __VELLUM_PRIVATE_CLI_ENTRY__ === "string"
    ? __VELLUM_PRIVATE_CLI_ENTRY__
    : "",
  process.resourcesPath ?? "",
);

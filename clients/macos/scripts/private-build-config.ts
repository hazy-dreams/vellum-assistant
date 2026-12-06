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

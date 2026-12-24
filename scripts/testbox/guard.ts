/**
 * Refuses to run tests on a machine where an assistant lives. Every package's
 * bunfig.toml preloads this file first, and shells the assistant starts load it
 * from any folder of this repo.
 *
 * Clearing variables or changing HOME doesn't move the assistant out of reach,
 * so it always checks the user's real home folder. There is no override.
 */

import { existsSync } from "node:fs";
import { join, relative } from "node:path";

import { findLocalAssistant, realHome } from "./local-assistant";

const BOX_MARKER = "/etc/vellum-testbox";

if (!existsSync(BOX_MARKER)) {
  const lockfile = findLocalAssistant(realHome(), process.env);
  if (lockfile) {
    const repo = join(import.meta.dirname, "..", "..");
    const cwd = relative(repo, process.cwd());
    const target =
      cwd && !cwd.startsWith("..") ? `${cwd} <file>` : "<package> <file>";
    console.error(
      [
        "",
        "Refusing to run tests: an assistant lives on this machine, so a test could delete its files or stop it.",
        `Found: ${lockfile}`,
        "Run them in the test box instead, from the top of the repo:",
        "",
        "  scripts/testbox/testbox setup    # the first time",
        `  scripts/testbox/testbox test ${target}`,
        "",
        "See scripts/testbox/README.md.",
        "",
      ].join("\n"),
    );
    process.exit(1);
  }
}

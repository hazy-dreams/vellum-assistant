/**
 * Runs the assistant's shell commands under a macOS sandbox that can't take the
 * assistant itself down.
 *
 * The assistant and its commands are the same user, so a mistaken `kill` or
 * `rm` otherwise reaches the live process and database. macOS enforces this for
 * the command and everything it starts, whatever the command says. If
 * `sandbox-exec` is ever missing, the spawn fails and nothing runs.
 */
import { realpathSync } from "node:fs";
import { dirname } from "node:path";

import type { ShellInvocation } from "@vellumai/environments/shell";

import { getDbPath } from "../../util/platform.js";

/**
 * `same-sandbox` covers only what this command started. The unlink rule stops a
 * folder above the database from being moved, which would take it along.
 * `ps` runs as root, which a sandbox refuses to start, and only reads.
 */
const PROFILE = `(version 1)
(allow default)
(deny signal)
(allow signal (target self))
(allow signal (target same-sandbox))
(deny file-write* (subpath (param "DB_DIR")))
(deny file-write-unlink (path-ancestors (param "DB_DIR")))
(allow process-exec (literal "/bin/ps") (with no-sandbox))`;

/** Tells the `vellum` CLI, which must not start an assistant in here. */
const GUARD_MARKER = "VELLUM_SHELL_GUARD=1";

export function guardShellInvocation(
  { command, args }: ShellInvocation,
  hostPlatform: NodeJS.Platform = process.platform,
): ShellInvocation {
  if (hostPlatform !== "darwin") {
    return { command, args };
  }
  // The sandbox matches real paths, so a symlinked one would protect nothing.
  const dbDir = realpathSync(dirname(getDbPath()));
  return {
    command: "/usr/bin/sandbox-exec",
    args: [
      "-D",
      `DB_DIR=${dbDir}`,
      "-p",
      PROFILE,
      "/usr/bin/env",
      GUARD_MARKER,
      command,
      ...args,
    ],
  };
}

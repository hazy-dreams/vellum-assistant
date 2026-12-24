/**
 * Runs the assistant's shell commands under a macOS sandbox that can't take the
 * assistant itself down.
 *
 * The assistant and its commands are the same user, so a mistaken `kill` or
 * `rm` otherwise reaches the live process and its data. macOS enforces this for
 * the command and everything it starts, whatever the command says. If
 * `sandbox-exec` is ever missing, the spawn fails and nothing runs.
 */
import { dirname, join } from "node:path";

import { getBackupsDir } from "@vellumai/environments/backups-dir";
import type { ShellInvocation } from "@vellumai/environments/shell";

import { getLocalBackupsDir } from "../../backup/paths.js";
import { getConfig } from "../../config/loader.js";
import {
  getDbPath,
  getProtectedDir,
  getWorkspaceDir,
  vellumRoot,
} from "../../util/platform.js";
import { resolveRealPath } from "../shared/filesystem/path-policy.js";

/** Tells the `vellum` CLI, which must not start an assistant in here. */
const GUARD_MARKER = "VELLUM_SHELL_GUARD=1";

/**
 * Folders a command can read but not change. The assistant's own processes run
 * outside the sandbox and still write to them.
 */
function getReadOnlyFolders(): string[] {
  return [
    dirname(getDbPath()),
    // The workspace's history, which deleted files can be restored from.
    join(getWorkspaceDir(), ".git"),
    // Saved logins, contacts and permissions.
    getProtectedDir(),
    // The installed versions of the assistant.
    join(vellumRoot(), "runtime"),
    getLocalBackupsDir(getConfig().backup.localDirectory),
    getBackupsDir(),
    // The sandbox matches real paths, so a symlinked one would protect nothing.
  ].map(resolveRealPath);
}

/**
 * `same-sandbox` covers only what this command started. The unlink rule stops a
 * folder above a read-only one from being moved, which would take it along.
 * `ps` runs as root, which a sandbox refuses to start, and only reads.
 */
function buildProfile(folderCount: number): string {
  const folderRules = Array.from(
    { length: folderCount },
    (_, i) => `(deny file-write* (subpath (param "FOLDER_${i}")))
(deny file-write-unlink (path-ancestors (param "FOLDER_${i}")))`,
  );
  return `(version 1)
(allow default)
(deny signal)
(allow signal (target self))
(allow signal (target same-sandbox))
${folderRules.join("\n")}
(allow process-exec (literal "/bin/ps") (with no-sandbox))`;
}

export function guardShellInvocation(
  { command, args }: ShellInvocation,
  hostPlatform: NodeJS.Platform = process.platform,
): ShellInvocation {
  if (hostPlatform !== "darwin") {
    return { command, args };
  }
  const folders = getReadOnlyFolders();
  return {
    command: "/usr/bin/sandbox-exec",
    args: [
      ...folders.flatMap((folder, i) => ["-D", `FOLDER_${i}=${folder}`]),
      "-p",
      buildProfile(folders.length),
      "/usr/bin/env",
      GUARD_MARKER,
      command,
      ...args,
    ],
  };
}

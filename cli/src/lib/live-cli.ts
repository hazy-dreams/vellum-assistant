import { spawnSync } from "child_process";
import { existsSync, realpathSync } from "fs";
import { isAbsolute, relative } from "path";
import { fileURLToPath } from "url";

import { resolveAssistant } from "./assistant-config.js";
import { getLocalRuntimesDir, isCompiledCli } from "./local.js";
import { runtimeCliEntry } from "./local-runtime-releases.js";

function isInside(path: string, dir: string): boolean {
  const rel = relative(dir, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * The CLI entry of the runtime the active local assistant runs, when this
 * process is a different CLI. The live CLI and any CLI inside the runtimes
 * directory (a previous one, or one being checked during an install) always
 * run themselves.
 */
export function liveCliToDelegateTo(
  selfPath: string = fileURLToPath(import.meta.url),
): string | undefined {
  if (isCompiledCli()) {
    return undefined;
  }
  const entry = resolveAssistant();
  const resources = entry?.cloud === "local" ? entry.resources : undefined;
  const installDir = resources?.runtimeInstallDir;
  if (!resources || !installDir) {
    return undefined;
  }
  const liveCli = runtimeCliEntry(installDir);
  if (!existsSync(liveCli)) {
    return undefined;
  }
  const self = realpathSync(selfPath);
  const ownTrees = [installDir, getLocalRuntimesDir(resources)]
    .filter((dir) => existsSync(dir))
    .map((dir) => realpathSync(dir));
  return ownTrees.some((dir) => isInside(self, dir)) ? undefined : liveCli;
}

/**
 * Run this command with the active local assistant's live CLI, so the
 * command and the runtime it manages are always the same release. Exits
 * with that CLI's status when it delegates; returns otherwise.
 */
export function delegateToLiveCli(argv: string[]): void {
  const liveCli = liveCliToDelegateTo();
  if (!liveCli) {
    return;
  }
  const result = spawnSync(process.execPath, [liveCli, ...argv], {
    stdio: "inherit",
    env: process.env,
    windowsHide: true,
  });
  if (result.error) {
    console.error(
      `Could not run the live CLI at ${liveCli}: ${result.error.message}`,
    );
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}

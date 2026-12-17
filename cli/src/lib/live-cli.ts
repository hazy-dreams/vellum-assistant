import { spawnSync } from "child_process";
import { existsSync, realpathSync } from "fs";
import { dirname, isAbsolute, relative } from "path";
import { fileURLToPath } from "url";

import { resolveAssistant } from "./assistant-config.js";
import { isCompiledCli } from "./local.js";
import { runtimeCliEntry } from "./local-runtime-releases.js";

function isInside(path: string, dir: string): boolean {
  const rel = relative(dir, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * The CLI entry of the installed runtime the active local assistant runs,
 * when this process is a different CLI. A CLI inside the runtimes directory
 * (the live one, a previous one, or one being checked during an install)
 * always runs itself.
 */
export function liveCliToDelegateTo(
  selfPath: string = fileURLToPath(import.meta.url),
): string | undefined {
  if (isCompiledCli()) {
    return undefined;
  }
  const entry = resolveAssistant();
  const installDir =
    entry?.cloud === "local" ? entry.resources?.runtimeInstallDir : undefined;
  if (!installDir) {
    return undefined;
  }
  const liveCli = runtimeCliEntry(installDir);
  if (!existsSync(liveCli)) {
    return undefined;
  }
  const runtimesDir = realpathSync(dirname(installDir));
  return isInside(realpathSync(selfPath), runtimesDir) ? undefined : liveCli;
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

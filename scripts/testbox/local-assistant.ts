import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Kinds of lockfile entries whose files and processes are on another machine. */
const REMOTE_CLOUDS = new Set<unknown>(["vellum", "paired"]);

/**
 * This user's home folder, even when HOME points elsewhere. In Bun,
 * `userInfo().homedir` follows HOME too, so ask the system's user list.
 */
export function realHome(): string {
  if (process.platform === "win32") {
    return homedir();
  }
  return spawnSync("/bin/sh", ["-c", 'eval echo "~$(id -un)"'], {
    encoding: "utf8",
  }).stdout.trim();
}

type Env = Record<string, string | undefined>;

/**
 * Everywhere `resolveLockfilePaths` in packages/local-mode may keep a lockfile,
 * for every environment at once, plus any config folder that can't be listed.
 */
function lockfilePaths(home: string, env: Env): string[] {
  const unlistable: string[] = [];
  const dirs = [home];
  if (env.VELLUM_LOCKFILE_DIR) {
    dirs.push(env.VELLUM_LOCKFILE_DIR);
  }
  // Each environment has its own `vellum` or `vellum-<env>` folder in here.
  for (const configHome of [
    join(home, ".config"),
    join(home, "AppData", "Roaming"),
    env.XDG_CONFIG_HOME,
    env.APPDATA,
  ]) {
    if (!configHome || !existsSync(configHome)) {
      continue;
    }
    try {
      for (const name of readdirSync(configHome)) {
        if (/^vellum(-|$)/i.test(name)) {
          dirs.push(join(configHome, name));
        }
      }
    } catch {
      unlistable.push(configHome);
    }
  }
  const lockfiles = dirs.flatMap((dir) =>
    [".vellum.lock.json", ".vellum.lockfile.json", "lockfile.json"].map(
      (name) => join(dir, name),
    ),
  );
  return [...lockfiles, ...unlistable];
}

/**
 * The lockfile that says an assistant lives on this machine, or null. One that
 * can't be read counts, because an assistant may be behind it.
 *
 * No Zod: this has to load in a checkout with nothing installed.
 */
export function findLocalAssistant(home: string, env: Env): string | null {
  for (const path of lockfilePaths(home, env)) {
    if (!existsSync(path)) {
      continue;
    }
    try {
      const lockfile = JSON.parse(readFileSync(path, "utf8"));
      if (
        lockfile.assistants.every((entry: { cloud?: unknown }) =>
          REMOTE_CLOUDS.has(entry.cloud),
        )
      ) {
        continue;
      }
    } catch {
      // Unreadable: treat it as an assistant.
    }
    return path;
  }
  return null;
}

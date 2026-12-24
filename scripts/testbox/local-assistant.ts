import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Kinds of lockfile entries whose files and processes are on another machine. */
const REMOTE_CLOUDS = new Set(["vellum", "paired"]);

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

function lockfilePaths(home: string): string[] {
  const paths = [
    join(home, ".vellum.lock.json"),
    join(home, ".vellum.lockfile.json"),
  ];
  // Every environment keeps its own lockfile in `vellum` or `vellum-<env>`.
  for (const configHome of [
    join(home, ".config"),
    join(home, "AppData", "Roaming"),
    join(home, "AppData", "Local"),
  ]) {
    if (existsSync(configHome)) {
      for (const name of readdirSync(configHome)) {
        if (/^vellum(-|$)/i.test(name)) {
          paths.push(join(configHome, name, "lockfile.json"));
        }
      }
    }
  }
  return paths;
}

/**
 * The lockfile that says an assistant lives in this home folder, or null.
 * A lockfile that can't be read counts, because an assistant may be behind it.
 */
export function findLocalAssistant(home: string): string | null {
  for (const path of lockfilePaths(home)) {
    if (!existsSync(path)) {
      continue;
    }
    try {
      const { assistants } = JSON.parse(readFileSync(path, "utf8")) as {
        assistants: { cloud?: string }[];
      };
      if (assistants.every(({ cloud }) => cloud && REMOTE_CLOUDS.has(cloud))) {
        continue;
      }
    } catch {
      // Unreadable: treat it as an assistant.
    }
    return path;
  }
  return null;
}

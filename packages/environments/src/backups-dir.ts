import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Where the `vellum` CLI keeps the backups it makes, including the one before
 * each upgrade. The assistant's shell guard makes this folder read-only.
 */
export function getBackupsDir(): string {
  const dataHome =
    process.env.XDG_DATA_HOME?.trim() || join(homedir(), ".local", "share");
  return join(dataHome, "vellum", "backups");
}

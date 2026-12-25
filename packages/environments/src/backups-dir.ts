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

/** What a CLI backup was made for. `manual` is `vellum backup`. */
export const CLI_BACKUP_KINDS = [
  "pre-upgrade",
  "pre-teleport",
  "manual",
] as const;
export type CliBackupKind = (typeof CLI_BACKUP_KINDS)[number];

const CLI_BACKUP_SUFFIX_RE =
  /^(?:-(pre-upgrade|pre-teleport))?-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.vbundle$/;

/**
 * Read the kind and creation time from a backup filename the CLI wrote for
 * exactly `assistantId`: `<assistantId>[-<kind>]-<timestamp>.vbundle`. Returns
 * null for any other file, including the backups of an assistant whose id only
 * starts with this one (`alpha` and `alpha-prod`).
 */
export function parseCliBackupFilename(
  assistantId: string,
  filename: string,
): { kind: CliBackupKind; createdAt: Date } | null {
  if (!filename.startsWith(assistantId)) {
    return null;
  }
  const match = CLI_BACKUP_SUFFIX_RE.exec(filename.slice(assistantId.length));
  if (!match) {
    return null;
  }
  const [, kind, date, hour, minute, second, millis] = match;
  const createdAt = new Date(`${date}T${hour}:${minute}:${second}.${millis}Z`);
  if (Number.isNaN(createdAt.getTime())) {
    return null;
  }
  return { kind: (kind as CliBackupKind | undefined) ?? "manual", createdAt };
}

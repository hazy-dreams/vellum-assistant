import { spawnSync } from "node:child_process";
import { unlinkSync } from "node:fs";

function setLocked(path: string, locked: boolean): boolean {
  if (process.platform !== "darwin") {
    return false;
  }
  const result = spawnSync(
    "/usr/bin/chflags",
    [locked ? "uchg" : "nouchg", path],
    { stdio: "ignore", windowsHide: true },
  );
  return result.status === 0;
}

/**
 * Set the macOS "locked" flag on a backup, so any program that tries to
 * delete, move or overwrite it fails until it is unlocked. Reading still
 * works. Returns whether the backup is now locked, which is always false on
 * other systems because they have no equivalent an ordinary user can set.
 */
export function lockBackup(path: string): boolean {
  return setLocked(path, true);
}

/**
 * Clear the lock. Copies need this as well: copying a locked file on macOS
 * makes a locked copy.
 */
export function unlockBackup(path: string): void {
  setLocked(path, false);
}

/** Delete a backup on purpose, locked or not. */
export function deleteBackup(path: string): void {
  unlockBackup(path);
  unlinkSync(path);
}

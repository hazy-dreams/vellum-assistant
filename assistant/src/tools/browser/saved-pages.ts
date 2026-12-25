import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { getLogger } from "../../util/logger.js";
import { getDataDir } from "../../util/platform.js";

const log = getLogger("saved-pages");

let directoryReady = false;

function savedPagesDir(): string {
  return join(getDataDir(), "browser-pages");
}

function savedPagePath(sessionKey: string): string {
  return join(savedPagesDir(), `${encodeURIComponent(sessionKey)}.txt`);
}

/**
 * Write a session's full page text to disk, replacing whatever it saved
 * before. Pages live only as long as the assistant process, so the first save
 * clears files left by an earlier one. Returns null when it can't be written.
 */
export function savePage(sessionKey: string, content: string): string | null {
  try {
    if (!directoryReady) {
      rmSync(savedPagesDir(), { recursive: true, force: true });
      mkdirSync(savedPagesDir(), { recursive: true });
      directoryReady = true;
    }
    const path = savedPagePath(sessionKey);
    writeFileSync(path, content, { mode: 0o600 });
    return path;
  } catch (err) {
    log.warn({ err }, "Could not save the full page");
    return null;
  }
}

export function forgetSavedPage(sessionKey: string): void {
  rmSync(savedPagePath(sessionKey), { force: true });
}

export function forgetAllSavedPages(): void {
  directoryReady = false;
  rmSync(savedPagesDir(), { recursive: true, force: true });
}

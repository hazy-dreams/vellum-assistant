import { rmSync } from "node:fs";

import { codexSessionsDir } from "./launch.js";
import type { CodexSession } from "./session.js";
import { dropCodexSession } from "./state.js";

/** How long a process waits on tools before the session is left to resume. */
const TOOL_WAIT_MS = 5 * 60 * 1000;

/** Sessions whose model is waiting on tools, by conversation directory. */
const waiting = new Map<
  string,
  { session: CodexSession; timer: ReturnType<typeof setTimeout> }
>();

export function takeWaiting(directory: string): CodexSession | undefined {
  const entry = waiting.get(directory);
  clearTimeout(entry?.timer);
  waiting.delete(directory);
  return entry?.session;
}

export function keepWaiting(directory: string, session: CodexSession): void {
  const timer = setTimeout(
    () => void takeWaiting(directory)?.kill(),
    TOOL_WAIT_MS,
  );
  timer.unref();
  waiting.set(directory, { session, timer });
}

/** Ends and deletes a conversation's Codex session. */
export function deleteCodexSession(directory: string): void {
  void takeWaiting(directory)?.kill();
  dropCodexSession(directory);
}

/** Ends and deletes every conversation's Codex session. */
export function deleteAllCodexSessions(): void {
  for (const directory of [...waiting.keys()]) {
    void takeWaiting(directory)?.kill();
  }
  rmSync(codexSessionsDir(), { recursive: true, force: true });
}

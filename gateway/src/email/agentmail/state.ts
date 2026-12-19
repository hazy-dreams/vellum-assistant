/**
 * What the AgentMail channel remembers across restarts: when this inbox was
 * connected and when it was last read in full. Neither is a secret, and losing
 * the file only means mail that arrived while the gateway was down stays in
 * the inbox unannounced.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

const StateSchema = z.object({
  inboxId: z.string(),
  connectedAt: z.iso.datetime(),
  lastReadAt: z.iso.datetime(),
});
type AgentMailState = z.infer<typeof StateSchema>;

export class AgentMailStateFile {
  private readonly path: string;
  private state: AgentMailState;

  constructor(dir: string, inboxId: string, now: number) {
    this.path = join(dir, "email-agentmail-state.json");
    const saved = this.read();
    if (saved?.inboxId === inboxId) {
      this.state = saved;
      return;
    }
    const start = new Date(now).toISOString();
    this.state = { inboxId, connectedAt: start, lastReadAt: start };
    this.write();
  }

  get connectedAtMs(): number {
    return Date.parse(this.state.connectedAt);
  }

  get lastReadAtMs(): number {
    return Date.parse(this.state.lastReadAt);
  }

  saveLastReadAt(ms: number): void {
    this.state = { ...this.state, lastReadAt: new Date(ms).toISOString() };
    this.write();
  }

  private read(): AgentMailState | undefined {
    try {
      return StateSchema.safeParse(JSON.parse(readFileSync(this.path, "utf8")))
        .data;
    } catch {
      return undefined;
    }
  }

  /** Write-then-rename, so a crash mid-write never leaves half a file. */
  private write(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}

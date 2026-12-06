/**
 * The little the iMessage channel remembers across restarts: how far the
 * poller has read, and which relay subscription a crash might have orphaned.
 *
 * Neither is a secret. The API token stays in the credential store and the
 * webhook signing secret is never written down, so this file can sit in the
 * gateway's private directory with ordinary permissions and be deleted at
 * will; the cost of losing it is one skipped history window and one stale
 * subscription aimed at nothing.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import type { PollWatermarkStore } from "./poller.js";
import type { RelaySubscriptionStore } from "./relay.js";

const stateSchema = z.object({
  line: z.string().optional(),
  chatId: z.string().optional(),
  guardianHandle: z.string().optional(),
  admissionFloor: z.iso.datetime().optional(),
  watermark: z.iso.datetime().optional(),
  relaySubscriptionId: z.string().optional(),
});
type LinqChannelState = z.infer<typeof stateSchema>;

export class LinqStateFile
  implements PollWatermarkStore, RelaySubscriptionStore
{
  private state: LinqChannelState;

  constructor(
    private readonly path: string,
    line: string,
    chatId: string,
    guardianHandle: string,
    now: number,
  ) {
    this.state = this.read();
    if (
      this.state.line !== line ||
      this.state.chatId !== chatId ||
      this.state.guardianHandle !== guardianHandle ||
      !this.state.admissionFloor ||
      !this.state.watermark
    ) {
      const start = new Date(now).toISOString();
      // Keep the orphaned subscription id: it belongs to this account, not
      // the line, and still needs deleting.
      this.state = {
        line,
        chatId,
        guardianHandle,
        admissionFloor: start,
        watermark: start,
        ...(this.state.relaySubscriptionId
          ? { relaySubscriptionId: this.state.relaySubscriptionId }
          : {}),
      };
      this.write();
    }
  }

  static at(
    dir: string,
    line: string,
    chatId: string,
    guardianHandle: string,
    now = Date.now(),
  ): LinqStateFile {
    return new LinqStateFile(
      join(dir, "imessage-linq-state.json"),
      line,
      chatId,
      guardianHandle,
      now,
    );
  }

  get admissionFloorMs(): number {
    return Date.parse(this.state.admissionFloor ?? "");
  }

  loadWatermark(): string | undefined {
    return this.state.watermark;
  }

  saveWatermark(iso: string): void {
    this.state = { ...this.state, watermark: iso };
    this.write();
  }

  loadSubscriptionId(): string | undefined {
    return this.state.relaySubscriptionId;
  }

  saveSubscriptionId(id: string | undefined): void {
    const { relaySubscriptionId: _, ...rest } = this.state;
    this.state = id ? { ...rest, relaySubscriptionId: id } : rest;
    this.write();
  }

  private read(): LinqChannelState {
    try {
      const parsed = stateSchema.safeParse(
        JSON.parse(readFileSync(this.path, "utf8")),
      );
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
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

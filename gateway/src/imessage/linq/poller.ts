/**
 * Catch-up polling for the Linq line.
 *
 * The relay has no replay. On reconnect and on a timer, the poller reads the
 * verified pinned chat back to its durable watermark and hands messages over
 * oldest first. The watermark is the newest handled `created_at`; a failed
 * handoff stops progress so the next pass can retry. A short overlap is safe
 * because both paths share message deduplication. The admission floor prevents
 * that overlap from replaying messages from before the channel was enabled.
 */

import type { Logger } from "pino";

import type { LinqClient } from "./client.js";
import { fromPolledMessage, type LinqInbound } from "./normalize.js";

/** How far behind the watermark each pass reads. */
const POLL_OVERLAP_MS = 2 * 60_000;

/** Bounds on one pass, so one pathological line cannot pin the gateway. */
const MAX_MESSAGE_PAGES = 5;

export interface PollWatermarkStore {
  loadWatermark(): string | undefined;
  saveWatermark(iso: string): void;
}

/**
 * What became of one handed-over message. `retry` means it never reached the
 * assistant and must be seen again; everything else is final, including a
 * drop or a refusal.
 */
export type InboundOutcome = "handled" | "retry";

export interface LinqPollerOptions {
  readonly client: LinqClient;
  readonly chatId: string;
  readonly store: PollWatermarkStore;
  readonly log: Logger;
  readonly onInbound: (inbound: LinqInbound) => Promise<InboundOutcome>;
  readonly now?: () => number;
  readonly admissionFloorMs?: number;
  readonly verifyChat: () => Promise<boolean>;
  readonly isStopped?: () => boolean;
}

export class LinqPoller {
  private readonly options: LinqPollerOptions;
  private running: Promise<void> | null = null;
  private again = false;
  private newestMs = 0;

  constructor(options: LinqPollerOptions) {
    this.options = options;
  }

  /** When the chat's newest message, from either side, was created. */
  get newestMessageMs(): number {
    return this.newestMs;
  }

  /**
   * Run one pass. Calls that arrive mid-pass fold into one follow-up pass,
   * so a burst of reconnects costs at most two.
   */
  poll(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.pass();
        } while (this.again);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  private async pass(): Promise<void> {
    const { store, log, chatId } = this.options;
    if (this.options.isStopped?.()) return;
    const now = this.options.now?.() ?? Date.now();
    const watermark = store.loadWatermark();
    if (!watermark) {
      store.saveWatermark(new Date(now).toISOString());
      log.info("Linq poller initialized; history before now is not replayed");
      return;
    }
    const watermarkMs = Date.parse(watermark);
    const sinceMs = Math.max(
      watermarkMs - POLL_OVERLAP_MS,
      this.options.admissionFloorMs ?? 0,
    );
    if (!(await this.options.verifyChat())) return;

    const messages = await this.messagesSince(chatId, sinceMs);
    messages.sort((a, b) => timeOf(a) - timeOf(b));

    let advanceTo = watermarkMs;
    for (const inbound of messages) {
      const outcome = await this.options.onInbound(inbound);
      if (outcome === "retry") break;
      advanceTo = Math.max(advanceTo, timeOf(inbound));
    }
    if (advanceTo > watermarkMs && !this.options.isStopped?.()) {
      store.saveWatermark(new Date(Math.min(advanceTo, now)).toISOString());
    }
  }

  /** A chat's inbound messages created at or after `sinceMs`. */
  private async messagesSince(
    chatId: string,
    sinceMs: number,
  ): Promise<LinqInbound[]> {
    const found: LinqInbound[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_MESSAGE_PAGES; page++) {
      const result = await this.options.client.listMessages(chatId, {
        ...(cursor ? { cursor } : {}),
      });
      let reachedOld = false;
      for (const raw of result.items) {
        const inbound = fromPolledMessage(raw);
        if (!inbound) {
          this.options.log.warn(
            { chatId },
            "Skipped an unreadable Linq message",
          );
          continue;
        }
        if (inbound.chatId === chatId) {
          this.newestMs = Math.max(this.newestMs, timeOf(inbound));
        }
        if (timeOf(inbound) < sinceMs) {
          reachedOld = true;
          continue;
        }
        if (!inbound.isFromMe && inbound.chatId === chatId) {
          found.push(inbound);
        }
      }
      cursor = result.nextCursor;
      if (reachedOld || !cursor) break;
    }
    return found;
  }
}

/** When a message happened, for ordering and the watermark. */
function timeOf(inbound: LinqInbound): number {
  const created = (inbound.raw as { created_at?: unknown }).created_at;
  const stamp = typeof created === "string" ? created : inbound.sentAt;
  const ms = stamp ? Date.parse(stamp) : NaN;
  return Number.isFinite(ms) ? ms : 0;
}

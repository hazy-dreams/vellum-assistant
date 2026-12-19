/**
 * Catch-up for mail the live connection did not announce. AgentMail replays
 * nothing after a disconnect, so this reads the inbox back to the last full
 * read and hands over every message id, oldest first.
 */

import type { AgentMailClient } from "./client.js";
import type { InboundOutcome } from "./ingress.js";

/**
 * How far behind the last full read each pass looks. AgentMail filters on the
 * sender's Date header, so mail that was slow to arrive sorts into the past.
 * Kept under the day a handled message stays claimed, so looking back never
 * delivers one twice.
 */
const OVERLAP_MS = 12 * 60 * 60_000;

export interface AgentMailPollerOptions {
  readonly client: Pick<AgentMailClient, "listReceivedIds">;
  readonly store: {
    readonly lastReadAtMs: number;
    saveLastReadAt(ms: number): void;
  };
  readonly onMessage: (messageId: string) => Promise<InboundOutcome>;
  readonly isStopped: () => boolean;
  readonly now?: () => number;
}

export class AgentMailPoller {
  constructor(private readonly options: AgentMailPollerOptions) {}

  /** One pass. `retry` means something was not delivered and needs another. */
  async poll(): Promise<InboundOutcome> {
    const { client, store, onMessage, isStopped } = this.options;
    const startedAt = (this.options.now ?? Date.now)();
    const after = new Date(store.lastReadAtMs - OVERLAP_MS).toISOString();

    const ids: string[] = [];
    let pageToken: string | undefined;
    do {
      if (isStopped()) {
        return "retry";
      }
      const result = await client.listReceivedIds({
        after,
        ...(pageToken ? { pageToken } : {}),
      });
      ids.push(...result.ids);
      pageToken = result.nextPageToken;
    } while (pageToken);

    let outcome: InboundOutcome = "handled";
    for (const id of ids.reverse()) {
      if (isStopped()) {
        return "retry";
      }
      if ((await onMessage(id)) === "retry") {
        outcome = "retry";
      }
    }
    if (outcome === "handled" && !isStopped()) {
      store.saveLastReadAt(startedAt);
    }
    return outcome;
  }
}

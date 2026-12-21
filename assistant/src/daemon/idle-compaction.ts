/**
 * Compacts a quiet iMessage conversation that is close to its auto-compaction
 * point, so the next text doesn't stall on compaction mid-chat. Claude can
 * reread a conversation from its cache for an hour after the last reply, so the
 * wait is short enough to compact before that runs out.
 */
import { listConversations } from "../persistence/conversation-queries.js";
import { getLogger } from "../util/logger.js";
import { getConversationIfExists } from "./conversation-store.js";

const log = getLogger("idle-compaction");

const CHANNEL = "imessage";
export const CHECK_INTERVAL_MS = 5 * 60 * 1000;
export const QUIET_MS = 50 * 60 * 1000;
export const MIN_TOKENS = 200_000;
const INSTRUCTIONS =
  "This is an ongoing text conversation. Keep anything still pending or promised, decisions, constraints, and exact names, numbers, links and file paths. Quote the person's own messages word for word.";

/** The last message each conversation was settled at, so it is settled once. */
const settledAt = new Map<string, number>();

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

export async function runIdleCompaction(now = Date.now()): Promise<string[]> {
  const compacted: string[] = [];
  for (const row of listConversations({ originChannel: CHANNEL })) {
    const lastMessageAt = row.lastMessageAt ?? row.updatedAt;
    if (now - lastMessageAt < QUIET_MS) {
      continue;
    }
    if (
      settledAt.get(row.id) === lastMessageAt ||
      (row.contextCompactedAt != null &&
        row.contextCompactedAt >= lastMessageAt)
    ) {
      continue;
    }
    const conversation = await getConversationIfExists(row.id);
    if (!conversation || conversation.hasInFlightWork()) {
      continue;
    }
    const tokens = conversation.contextWindowManager.estimateInputTokens(
      conversation.getMessages(),
    );
    if (tokens <= MIN_TOKENS) {
      settledAt.set(row.id, lastMessageAt);
      continue;
    }
    const owner = await conversation.acquireProcessingFenced();
    if (owner === null) {
      continue;
    }
    settledAt.set(row.id, lastMessageAt);
    try {
      const result = await conversation.forceCompact(undefined, INSTRUCTIONS);
      log.info(
        {
          conversationId: row.id,
          compacted: result.compacted,
          before: result.previousEstimatedInputTokens,
          after: result.estimatedInputTokens,
        },
        "Idle compaction ran",
      );
      if (result.compacted) {
        compacted.push(row.id);
      }
    } finally {
      conversation.releaseProcessing(owner);
      void conversation.kickDrainQueue("loop_complete", "idle_compaction");
    }
  }
  return compacted;
}

export function startIdleCompaction(): void {
  if (timer) {
    return;
  }
  timer = setInterval(() => {
    if (running) {
      return;
    }
    running = true;
    void runIdleCompaction()
      .catch((err) => log.error({ err }, "Idle compaction failed"))
      .finally(() => {
        running = false;
      });
  }, CHECK_INTERVAL_MS);
}

export function stopIdleCompaction(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

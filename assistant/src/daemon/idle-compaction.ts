/**
 * Compacts a quiet iMessage conversation that is close to its auto-compaction
 * point, so the next text doesn't stall on compaction mid-chat.
 */
import { listConversations } from "../persistence/conversation-queries.js";
import { getLogger } from "../util/logger.js";
import { getConversationIfExists } from "./conversation-store.js";

const log = getLogger("idle-compaction");

const CHANNEL = "imessage";
const CHECK_INTERVAL_MS = 60 * 60 * 1000;
export const QUIET_MS = 4 * 60 * 60 * 1000;
export const MIN_TOKENS = 200_000;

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
      row.contextCompactedAt != null &&
      row.contextCompactedAt >= lastMessageAt
    ) {
      continue;
    }
    const conversation = await getConversationIfExists(row.id);
    if (
      !conversation ||
      conversation.hasInFlightWork() ||
      conversation.compactsItself()
    ) {
      continue;
    }
    const tokens = conversation.contextWindowManager.estimateInputTokens(
      conversation.getMessages(),
    );
    if (tokens <= MIN_TOKENS) {
      continue;
    }
    const owner = await conversation.acquireProcessingFenced();
    if (owner === null) {
      continue;
    }
    try {
      const result = await conversation.forceCompact();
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

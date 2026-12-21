/**
 * Read receipts for channel messages.
 *
 * A receipt covers the whole chat, so one sent for an early message also
 * covers a later one still waiting its turn. A receipt is therefore sent when
 * the assistant starts on the last waiting message, never earlier: "Read" may
 * arrive late but not before the assistant is on it.
 *
 * Three paths own a receipt: a turn sends it when it starts, a message
 * handled without a turn sends it when handled, and a replayed turn sends it
 * when it restarts.
 */
import { markChannelRead } from "../../../messaging/providers/index.js";
import { getLogger } from "../../../util/logger.js";

const log = getLogger("read-receipt");

/** Turns that will send a receipt when they start, per conversation. */
const turnsAwaitingStart = new Map<string, number>();

export interface ReadReceiptAddress {
  readonly replyCallbackUrl?: string;
  readonly chatId: string;
}

/** Send a receipt without holding up the caller. A failure is only logged. */
export function sendReadReceipt({
  replyCallbackUrl,
  chatId,
}: ReadReceiptAddress): void {
  if (!replyCallbackUrl) {
    return;
  }
  void markChannelRead(replyCallbackUrl, { chatId }).catch((err) => {
    log.warn({ err, chatId }, "Failed to send a read receipt");
  });
}

/** Send a receipt unless a later turn in the conversation is still waiting. */
export function sendReadReceiptIfNoTurnWaiting(
  conversationId: string,
  address: ReadReceiptAddress,
): void {
  if (!turnsAwaitingStart.has(conversationId)) {
    sendReadReceipt(address);
  }
}

export interface ReadReceiptTurn {
  /** The turn is starting: send the receipt if no later turn is waiting. */
  start(): void;
  /** The turn will never start. */
  abandon(): void;
}

/**
 * Register a turn that is waiting to start and owes a receipt when it does.
 * Exactly one of `start` and `abandon` must run, or later receipts for the
 * conversation are held back for good.
 */
export function awaitTurnReadReceipt(
  conversationId: string,
  address: ReadReceiptAddress,
): ReadReceiptTurn {
  turnsAwaitingStart.set(
    conversationId,
    (turnsAwaitingStart.get(conversationId) ?? 0) + 1,
  );
  let settled = false;
  const settle = (): void => {
    if (settled) {
      return;
    }
    settled = true;
    const remaining = (turnsAwaitingStart.get(conversationId) ?? 1) - 1;
    if (remaining > 0) {
      turnsAwaitingStart.set(conversationId, remaining);
    } else {
      turnsAwaitingStart.delete(conversationId);
    }
  };
  return {
    start() {
      settle();
      sendReadReceiptIfNoTurnWaiting(conversationId, address);
    },
    abandon: settle,
  };
}

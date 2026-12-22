import type { AssistantEvent } from "../api/index.js";
import { getTransportForCallback } from "../messaging/providers/index.js";
import { updateDeliveredSegmentCount } from "../persistence/delivery-channels.js";
import { getLogger } from "../util/logger.js";
import { deliverWrittenTurnMessage } from "./channel-reply-delivery.js";

const log = getLogger("channel-turn-progress");

/**
 * Sends each message a turn writes as soon as it is written, for a channel
 * that shows every message on its own. A row is final by the time its
 * `tool_use_start` arrives, so that is when it goes out; the turn's last row
 * has no tool call and waits for the turn's own delivery, which resumes from
 * what was sent here.
 *
 * Progress lives in the event's `delivered_segment_count`, the same count
 * final and retry delivery resume from, and idempotency keys are numbered per
 * turn, so a crash between a send and its count does not repeat a message.
 */
export type TurnProgressDelivery = {
  /** The user row that opened the turn. Nothing is sent before it is known. */
  startTurn: (userMessageId: string) => void;
  observeEvent: (msg: AssistantEvent) => void;
  /** Wait for sends in flight; resolves to the segments sent so far. */
  settle: () => Promise<number>;
};

export function createTurnProgressDelivery(params: {
  eventId: string;
  conversationId: string;
  externalChatId: string;
  replyCallbackUrl?: string;
  assistantId?: string;
}): TurnProgressDelivery | undefined {
  const { eventId, conversationId, externalChatId, assistantId } = params;
  const callbackUrl = params.replyCallbackUrl;
  if (
    !callbackUrl ||
    getTransportForCallback(callbackUrl)?.sendsEachMessageAsWritten !== true
  ) {
    return undefined;
  }
  let userMessageId: string | undefined;
  let delivered = 0;
  let sending: Promise<void> = Promise.resolve();

  return {
    startTurn(id) {
      userMessageId = id;
    },
    observeEvent(msg) {
      if (msg.type !== "tool_use_start" || !msg.messageId || !userMessageId) {
        return;
      }
      const messageId = msg.messageId;
      const sinceMessageId = userMessageId;
      sending = sending
        .then(() =>
          deliverWrittenTurnMessage(
            conversationId,
            externalChatId,
            callbackUrl,
            assistantId,
            {
              messageId,
              sinceMessageId,
              inboundEventId: eventId,
              startFromSegment: delivered,
              onSegmentDelivered: (count) => {
                delivered = count;
                updateDeliveredSegmentCount(eventId, count);
              },
            },
          ),
        )
        .catch((err) => {
          log.warn(
            { err, conversationId, messageId },
            "Could not send a message mid-turn; the turn's delivery retries it",
          );
        });
    },
    async settle() {
      await sending;
      return delivered;
    },
  };
}

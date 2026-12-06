import type { ChannelId } from "../channels/types.js";
import type { ProviderMessageMetadata } from "../messaging/provider-message-metadata.js";
import type { DirectDeliveryChannel } from "../messaging/providers/callback-routing.js";
import { directDeliveryContext } from "../messaging/providers/callback-routing.js";
import { getTransportForChannel } from "../messaging/providers/index.js";
import { getBindingByConversation } from "../persistence/external-conversation-store.js";
import { getLogger } from "../util/logger.js";
import { deliverReplyViaCallback } from "./channel-reply-delivery.js";

const log = getLogger("wake-channel-delivery");

/**
 * Sends the messages a wake writes to the chat its conversation is bound to,
 * for a channel that shows every message on its own. A wake there continues
 * the conversation, so what it says goes out the way a turn's messages do.
 * A conversation with no binding (a memory fork, a job's own conversation)
 * sends nothing.
 */
export type WakeChannelDelivery = {
  /**
   * Metadata for each assistant row the wake writes: the provider envelope
   * naming the chat, the same one a turn's reply row is reserved with, so
   * the send can record the id the chat gives the message.
   */
  assistantRowMetadata: Record<string, unknown>;
  /** Queue a persisted assistant row; rows go out in the order queued. */
  send: (messageId: string) => void;
  /** Wait for queued sends to finish. */
  settle: () => Promise<void>;
};

export function createWakeChannelDelivery(
  conversationId: string,
): WakeChannelDelivery | undefined {
  let binding: ReturnType<typeof getBindingByConversation>;
  try {
    binding = getBindingByConversation(conversationId);
  } catch (err) {
    log.warn(
      { err, conversationId },
      "Could not look up the wake's chat; its messages stay in the app",
    );
    return undefined;
  }
  if (
    !binding ||
    getTransportForChannel(binding.sourceChannel)?.sendsEachMessageAsWritten !==
      true
  ) {
    return undefined;
  }
  const { callbackUrl } = directDeliveryContext(
    binding.sourceChannel as DirectDeliveryChannel,
    { chatId: binding.externalChatId },
  );
  const envelope: ProviderMessageMetadata = {
    source: binding.sourceChannel as ChannelId,
    conversationExternalId: binding.externalChatId,
    eventKind: "message",
  };
  let sending: Promise<void> = Promise.resolve();

  return {
    assistantRowMetadata: { providerMeta: JSON.stringify(envelope) },
    send(messageId) {
      sending = sending
        .then(() =>
          deliverReplyViaCallback(
            conversationId,
            binding.externalChatId,
            callbackUrl,
            undefined,
            { messageId },
          ),
        )
        .catch((err) => {
          log.warn(
            { err, conversationId, messageId },
            "Could not send a wake's message to its chat",
          );
        });
    },
    settle: () => sending,
  };
}

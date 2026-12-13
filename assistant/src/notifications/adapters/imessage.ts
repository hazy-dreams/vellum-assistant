/**
 * iMessage channel adapter: texts notifications to the guardian's pinned
 * direct chat through Linq.
 *
 * iMessage has no buttons, so an approval or question always arrives as text
 * carrying its typed-reply instructions, and the guardian reply router
 * resolves the answer. Each paragraph is its own text, as in a reply. The
 * per-text idempotency key derives from the delivery id, so a retried
 * delivery does not text the same paragraph twice.
 */

import { randomUUID } from "node:crypto";

import { sendLinqText } from "../../messaging/providers/imessage/api.js";
import { splitIntoTexts } from "../../messaging/providers/imessage/paragraphs.js";
import { enabledIMessageAddress } from "../../messaging/providers/imessage/transport.js";
import { getLogger } from "../../util/logger.js";
import type {
  ChannelAdapter,
  ChannelDeliveryPayload,
  ChannelDestination,
  DeliveryResult,
  NotificationChannel,
} from "../types.js";
import { appendPlainTextFallback, resolveMessageText } from "./shared.js";

const log = getLogger("notif-adapter-imessage");

export class IMessageAdapter implements ChannelAdapter {
  readonly channel: NotificationChannel = "imessage";

  async send(
    payload: ChannelDeliveryPayload,
    destination: ChannelDestination,
  ): Promise<DeliveryResult> {
    const chatId = destination.endpoint;
    const address = chatId ? enabledIMessageAddress(chatId) : undefined;
    if (!chatId || !address) {
      log.warn(
        { sourceEventName: payload.sourceEventName },
        "iMessage destination is not the enabled pinned chat; skipping",
      );
      return {
        success: false,
        error: "iMessage is not enabled for this chat",
      };
    }

    const texts = splitIntoTexts(
      appendPlainTextFallback(
        resolveMessageText(payload),
        payload.approvalContext,
      ),
    );
    const key = payload.deliveryId ?? randomUUID();
    try {
      let messageId: string | undefined;
      for (const [index, text] of texts.entries()) {
        messageId = await sendLinqText(
          chatId,
          text,
          `${key}:${index}`,
          address.guardianHandle,
        );
      }
      log.info(
        { sourceEventName: payload.sourceEventName, texts: texts.length },
        "iMessage notification delivered",
      );
      return { success: true, messageId };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.error(
        { err, sourceEventName: payload.sourceEventName },
        "Failed to deliver iMessage notification",
      );
      return { success: false, error: message };
    }
  }
}

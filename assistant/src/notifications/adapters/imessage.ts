/**
 * iMessage channel adapter: texts notifications to the guardian's pinned
 * direct chat through Linq.
 *
 * An approval or question arrives as text followed by a poll of its options,
 * or by typed-reply instructions when there is no poll; the guardian reply
 * router resolves either answer. Each paragraph is its own text, as in a reply. The
 * per-text idempotency key derives from the delivery id, so a retried
 * delivery does not text the same paragraph twice.
 */

import { randomUUID } from "node:crypto";

import { sendLinqText } from "../../messaging/providers/imessage/api.js";
import { splitIntoTexts } from "../../messaging/providers/imessage/paragraphs.js";
import { sendApproval } from "../../messaging/providers/imessage/polls.js";
import { enabledIMessageAddress } from "../../messaging/providers/imessage/transport.js";
import { getLogger } from "../../util/logger.js";
import type {
  ChannelAdapter,
  ChannelDeliveryPayload,
  ChannelDestination,
  DeliveryResult,
  NotificationChannel,
} from "../types.js";
import {
  appendPlainTextFallback,
  rendersActions,
  resolveMessageText,
} from "./shared.js";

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

    const body = resolveMessageText(payload);
    const approval = payload.approvalContext;
    const key = payload.deliveryId ?? randomUUID();
    try {
      let messageId: string | undefined;
      if (rendersActions(approval)) {
        messageId = await sendApproval(
          chatId,
          body,
          approval,
          key,
          address.guardianHandle,
        );
        return { success: true, messageId };
      }
      const texts = splitIntoTexts(appendPlainTextFallback(body, approval));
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

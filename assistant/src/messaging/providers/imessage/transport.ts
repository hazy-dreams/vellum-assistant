import { randomUUID } from "node:crypto";

import { ChannelDeliveryError } from "@vellumai/gateway-client/http-delivery";
import { EnabledIMessageConfigSchema } from "@vellumai/service-contracts/channels";

import { loadRawConfig } from "../../../config/loader.js";
import { getLogger } from "../../../util/logger.js";
import {
  type CallbackContext,
  type ChannelTransport,
  isBusyActivityPhase,
} from "../channel-transport.js";
import { sendLinqReaction, sendLinqText, setLinqTyping } from "./api.js";
import { splitIntoTexts } from "./paragraphs.js";

const log = getLogger("imessage-transport");

export const imessageTransport: ChannelTransport = {
  channel: "imessage",
  segmentReply: splitIntoTexts,
  sendsEachMessageAsWritten: true,

  // Linq holds the indicator for about 90 seconds, but each sent bubble clears
  // it, so it is re-asserted often enough to come back soon after one.
  activityRefreshMs: 15_000,

  async setActivity(ctx, target) {
    pinnedAddress(ctx, target.chatId);
    await setLinqTyping(target.chatId, isBusyActivityPhase(target.phase));
    return { ok: true };
  },

  async react({ chatId, messageId, emoji, action }) {
    const address = enabledIMessageAddress(chatId);
    if (!address) {
      return { ok: false };
    }
    try {
      await sendLinqReaction(
        chatId,
        address.guardianHandle,
        messageId,
        emoji,
        action,
      );
      return { ok: true };
    } catch (err) {
      log.warn({ err, messageId, action }, "Failed to deliver the reaction");
      return { ok: false };
    }
  },

  async deliver(ctx, payload) {
    const { chatId, text, idempotencyKey, attachments, approval, audience } =
      payload;
    const address = pinnedAddress(ctx, chatId);
    if (!text || (attachments?.length ?? 0) > 0 || approval || audience) {
      throw new ChannelDeliveryError(
        400,
        "iMessage supports text replies only",
      );
    }
    // Persisted replies carry a stable key so a resumed delivery sends each
    // text once. One-shot sends (guardian router replies, notices) carry none
    // and are never resent, so each gets a fresh key.
    const id = await sendLinqText(
      chatId,
      text,
      idempotencyKey ?? `oneshot:${randomUUID()}`,
      address.guardianHandle,
    );
    return { ok: true, ts: id, messageIds: [id] };
  },
};

/** The enabled iMessage config, when it pins this chat. */
export function enabledIMessageAddress(chatId: string) {
  const address = EnabledIMessageConfigSchema.safeParse(
    loadRawConfig().imessage,
  );
  return address.success && address.data.chatId === chatId
    ? address.data
    : undefined;
}

/** The enabled iMessage config, when the callback addresses its pinned chat. */
function pinnedAddress(ctx: CallbackContext, chatId: string) {
  const address = enabledIMessageAddress(chatId);
  if (!address || ctx.params.chatId !== chatId) {
    throw new ChannelDeliveryError(
      403,
      "iMessage callback does not match its chat",
    );
  }
  return address;
}

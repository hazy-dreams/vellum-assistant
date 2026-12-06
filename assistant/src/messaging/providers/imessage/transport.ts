import { ChannelDeliveryError } from "@vellumai/gateway-client/http-delivery";
import { EnabledIMessageConfigSchema } from "@vellumai/service-contracts/channels";

import { loadRawConfig } from "../../../config/loader.js";
import type { ChannelTransport } from "../channel-transport.js";
import { sendLinqText } from "./api.js";
import { splitIntoTexts } from "./paragraphs.js";

export const imessageTransport: ChannelTransport = {
  channel: "imessage",
  segmentReply: splitIntoTexts,

  async deliver(ctx, payload) {
    const { chatId, text, idempotencyKey, attachments, approval, audience } =
      payload;
    const address = EnabledIMessageConfigSchema.safeParse(
      loadRawConfig().imessage,
    );
    if (
      !address.success ||
      address.data.chatId !== chatId ||
      ctx.params.chatId !== chatId
    ) {
      throw new ChannelDeliveryError(
        403,
        "iMessage callback does not match its chat",
      );
    }
    if (
      !text ||
      !idempotencyKey ||
      (attachments?.length ?? 0) > 0 ||
      approval ||
      audience
    ) {
      throw new ChannelDeliveryError(
        400,
        "iMessage supports persisted text replies only",
      );
    }
    const id = await sendLinqText(
      chatId,
      text,
      idempotencyKey,
      address.data.guardianHandle,
    );
    return { ok: true, ts: id, messageIds: [id] };
  },
};

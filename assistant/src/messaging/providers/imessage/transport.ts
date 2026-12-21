import { randomUUID } from "node:crypto";

import { ChannelDeliveryError } from "@vellumai/gateway-client/http-delivery";
import { EnabledIMessageConfigSchema } from "@vellumai/service-contracts/channels";

import { loadRawConfig } from "../../../config/loader.js";
import { MESSAGE_KEYS, t } from "../../../i18n/index.js";
import { getAttachmentContent } from "../../../persistence/attachments-store.js";
import type { RuntimeAttachmentMetadata } from "../../../runtime/http-types.js";
import { getLogger } from "../../../util/logger.js";
import {
  type CallbackContext,
  type ChannelTransport,
  isBusyActivityPhase,
} from "../channel-transport.js";
import {
  LINQ_MAX_FILE_BYTES,
  markLinqRead,
  sendLinqFile,
  sendLinqReaction,
  sendLinqText,
  setLinqTyping,
} from "./api.js";
import { splitIntoTexts } from "./paragraphs.js";
import { sendApproval } from "./polls.js";

const log = getLogger("imessage-transport");

export const imessageTransport: ChannelTransport = {
  channel: "imessage",

  promptNotes: {
    features: [
      "- Each paragraph arrives as its own text; lists and code blocks stay whole.",
      "- **bold**, *italic*, ~~strikethrough~~ and headings render; other markdown shows as typed.",
      "- A text that is only a URL shows as a preview card.",
      "- A text that is only 🎉, 🎆, 🎈, 🎂, ✨ or ❤️ also plays that full-screen effect.",
      "- An ask_question with one question arrives as a poll to tap.",
    ],
  },
  segmentReply: splitIntoTexts,
  sendsEachMessageAsWritten: true,
  threadsLateReplies: true,

  // Linq holds the indicator for about 90 seconds, but each sent bubble clears
  // it, so it is re-asserted often enough to come back soon after one.
  activityRefreshMs: 15_000,

  async setActivity(ctx, target) {
    pinnedAddress(ctx, target.chatId);
    await setLinqTyping(target.chatId, isBusyActivityPhase(target.phase));
    return { ok: true };
  },

  async markRead(ctx, target) {
    pinnedAddress(ctx, target.chatId);
    await markLinqRead(target.chatId);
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
    const {
      chatId,
      text,
      idempotencyKey,
      attachments,
      approval,
      audience,
      replyToMessageId,
    } = payload;
    const address = pinnedAddress(ctx, chatId);
    if (
      (!text && !attachments?.length) ||
      audience ||
      (approval && (!text || attachments?.length))
    ) {
      throw new ChannelDeliveryError(400, "Unsupported iMessage payload");
    }
    // Persisted replies carry a stable key so a resumed delivery sends each
    // message once. One-shot sends (guardian router replies, notices) carry
    // none and are never resent, so each gets a fresh key.
    const key = idempotencyKey ?? `oneshot:${randomUUID()}`;
    if (text && approval) {
      const ts = await sendApproval(
        chatId,
        text,
        approval,
        key,
        address.guardianHandle,
      );
      return { ok: true, ts, ...(ts ? { messageIds: [ts] } : {}) };
    }
    const textId = text
      ? await sendLinqText(
          chatId,
          text,
          key,
          address.guardianHandle,
          replyToMessageId,
        )
      : undefined;
    const fileIds = attachments?.length
      ? await sendFiles(chatId, attachments, key, address.guardianHandle)
      : [];
    if (!textId && fileIds.length === 0) {
      throw new ChannelDeliveryError(502, "Every iMessage attachment failed");
    }
    return {
      ok: true,
      ts: textId ?? fileIds[0],
      ...(textId ? { messageIds: [textId] } : {}),
      ...(fileIds.length > 0 ? { attachmentMessageIds: fileIds } : {}),
    };
  },
};

/**
 * Send each file as its own message and return the ids of the ones that went
 * out. Files that could not be sent are named in a text.
 */
async function sendFiles(
  chatId: string,
  attachments: RuntimeAttachmentMetadata[],
  key: string,
  guardianHandle: string,
): Promise<string[]> {
  const sent: string[] = [];
  const failed: string[] = [];
  for (const { id, filename, mimeType, sizeBytes } of attachments) {
    try {
      // Checked before the read so an oversized file never fills memory.
      const bytes =
        sizeBytes > LINQ_MAX_FILE_BYTES ? null : getAttachmentContent(id);
      if (!bytes) {
        throw new Error("Attachment is missing or over Linq's size limit");
      }
      sent.push(
        await sendLinqFile(
          chatId,
          { filename, mimeType, bytes: new Uint8Array(bytes) },
          `${key}:${id}`,
          guardianHandle,
        ),
      );
    } catch (err) {
      log.error({ err, attachmentId: id }, "Failed to send a file");
      failed.push(filename);
    }
  }
  if (failed.length > 0) {
    try {
      await sendLinqText(
        chatId,
        `\u26a0\ufe0f ${t(MESSAGE_KEYS.CHANNEL_FILES_UNDELIVERED)} ${failed.join(", ")}`,
        `${key}:failed`,
        guardianHandle,
      );
    } catch (err) {
      log.error({ err }, "Failed to send the attachment failure notice");
    }
  }
  return sent;
}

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

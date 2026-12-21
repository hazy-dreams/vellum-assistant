import { isDeepStrictEqual } from "node:util";

import { ChannelDeliveryError } from "@vellumai/gateway-client/http-delivery";
import {
  classifyReactionEmojiSpelling,
  LINQ_TAPBACK_EMOJI,
} from "@vellumai/service-contracts/reactions";
import { z } from "zod";

import {
  getGuardianDeliveryFresh,
  guardianForChannel,
} from "../../../contacts/guardian-delivery-reader.js";
import { credentialKey } from "../../../security/credential-key.js";
import { getSecureKeyAsync } from "../../../security/secure-keys.js";
import { getLogger } from "../../../util/logger.js";
import { retryableCall } from "../retry-policy.js";
import {
  formatForIMessage,
  type FormattedText,
  type LinqContentPart,
} from "./format.js";

const log = getLogger("linq-send");
export const BASE = "https://api.linqapp.com/api/partner/v3";
/** Roughly 1s, 2s and 4s apart, before the retry sweep takes over. */
const SEND_RETRIES = 3;
const SEND_INITIAL_BACKOFF_MS = 1_000;
const UPLOAD_TIMEOUT_MS = 120_000;
/** Linq's limit for one file. */
export const LINQ_MAX_FILE_BYTES = 100 * 1024 * 1024;
const sendResultSchema = z.object({
  chat_id: z.string(),
  message: z.object({
    id: z.string().min(1),
    service: z.string().nullish(),
    delivery_status: z.string().optional(),
  }),
});
const uploadSlotSchema = z.object({
  attachment_id: z.string().min(1),
  upload_url: z.url({ protocol: /^https$/ }),
  required_headers: z.record(z.string(), z.string()),
});

const pollSchema = z.object({
  chat_id: z.string(),
  message_id: z.string().min(1),
  poll: z.object({
    options: z.array(
      z.object({ option_id: z.string().min(1), text: z.string().nullish() }),
    ),
  }),
});

interface LinqMessageContent {
  parts: [LinqContentPart | { type: "media"; attachment_id: string }];
  effect?: FormattedText["effect"];
  reply_to?: { message_id: string };
}

/** Linq answered and won't send this message as it is. */
class LinqRefusedError extends ChannelDeliveryError {}

async function linqToken(): Promise<string> {
  const token = await getSecureKeyAsync(credentialKey("linq", "api_token"));
  if (!token) {
    throw new ChannelDeliveryError(503, "Linq credentials not configured");
  }
  return token;
}

/** Refuse unless the gateway still binds this chat to the active guardian. */
async function requireGuardianBinding(
  chatId: string,
  guardianHandle: string,
): Promise<void> {
  const guardians = await getGuardianDeliveryFresh({
    channelTypes: ["imessage"],
  });
  if (guardians === null) {
    throw new ChannelDeliveryError(503, "iMessage guardian lookup unavailable");
  }
  const guardian = guardianForChannel(guardians, "imessage");
  if (
    !guardian?.principalId ||
    guardian.externalChatId !== chatId ||
    guardian.address.toLowerCase() !== guardianHandle.toLowerCase()
  ) {
    throw new ChannelDeliveryError(
      403,
      "iMessage chat has no active guardian binding",
    );
  }
}

/**
 * Send one text, formatted for iMessage. When Linq refuses the formatted
 * version, the same words go out as plain text: a style or a card it won't
 * take must never cost the message.
 */
export async function sendLinqText(
  chatId: string,
  text: string,
  idempotencyKey: string,
  guardianHandle: string,
  replyToMessageId?: string,
): Promise<string> {
  if (!text.trim() || text.length > 10_000) {
    throw new ChannelDeliveryError(400, "Unsupported iMessage text length");
  }
  const { part, effect } = formatForIMessage(text);
  const plain: LinqMessageContent = { parts: [{ type: "text", value: text }] };
  const formatted: LinqMessageContent = {
    parts: [part],
    ...(effect ? { effect } : {}),
    ...(replyToMessageId ? { reply_to: { message_id: replyToMessageId } } : {}),
  };
  try {
    return await sendLinqMessage(
      chatId,
      formatted,
      idempotencyKey,
      guardianHandle,
    );
  } catch (err) {
    if (
      !(err instanceof LinqRefusedError) ||
      isDeepStrictEqual(formatted, plain)
    ) {
      throw err;
    }
    log.warn({ err }, "Linq refused a formatted text; sending it plain");
    return sendLinqMessage(
      chatId,
      plain,
      `${idempotencyKey}:plain`,
      guardianHandle,
    );
  }
}

/** Upload a file to Linq and send it as its own message. */
export async function sendLinqFile(
  chatId: string,
  file: { filename: string; mimeType: string; bytes: Uint8Array<ArrayBuffer> },
  idempotencyKey: string,
  guardianHandle: string,
): Promise<string> {
  await requireGuardianBinding(chatId, guardianHandle);
  const attachmentId = await uploadLinqFile(file);
  return sendLinqMessage(
    chatId,
    { parts: [{ type: "media", attachment_id: attachmentId }] },
    idempotencyKey,
    guardianHandle,
  );
}

async function uploadLinqFile(file: {
  filename: string;
  mimeType: string;
  bytes: Uint8Array<ArrayBuffer>;
}): Promise<string> {
  const token = await linqToken();
  const slot = await retryableCall({
    provider: "Linq",
    operation: "upload request",
    maxRetries: SEND_RETRIES,
    initialBackoffMs: SEND_INITIAL_BACKOFF_MS,
    log,
    doFetch: () =>
      fetch(`${BASE}/attachments`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          filename: file.filename,
          content_type: file.mimeType,
          size_bytes: file.bytes.byteLength,
        }),
      }),
    nonRetryableError: ({ status }) =>
      new ChannelDeliveryError(status, "Linq refused the file"),
    decode: (body) => uploadSlotSchema.safeParse(parseJson(body)),
  });
  if (!slot.success) {
    throw new ChannelDeliveryError(502, "Linq did not return an upload URL");
  }
  // The URL is presigned, so it takes Linq's headers and never our token.
  await retryableCall({
    provider: "Linq",
    operation: "upload",
    maxRetries: SEND_RETRIES,
    initialBackoffMs: SEND_INITIAL_BACKOFF_MS,
    log,
    doFetch: () =>
      fetch(slot.data.upload_url, {
        method: "PUT",
        redirect: "error",
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
        headers: slot.data.required_headers,
        body: file.bytes,
      }),
    nonRetryableError: ({ status }) =>
      new ChannelDeliveryError(status, "Linq refused the file upload"),
    decode: () => undefined,
  });
  return slot.data.attachment_id;
}

async function sendLinqMessage(
  chatId: string,
  content: LinqMessageContent,
  idempotencyKey: string,
  guardianHandle: string,
): Promise<string> {
  const token = await linqToken();
  await requireGuardianBinding(chatId, guardianHandle);
  // The idempotency key makes a repeated POST safe: Linq sends it once.
  const parsed = await retryableCall({
    provider: "Linq",
    operation: "send",
    maxRetries: SEND_RETRIES,
    initialBackoffMs: SEND_INITIAL_BACKOFF_MS,
    log,
    doFetch: () =>
      fetch(`${BASE}/chats/${encodeURIComponent(chatId)}/messages`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: {
            ...content,
            idempotency_key: idempotencyKey,
            preferred_service: "iMessage",
          },
        }),
      }),
    nonRetryableError: ({ status }) =>
      status === 401
        ? new ChannelDeliveryError(status, "Linq refused the API token")
        : new LinqRefusedError(status, "Linq refused the iMessage send"),
    decode: (body) => sendResultSchema.safeParse(parseJson(body)),
  });
  if (!parsed.success || parsed.data.chat_id !== chatId) {
    throw new ChannelDeliveryError(
      502,
      "Linq did not acknowledge the target chat",
    );
  }
  const message = parsed.data.message;
  if (message.delivery_status === "failed") {
    throw new ChannelDeliveryError(502, "Linq reported a failed send");
  }
  if (message.service === "SMS" || message.service === "RCS") {
    log.info({ service: message.service }, "Linq accepted outbound fallback");
  } else if (message.service == null) {
    // On a new chat Linq can acknowledge before the device settles the transport.
    log.info("Linq accepted send before its transport settled");
  } else if (message.service !== "iMessage") {
    throw new ChannelDeliveryError(
      502,
      "Linq acknowledged an unknown protocol",
    );
  }
  return message.id;
}

/**
 * Send a poll and return its message id with the option ids in the order the
 * labels were given. A poll has no question of its own.
 */
export async function sendLinqPoll(
  chatId: string,
  labels: string[],
  idempotencyKey: string,
  guardianHandle: string,
): Promise<{ messageId: string; optionIds: string[] }> {
  const token = await linqToken();
  await requireGuardianBinding(chatId, guardianHandle);
  const parsed = await retryableCall({
    provider: "Linq",
    operation: "poll",
    maxRetries: SEND_RETRIES,
    initialBackoffMs: SEND_INITIAL_BACKOFF_MS,
    log,
    doFetch: () =>
      fetch(`${BASE}/chats/${encodeURIComponent(chatId)}/polls`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          poll: {
            options: labels.map((text) => ({ text })),
            idempotency_key: idempotencyKey,
          },
        }),
      }),
    nonRetryableError: ({ status }) =>
      new ChannelDeliveryError(status, "Linq refused the poll"),
    decode: (body) => pollSchema.safeParse(parseJson(body)),
  });
  if (!parsed.success || parsed.data.chat_id !== chatId) {
    throw new ChannelDeliveryError(502, "Linq did not acknowledge the poll");
  }
  const { message_id: messageId, poll } = parsed.data;
  // Each id decides something, so an option that isn't the one asked for at
  // that place makes the whole poll unusable. Some lines never return texts.
  if (
    poll.options.length !== labels.length ||
    poll.options.some(({ text }, i) => text && text !== labels[i])
  ) {
    throw new ChannelDeliveryError(502, "Linq returned different poll options");
  }
  return { messageId, optionIds: poll.options.map((o) => o.option_id) };
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** Show or clear the typing indicator in a chat. Linq treats it as best effort. */
export async function setLinqTyping(
  chatId: string,
  typing: boolean,
): Promise<void> {
  const token = await linqToken();
  const res = await fetch(
    `${BASE}/chats/${encodeURIComponent(chatId)}/typing`,
    {
      method: typing ? "POST" : "DELETE",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  if (!res.ok) {
    throw new ChannelDeliveryError(
      res.status,
      "Linq refused the typing indicator",
    );
  }
}

/** Mark everything received in a chat as read. */
export async function markLinqRead(chatId: string): Promise<void> {
  const token = await linqToken();
  const res = await fetch(`${BASE}/chats/${encodeURIComponent(chatId)}/read`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new ChannelDeliveryError(res.status, "Linq refused the read receipt");
  }
}

/** Add or remove one of the assistant's reactions on a message in a chat. */
export async function sendLinqReaction(
  chatId: string,
  guardianHandle: string,
  messageId: string,
  emoji: string,
  operation: "add" | "remove",
): Promise<void> {
  if (classifyReactionEmojiSpelling(emoji).emojiKind !== "unicode") {
    throw new ChannelDeliveryError(400, "iMessage reactions take an emoji");
  }
  const token = await linqToken();
  await requireGuardianBinding(chatId, guardianHandle);
  const res = await fetch(
    `${BASE}/messages/${encodeURIComponent(messageId)}/reactions`,
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ operation, ...linqReactionOf(emoji) }),
    },
  );
  if (!res.ok) {
    throw new ChannelDeliveryError(res.status, "Linq refused the reaction");
  }
}

/** The native tapback an emoji reads as, or the emoji as a custom reaction. */
function linqReactionOf(emoji: string) {
  // An emoji may arrive without its variation selector and means the same.
  const bare = (value: string) => value.replaceAll("\uFE0F", "");
  const tapback = Object.entries(LINQ_TAPBACK_EMOJI).find(
    ([, spelling]) => bare(spelling) === bare(emoji),
  );
  return tapback
    ? { type: tapback[0] }
    : { type: "custom", custom_emoji: emoji };
}

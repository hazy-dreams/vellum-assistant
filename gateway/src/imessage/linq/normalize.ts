/**
 * Linq message → gateway inbound event.
 *
 * The same message reaches us two ways: the poller reads it from
 * `GET /v3/chats/{chatId}/messages`, and a webhook delivers it inside a
 * `message.received` envelope. The two shapes differ only in where they put
 * the chat id and the sender, so each is first read into one {@link LinqInbound}
 * and then normalized once. Which door a message came through can never change
 * what it becomes, so polling and webhooks dedupe against each other on the same
 * `externalMessageId`.
 *
 * Reactions, edits and poll votes arrive by webhook only: the message listing shows a
 * message as it stands now, not each change made to it.
 */

import { canonicalHandle } from "@vellumai/service-contracts/linq";
import { LINQ_TAPBACK_EMOJI } from "@vellumai/service-contracts/reactions";

import type {
  GatewayInboundAttachment,
  GatewayInboundEvent,
  InboundReplyTarget,
} from "../../channels/inbound-event.js";
import { splitText } from "../../util/split-text.js";
import {
  LinqEditedDataSchema,
  LinqMessageSchema,
  LinqPollVoteDataSchema,
  LinqReactionDataSchema,
  LinqReceivedDataSchema,
  LinqWebhookEnvelopeSchema,
  type LinqMessage,
  type LinqPart,
  type LinqService,
  type LinqWebhookEnvelope,
} from "./schemas.js";

export interface LinqReplyTarget {
  readonly messageId: string;
  /** Which bubble of the message, when Linq said. */
  readonly partIndex?: number;
}

/**
 * An edit as its webhook describes it: only the part that changed, without the
 * service the message travelled on. {@link withEdit} turns it into an inbound.
 */
export interface LinqEdit {
  readonly eventId: string;
  readonly editedMessageId: string;
  readonly chatId: string;
  readonly partIndex: number;
  readonly text: string;
  readonly editedAt: string;
  /** The webhook as received, kept for audit on the event. */
  readonly raw: Record<string, unknown>;
}

/** One inbound message, edit, reaction or poll vote, independent of how it reached us. */
export interface LinqInbound {
  /** One occurrence: Linq's message id, or the event id of anything else. */
  readonly messageId: string;
  readonly chatId: string;
  readonly isGroup: boolean;
  readonly isFromMe: boolean;
  /** Sender handle as Linq spelled it. */
  readonly handle: string;
  /** The service the message travelled on, when Linq said. */
  readonly service: LinqService | undefined;
  readonly parts: readonly LinqPart[];
  readonly sentAt: string | undefined;
  /** The message this one was sent as a reply to. */
  readonly replyTo?: LinqReplyTarget;
  /** Set when this is a new version of an earlier message. */
  readonly editedMessageId?: string;
  /** Set when this is a reaction to a message rather than a message. */
  readonly reaction?: {
    readonly op: "added" | "removed";
    /** Absent for a sticker or an image, which no emoji stands for. */
    readonly emoji: string | undefined;
    readonly targetMessageId: string;
  };
  /** Set when this is a vote in a poll rather than a message. */
  readonly vote?: {
    readonly pollMessageId: string;
    readonly optionId: string;
  };
  /** The provider payload as received, kept for audit on the event. */
  readonly raw: Record<string, unknown>;
}

/**
 * The transport an inbound arrived on, in our vocabulary. It travels as
 * `source.chatType`, which is what admission reads. Only an explicit iMessage
 * is `imessage`; anything else, including an absent service, is treated as
 * the spoofable case.
 */
export type IMessageTransport = "imessage" | "rcs" | "sms";

export function transportOf(
  service: LinqService | undefined,
): IMessageTransport {
  if (service === "iMessage") return "imessage";
  if (service === "RCS") return "rcs";
  return "sms";
}

export type IMessageDropReason =
  | "malformed"
  | "not_received"
  | "from_me"
  | "group_chat"
  | "unsupported_handle"
  | "unsupported_reaction"
  | "empty";

export type IMessageNormalization =
  | { readonly dropped: false; readonly event: GatewayInboundEvent }
  | { readonly dropped: true; readonly reason: IMessageDropReason };

/** Read a polled `Message` into a {@link LinqInbound}. */
export function fromPolledMessage(raw: unknown): LinqInbound | undefined {
  const parsed = LinqMessageSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const message = parsed.data;
  const handle = message.from_handle?.handle ?? message.from ?? undefined;
  if (!handle) return undefined;
  return {
    messageId: message.id,
    chatId: message.chat_id,
    // The message listing has no group flag; the poller only lists chats it
    // already classified as one-to-one, and passes that knowledge here.
    isGroup: false,
    isFromMe: message.is_from_me,
    handle,
    service: message.service ?? undefined,
    parts: message.parts ?? [],
    sentAt: message.sent_at ?? message.created_at,
    ...replyTargetOf(message.reply_to),
    raw: message,
  };
}

/**
 * Read a webhook envelope into a {@link LinqInbound}, or a {@link LinqEdit}
 * for an edit someone else made. Returns `"ignored"` for a well-formed event
 * of another type (delivery receipts, typing), so the
 * caller can acknowledge it without logging a malformed delivery.
 */
export function fromWebhookEnvelope(
  raw: unknown,
): LinqInbound | LinqEdit | "ignored" | undefined {
  const envelope = LinqWebhookEnvelopeSchema.safeParse(raw);
  if (!envelope.success) return undefined;
  if (envelope.data.event_type === "reaction.added") {
    return reactionOf(envelope.data, "added");
  }
  if (envelope.data.event_type === "reaction.removed") {
    return reactionOf(envelope.data, "removed");
  }
  if (envelope.data.event_type === "message.edited") {
    return editOf(envelope.data);
  }
  if (envelope.data.event_type === "poll.vote.added") {
    return voteOf(envelope.data);
  }
  if (envelope.data.event_type !== "message.received") return "ignored";
  const data = LinqReceivedDataSchema.safeParse(envelope.data.data);
  if (!data.success) return undefined;
  const message = data.data;
  return {
    messageId: message.id,
    chatId: message.chat.id,
    isGroup: message.chat.is_group !== false,
    isFromMe:
      message.direction === "outbound" || message.sender_handle.is_me === true,
    handle: message.sender_handle.handle,
    service: message.service ?? undefined,
    parts: message.parts ?? [],
    sentAt: message.sent_at ?? undefined,
    ...replyTargetOf(message.reply_to),
    raw: envelope.data,
  };
}

function replyTargetOf(
  replyTo: LinqMessage["reply_to"],
): Pick<LinqInbound, "replyTo"> {
  if (!replyTo) {
    return {};
  }
  return {
    replyTo: {
      messageId: replyTo.message_id,
      ...(typeof replyTo.part_index === "number"
        ? { partIndex: replyTo.part_index }
        : {}),
    },
  };
}

function editOf(
  envelope: LinqWebhookEnvelope,
): LinqEdit | "ignored" | undefined {
  const parsed = LinqEditedDataSchema.safeParse(envelope.data);
  if (!parsed.success) {
    return undefined;
  }
  const { id, direction, chat, part, edited_at } = parsed.data;
  if (direction === "outbound") {
    return "ignored";
  }
  return {
    eventId: envelope.event_id,
    editedMessageId: id,
    chatId: chat.id,
    partIndex: part.index,
    text: part.text,
    editedAt: edited_at,
    raw: envelope,
  };
}

/**
 * The edited message as a new inbound: Linq's stored copy with the edited part
 * replaced. Undefined when the copy isn't the message the edit names.
 */
export function withEdit(
  message: LinqInbound | undefined,
  edit: LinqEdit,
): LinqInbound | undefined {
  if (
    message?.messageId !== edit.editedMessageId ||
    message.chatId !== edit.chatId ||
    message.parts[edit.partIndex]?.type !== "text"
  ) {
    return undefined;
  }
  return {
    ...message,
    messageId: edit.eventId,
    editedMessageId: edit.editedMessageId,
    raw: edit.raw,
    parts: message.parts.map((part, index) =>
      index === edit.partIndex ? { type: "text", value: edit.text } : part,
    ),
  };
}

function reactionOf(
  envelope: LinqWebhookEnvelope,
  op: "added" | "removed",
): LinqInbound | undefined {
  const parsed = LinqReactionDataSchema.safeParse(envelope.data);
  if (!parsed.success) {
    return undefined;
  }
  const data = parsed.data;
  const tapbacks: Record<string, string | undefined> = LINQ_TAPBACK_EMOJI;
  return {
    messageId: envelope.event_id,
    chatId: data.chat_id,
    // The event has no group flag; ingress admits only the pinned chat, which
    // startup verified as one-to-one.
    isGroup: false,
    isFromMe: data.is_from_me || data.from_handle.is_me === true,
    handle: data.from_handle.handle,
    service: data.service ?? undefined,
    parts: [],
    sentAt: data.reacted_at ?? envelope.created_at,
    reaction: {
      op,
      emoji: tapbacks[data.reaction_type] ?? data.custom_emoji ?? undefined,
      targetMessageId: data.message_id,
    },
    raw: envelope,
  };
}

function voteOf(envelope: LinqWebhookEnvelope): LinqInbound | undefined {
  const parsed = LinqPollVoteDataSchema.safeParse(envelope.data);
  if (!parsed.success) {
    return undefined;
  }
  const data = parsed.data;
  return {
    messageId: envelope.event_id,
    chatId: data.chat.id,
    // Linq may leave the group flag out; ingress admits only the pinned chat,
    // which startup verified as one-to-one.
    isGroup: data.chat.is_group === true,
    isFromMe: data.direction !== "inbound" || data.sender_handle.is_me === true,
    handle: data.sender_handle.handle,
    service: data.service ?? undefined,
    parts: [],
    sentAt: envelope.created_at,
    vote: { pollMessageId: data.message_id, optionId: data.option_id },
    raw: envelope,
  };
}

function attachmentType(
  mimeType: string | null | undefined,
): GatewayInboundAttachment["type"] {
  if (!mimeType) return "document";
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "video";
  if (mimeType.startsWith("audio/")) return "audio";
  return "document";
}

/**
 * What a part says in text. One the channel can't read becomes a note, so the
 * assistant knows something was sent.
 */
function partText(part: LinqPart): string {
  switch (part.type) {
    case "text":
    case "link":
      return part.value;
    case "app_clip":
      return [part.title, part.value].filter(Boolean).join("\n");
    case "imessage_app": {
      const { caption, subcaption } = part.layout ?? {};
      const label = [caption, subcaption].filter(Boolean).join(", ");
      return `[${part.app.name} card] ${label || part.fallback_text || ""}`
        .trim()
        .concat(`\n${part.url}`);
    }
    default: {
      const kind = part.type === "other" ? part.kind : part.type;
      return `[The user sent something iMessage can't pass on here (${kind}). Ask what it was if it matters.]`;
    }
  }
}

/** Long enough to recognize a bubble by, short enough not to repeat it. */
const MAX_QUOTE_CHARS = 500;

/** Describe the message a reply was made to, or just the bubble it names. */
export function quoteOf(
  message: LinqInbound,
  partIndex?: number,
): InboundReplyTarget {
  const part = partIndex === undefined ? undefined : message.parts[partIndex];
  const text = (part ? [part] : message.parts)
    .map(quotedPartText)
    .join("\n\n")
    .trim();
  const [start, rest] = splitText(text, MAX_QUOTE_CHARS);
  return {
    fromAssistant: message.isFromMe,
    ...(text ? { text: rest ? `${start}…` : text } : {}),
  };
}

function quotedPartText(part: LinqPart): string {
  if (part.type === "media") {
    const type = attachmentType(part.mime_type);
    return part.filename ? `[${type}: ${part.filename}]` : `[${type}]`;
  }
  return part.type === "other" ? `[${part.kind}]` : partText(part);
}

/**
 * Turn one {@link LinqInbound} into the gateway's inbound event.
 *
 * Parts are joined with blank lines, the way they read on the phone.
 * Media parts become attachments addressed by their CDN url; downloading
 * them is the ingress handler's job. Group chats and our own echoes are
 * dropped here: the home line is one-to-one by design.
 */
export function normalizeLinqInbound(
  inbound: LinqInbound,
  receivedAt: Date = new Date(),
): IMessageNormalization {
  if (inbound.isFromMe) return { dropped: true, reason: "from_me" };
  if (inbound.isGroup) return { dropped: true, reason: "group_chat" };

  const actorExternalId = canonicalHandle(inbound.handle);
  if (!actorExternalId) {
    return { dropped: true, reason: "unsupported_handle" };
  }

  const base = {
    version: "v1" as const,
    sourceChannel: "imessage" as const,
    receivedAt: receivedAt.toISOString(),
    actor: { actorExternalId },
    raw: inbound.raw,
  };
  const source = {
    chatType: transportOf(inbound.service),
    conversationType: "dm" as const,
    isDirectMessage: true,
    ...(inbound.sentAt ? { sentAt: inbound.sentAt } : {}),
  };

  if (inbound.reaction) {
    const { op, emoji, targetMessageId } = inbound.reaction;
    if (!emoji) {
      return { dropped: true, reason: "unsupported_reaction" };
    }
    return {
      dropped: false,
      event: {
        ...base,
        message: {
          eventKind: "reaction",
          content: "",
          conversationExternalId: inbound.chatId,
          externalMessageId: inbound.messageId,
          reaction: {
            op,
            emoji,
            emojiKind: "unicode",
            emojiName: emoji,
            targetMessageId,
          },
        },
        source: {
          ...source,
          updateId: targetMessageId,
          messageId: targetMessageId,
        },
      },
    };
  }

  if (inbound.vote) {
    const { pollMessageId, optionId } = inbound.vote;
    const callbackData = `poll:${pollMessageId}:${optionId}`;
    return {
      dropped: false,
      event: {
        ...base,
        message: {
          eventKind: "button",
          // Empty, so a vote can never be read as a typed answer.
          content: "",
          conversationExternalId: inbound.chatId,
          externalMessageId: inbound.messageId,
          callbackData,
        },
        source: {
          ...source,
          updateId: inbound.messageId,
          messageId: pollMessageId,
        },
      },
    };
  }

  const text: string[] = [];
  const attachments: GatewayInboundAttachment[] = [];
  for (const part of inbound.parts) {
    if (part.type === "media" && part.url) {
      // The assistant already stored the files of a message being edited.
      if (inbound.editedMessageId) continue;
      attachments.push({
        type: attachmentType(part.mime_type),
        fileId: part.url,
        ...(part.filename ? { fileName: part.filename } : {}),
        ...(part.mime_type ? { mimeType: part.mime_type } : {}),
        ...(typeof part.size_bytes === "number"
          ? { fileSize: part.size_bytes }
          : {}),
      });
    } else {
      const said = partText(part);
      if (said.trim().length > 0) text.push(said);
    }
  }

  const content = text.join("\n\n");
  if (content.length === 0 && attachments.length === 0) {
    return { dropped: true, reason: "empty" };
  }

  return {
    dropped: false,
    event: {
      ...base,
      message: {
        eventKind: inbound.editedMessageId ? "edit" : "message",
        content,
        conversationExternalId: inbound.chatId,
        externalMessageId: inbound.messageId,
        ...(attachments.length > 0 ? { attachments } : {}),
      },
      source: {
        ...source,
        updateId: inbound.messageId,
        messageId: inbound.editedMessageId ?? inbound.messageId,
      },
    },
  };
}

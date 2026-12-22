import { describe, expect, it } from "bun:test";

import type { GatewayInboundEvent } from "../../channels/inbound-event.js";
import {
  fromPolledMessage,
  fromWebhookEnvelope,
  normalizeLinqInbound,
  quoteOf,
  transportOf,
  withEdit,
  type IMessageNormalization,
  type LinqEdit,
  type LinqInbound,
} from "./normalize.js";

const LINE = "+12025551234";
const GUARDIAN = "+15555550123";
const RECEIVED_AT = new Date("2026-11-12T05:00:00.000Z");

/** Linq's documented `message.received` example, version 2026-02-03. */
function receivedEnvelope(overrides?: {
  eventType?: string;
  isGroup?: boolean;
  service?: string | null;
  senderHandle?: string;
  senderIsMe?: boolean;
  direction?: string;
  parts?: unknown[];
  replyTo?: unknown;
}): unknown {
  return {
    api_version: "v3",
    webhook_version: "2026-02-03",
    event_type: overrides?.eventType ?? "message.received",
    event_id: "2915e81c-5068-4796-ace2-21d2c94ad298",
    created_at: "2026-02-05T19:31:13.736444093Z",
    trace_id: "8af9171a45022df2eb74ba4e4c83be0f",
    partner_id: "your-partner-id",
    data: {
      chat: {
        id: "8f392755-6865-4b18-880a-227f9d8b458f",
        is_group: overrides?.isGroup ?? false,
        owner_handle: {
          handle: LINE,
          id: "6d6c617f-187a-4dcd-a0d5-988347a8c092",
          is_me: true,
          joined_at: "2026-01-04T05:48:51.321469Z",
          left_at: null,
          service: "iMessage",
          status: "active",
        },
        health_status: { status: "HEALTHY" },
      },
      id: "89e3566e-1d13-49e5-a8ee-48490d5bfeb7",
      direction: overrides?.direction ?? "inbound",
      sender_handle: {
        handle: overrides?.senderHandle ?? GUARDIAN,
        id: "e604375a-5913-483a-8278-c631e8f0ffda",
        is_me: overrides?.senderIsMe ?? false,
        joined_at: "2026-01-04T05:48:51.321469Z",
        left_at: null,
        service: "iMessage",
        status: "active",
      },
      parts: overrides?.parts ?? [{ type: "text", value: "Hello!" }],
      effect: null,
      reply_to: overrides?.replyTo ?? null,
      sent_at: "2026-02-05T19:31:13.074Z",
      delivered_at: null,
      read_at: null,
      service:
        overrides?.service === undefined ? "iMessage" : overrides.service,
    },
  };
}

/** Linq's documented `reaction.added` example, version 2026-02-03. */
function reactionEnvelope(
  overrides?: Record<string, unknown>,
  eventType = "reaction.added",
): unknown {
  return {
    api_version: "v3",
    webhook_version: "2026-02-03",
    event_type: eventType,
    event_id: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
    created_at: "2025-11-23T17:35:00.000Z",
    trace_id: "abc123def456",
    partner_id: "your-partner-id",
    data: {
      chat_id: "550e8400-e29b-41d4-a716-446655440000",
      message_id: "550e8400-e29b-41d4-a716-446655440001",
      part_index: 0,
      reaction_id: "9f8b1c2d-3e4f-5061-7283-94a5b6c7d8e9",
      reaction_type: "love",
      custom_emoji: null,
      is_from_me: false,
      from: GUARDIAN,
      from_handle: {
        id: "550e8400-e29b-41d4-a716-446655440011",
        handle: GUARDIAN,
        is_me: false,
        service: "iMessage",
        status: "active",
        joined_at: "2025-11-23T17:30:00.000Z",
        left_at: null,
      },
      service: "iMessage",
      reacted_at: "2025-11-23T17:35:00.000Z",
      sticker: null,
      ...overrides,
    },
  };
}

/** A `Message` as `GET /v3/chats/{chatId}/messages` returns it. */
function polledMessage(overrides?: Record<string, unknown>): unknown {
  return {
    id: "89e3566e-1d13-49e5-a8ee-48490d5bfeb7",
    chat_id: "8f392755-6865-4b18-880a-227f9d8b458f",
    service: "iMessage",
    preferred_service: null,
    from: GUARDIAN,
    from_handle: {
      id: "e604375a-5913-483a-8278-c631e8f0ffda",
      handle: GUARDIAN,
      service: "iMessage",
      joined_at: "2026-01-04T05:48:51.321469Z",
    },
    parts: [{ type: "text", value: "Hello!" }],
    is_from_me: false,
    is_delivered: false,
    is_read: false,
    delivery_status: "delivered",
    created_at: "2026-02-05T19:31:12.892Z",
    updated_at: "2026-02-05T19:31:13.712Z",
    sent_at: "2026-02-05T19:31:13.074Z",
    ...overrides,
  };
}

function inboundOf(raw: unknown): LinqInbound {
  const inbound = fromWebhookEnvelope(raw);
  if (
    inbound === undefined ||
    inbound === "ignored" ||
    "partIndex" in inbound
  ) {
    throw new Error(`expected a message, got ${String(inbound)}`);
  }
  return inbound;
}

function eventOf(result: IMessageNormalization): GatewayInboundEvent {
  if (result.dropped) {
    throw new Error(`expected an event, got drop: ${result.reason}`);
  }
  return result.event;
}

describe("transportOf", () => {
  it("reads only an explicit iMessage as iMessage", () => {
    expect(transportOf("iMessage")).toBe("imessage");
    expect(transportOf("RCS")).toBe("rcs");
    expect(transportOf("SMS")).toBe("sms");
    expect(transportOf(undefined)).toBe("sms");
  });
});

describe("fromWebhookEnvelope", () => {
  it("ignores well-formed events that are not received messages", () => {
    expect(
      fromWebhookEnvelope(receivedEnvelope({ eventType: "message.delivered" })),
    ).toBe("ignored");
  });

  it("rejects malformed payloads", () => {
    expect(fromWebhookEnvelope({})).toBeUndefined();
    expect(
      fromWebhookEnvelope({
        event_type: "message.received",
        event_id: "e1",
        data: { id: "m1" },
      }),
    ).toBeUndefined();
  });
});

describe("normalizeLinqInbound", () => {
  it("normalizes Linq's documented message.received example", () => {
    const event = eventOf(
      normalizeLinqInbound(inboundOf(receivedEnvelope()), RECEIVED_AT),
    );
    expect(event.sourceChannel).toBe("imessage");
    expect(event.receivedAt).toBe(RECEIVED_AT.toISOString());
    expect(event.message).toEqual({
      eventKind: "message",
      content: "Hello!",
      conversationExternalId: "8f392755-6865-4b18-880a-227f9d8b458f",
      externalMessageId: "89e3566e-1d13-49e5-a8ee-48490d5bfeb7",
    });
    expect(event.actor).toEqual({ actorExternalId: GUARDIAN });
    expect(event.source.chatType).toBe("imessage");
    expect(event.source.conversationType).toBe("dm");
    expect(event.source.sentAt).toBe("2026-02-05T19:31:13.074Z");
  });

  it("produces the same event whether a message was polled or pushed", () => {
    const pushed = eventOf(
      normalizeLinqInbound(inboundOf(receivedEnvelope()), RECEIVED_AT),
    );
    const polledInbound = fromPolledMessage(polledMessage());
    expect(polledInbound).toBeDefined();
    const polled = eventOf(normalizeLinqInbound(polledInbound!, RECEIVED_AT));
    expect(polled.message).toEqual(pushed.message);
    expect(polled.actor).toEqual(pushed.actor);
    expect(polled.source.chatType).toBe(pushed.source.chatType);
    expect(polled.source.sentAt).toBe(pushed.source.sentAt);
  });

  it("marks SMS and service-less messages as the spoofable transport", () => {
    const sms = eventOf(
      normalizeLinqInbound(inboundOf(receivedEnvelope({ service: "SMS" }))),
    );
    expect(sms.source.chatType).toBe("sms");

    const polled = fromPolledMessage(
      polledMessage({
        service: null,
        from_handle: {
          id: "h",
          handle: GUARDIAN,
          service: "SMS",
          joined_at: "x",
        },
      }),
    );
    expect(eventOf(normalizeLinqInbound(polled!)).source.chatType).toBe("sms");
  });

  it("drops our own outbound echoes", () => {
    expect(
      normalizeLinqInbound(
        inboundOf(
          receivedEnvelope({ direction: "outbound", senderIsMe: true }),
        ),
      ),
    ).toEqual({ dropped: true, reason: "from_me" });
    expect(
      normalizeLinqInbound(
        fromPolledMessage(polledMessage({ is_from_me: true }))!,
      ),
    ).toEqual({ dropped: true, reason: "from_me" });
  });

  it("drops group chats", () => {
    expect(
      normalizeLinqInbound(inboundOf(receivedEnvelope({ isGroup: true }))),
    ).toEqual({ dropped: true, reason: "group_chat" });
  });

  it("drops senders whose handle cannot be a trust identity", () => {
    expect(
      normalizeLinqInbound(
        inboundOf(receivedEnvelope({ senderHandle: "short-code-1234" })),
      ),
    ).toEqual({ dropped: true, reason: "unsupported_handle" });
  });

  it("joins text parts and carries media as attachments", () => {
    const event = eventOf(
      normalizeLinqInbound(
        inboundOf(
          receivedEnvelope({
            parts: [
              { type: "text", value: "look at luna" },
              {
                type: "media",
                id: "f13dda7d",
                url: "https://cdn.linqapp.com/attachments/f13dda7d/photo.jpg",
                filename: "photo.jpg",
                mime_type: "image/jpeg",
                size_bytes: 245678,
              },
              { type: "text", value: "she is so round" },
              { type: "link", value: "https://example.com" },
            ],
          }),
        ),
      ),
    );
    expect(event.message.content).toBe(
      "look at luna\n\nshe is so round\n\nhttps://example.com",
    );
    expect(event.message.attachments).toEqual([
      {
        type: "image",
        fileId: "https://cdn.linqapp.com/attachments/f13dda7d/photo.jpg",
        fileName: "photo.jpg",
        mimeType: "image/jpeg",
        fileSize: 245678,
      },
    ]);
  });

  it("reads links and cards as text, and says when it can't read a part", () => {
    const contentOf = (part: Record<string, unknown>) =>
      eventOf(
        normalizeLinqInbound(inboundOf(receivedEnvelope({ parts: [part] }))),
      ).message.content;
    const card = {
      type: "imessage_app",
      app: { name: "Example Game", team_id: "A1B2C3D4E5" },
      url: "https://example.com/game",
    };

    expect(contentOf({ type: "link", value: "https://example.com" })).toBe(
      "https://example.com",
    );
    expect(
      contentOf({
        type: "app_clip",
        value: "https://example.com/clip",
        title: "Pay Example",
      }),
    ).toBe("Pay Example\nhttps://example.com/clip");
    expect(
      contentOf({
        ...card,
        layout: { caption: "Your move", subcaption: null },
      }),
    ).toBe("[Example Game card] Your move\nhttps://example.com/game");
    expect(
      contentOf({ ...card, layout: {}, fallback_text: "Open the game" }),
    ).toBe("[Example Game card] Open the game\nhttps://example.com/game");
    expect(contentOf({ ...card, layout: null })).toBe(
      "[Example Game card]\nhttps://example.com/game",
    );
    expect(contentOf({ type: "hologram" })).toContain("(hologram)");
    expect(contentOf({ type: "link" })).toContain("(link)");
    expect(contentOf({ type: "media" })).toContain("(media)");
  });

  it("drops messages with nothing to say", () => {
    expect(
      normalizeLinqInbound(
        inboundOf(receivedEnvelope({ parts: [{ type: "text", value: "  " }] })),
      ),
    ).toEqual({ dropped: true, reason: "empty" });
  });
});

describe("replies", () => {
  const replyTo = { message_id: "earlier-1", part_index: 1 };

  it("reads the same target whether the reply was polled or pushed", () => {
    const expected = { messageId: "earlier-1", partIndex: 1 };
    expect(inboundOf(receivedEnvelope({ replyTo })).replyTo).toEqual(expected);
    expect(
      fromPolledMessage(polledMessage({ reply_to: replyTo }))?.replyTo,
    ).toEqual(expected);
    expect(inboundOf(receivedEnvelope()).replyTo).toBeUndefined();
  });

  it("keeps a message whose target is unreadable", () => {
    const inbound = inboundOf(receivedEnvelope({ replyTo: { odd: true } }));
    expect(inbound.replyTo).toBeUndefined();
    expect(inbound.parts).toHaveLength(1);
  });

  it("quotes the bubble a reply names, or the whole message", () => {
    const message = fromPolledMessage(
      polledMessage({
        is_from_me: true,
        parts: [
          { type: "text", value: "look at this" },
          { type: "media", mime_type: "image/png", filename: "cat.png" },
        ],
      }),
    )!;
    expect(quoteOf(message, 1)).toEqual({
      fromAssistant: true,
      text: "[image: cat.png]",
    });
    expect(quoteOf(message).text).toBe("look at this\n\n[image: cat.png]");
  });

  it("never cuts an emoji in half when it shortens a quote", () => {
    const value = `${"a".repeat(499)}\u{1F600} and more`;
    const message = fromPolledMessage(
      polledMessage({ parts: [{ type: "text", value }] }),
    )!;
    expect(quoteOf(message).text).toBe(`${"a".repeat(499)}…`);
  });

  it("shortens a long quote", () => {
    const message = fromPolledMessage(
      polledMessage({ parts: [{ type: "text", value: "a".repeat(2_000) }] }),
    )!;
    expect(quoteOf(message)).toEqual({
      fromAssistant: false,
      text: `${"a".repeat(500)}…`,
    });
  });
});

describe("captured live delivery", () => {
  /**
   * A real `message.received` captured from the relay on 2026-11-12, with the
   * phone numbers, ids and device hash replaced. It differs from the documented
   * example in ways that matter to a tolerant parser: every part carries five
   * extra null fields, and the top level adds device and retention fields the
   * reference does not list.
   */
  const captured = {
    api_version: "v3",
    webhook_version: "2026-02-03",
    event_type: "message.received",
    event_id: "00000000-0000-4000-8000-000000000001",
    created_at: "2026-11-12T05:58:08.478796709Z",
    trace_id: "a9ae8992a17a95c27b318b4ee8ec73aa",
    partner_id: "00000000-0000-4000-8000-000000000002",
    data: {
      chat: {
        health_status: {
          doc_url:
            "https://docs.linqapp.com/channel/imessage/guides/chats/chat-health#healthy",
          status: "HEALTHY",
          updated_at: "2026-11-12T05:58:08.470575Z",
        },
        id: "00000000-0000-4000-8000-000000000003",
        is_group: false,
        owner_handle: {
          handle: LINE,
          id: "00000000-0000-4000-8000-000000000004",
          is_me: true,
          joined_at: "2026-11-12T05:58:08.39163Z",
          left_at: null,
          line_type: "iMessage",
          service: "iMessage",
          status: "active",
        },
      },
      delivered_at: null,
      device_first_seen_at: "2026-11-12T05:58:08.440588Z",
      device_id: "0".repeat(64),
      device_status: "first_contact",
      direction: "inbound",
      effect: null,
      id: "00000000-0000-4000-8000-000000000005",
      idempotency_key: null,
      parts: [
        {
          inline_stickers: null,
          mention: null,
          mention_range: null,
          mentions: null,
          text_decorations: null,
          type: "text",
          value: "Hi",
        },
      ],
      preferred_service: null,
      read_at: null,
      reply_to: null,
      sender_handle: {
        handle: GUARDIAN,
        id: "00000000-0000-4000-8000-000000000006",
        is_me: false,
        joined_at: "2026-11-12T05:58:08.39163Z",
        left_at: null,
        service: "iMessage",
        status: "active",
      },
      sent_at: "2026-11-12T05:58:04.513Z",
      service: "iMessage",
      zero_retention: false,
    },
  };

  it("normalizes to an iMessage DM from the sender handle", () => {
    const result = normalizeLinqInbound(inboundOf(captured), RECEIVED_AT);
    if (result.dropped) throw new Error(`dropped: ${result.reason}`);
    expect(result.event.actor.actorExternalId).toBe(GUARDIAN);
    expect(result.event.message.content).toBe("Hi");
    expect(result.event.message.conversationExternalId).toBe(
      "00000000-0000-4000-8000-000000000003",
    );
    expect(result.event.message.externalMessageId).toBe(
      "00000000-0000-4000-8000-000000000005",
    );
    expect(result.event.source.chatType).toBe("imessage");
  });
});

describe("poll votes", () => {
  const envelope = (overrides?: Record<string, unknown>) => ({
    event_type: "poll.vote.added",
    event_id: "vote-event-1",
    created_at: "2026-11-23T17:35:00.000Z",
    data: {
      message_id: "poll-1",
      direction: "inbound",
      chat: { id: "chat-1", is_group: null },
      sender_handle: { handle: GUARDIAN, is_me: false },
      option_id: "opt-a",
      service: "iMessage",
      ...overrides,
    },
  });

  it("reads one as a press of the option on its poll", () => {
    const result = normalizeLinqInbound(inboundOf(envelope()));
    expect(result.dropped).toBe(false);
    if (result.dropped) {
      return;
    }
    expect(result.event.message).toMatchObject({
      eventKind: "button",
      content: "",
      callbackData: "poll:poll-1:opt-a",
      externalMessageId: "vote-event-1",
      conversationExternalId: "chat-1",
    });
    expect(result.event.source).toMatchObject({
      chatType: "imessage",
      messageId: "poll-1",
    });
  });

  it("never counts the assistant's own vote, a group's, or a withdrawn one", () => {
    for (const overrides of [
      { direction: "outbound" },
      { sender_handle: { handle: GUARDIAN, is_me: true } },
      { chat: { id: "chat-1", is_group: true } },
    ]) {
      expect(normalizeLinqInbound(inboundOf(envelope(overrides))).dropped).toBe(
        true,
      );
    }
    expect(
      fromWebhookEnvelope({ ...envelope(), event_type: "poll.vote.removed" }),
    ).toBe("ignored");
  });
});

describe("reactions", () => {
  it("normalizes Linq's documented reaction.added example", () => {
    const inbound = inboundOf(reactionEnvelope());
    expect(inbound.sentAt).toBe("2025-11-23T17:35:00.000Z");
    const event = eventOf(normalizeLinqInbound(inbound, RECEIVED_AT));
    expect(event.message).toEqual({
      eventKind: "reaction",
      content: "",
      conversationExternalId: "550e8400-e29b-41d4-a716-446655440000",
      externalMessageId: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      reaction: {
        op: "added",
        emoji: "\u2764\uFE0F",
        emojiKind: "unicode",
        emojiName: "\u2764\uFE0F",
        targetMessageId: "550e8400-e29b-41d4-a716-446655440001",
      },
    });
    expect(event.actor).toEqual({ actorExternalId: GUARDIAN });
    expect(event.source).toMatchObject({
      messageId: "550e8400-e29b-41d4-a716-446655440001",
      chatType: "imessage",
      isDirectMessage: true,
    });
  });

  it("reads a removal and a custom emoji", () => {
    const event = eventOf(
      normalizeLinqInbound(
        inboundOf(
          reactionEnvelope(
            { reaction_type: "custom", custom_emoji: "\u{1F60D}" },
            "reaction.removed",
          ),
        ),
      ),
    );
    expect(event.message.reaction).toMatchObject({
      op: "removed",
      emoji: "\u{1F60D}",
    });
  });

  it("drops stickers and image reactions, which have no emoji", () => {
    for (const reaction_type of ["sticker", "custom"]) {
      expect(
        normalizeLinqInbound(inboundOf(reactionEnvelope({ reaction_type }))),
      ).toEqual({ dropped: true, reason: "unsupported_reaction" });
    }
  });

  it("drops the echo of the assistant's own reaction", () => {
    expect(
      normalizeLinqInbound(inboundOf(reactionEnvelope({ is_from_me: true }))),
    ).toEqual({ dropped: true, reason: "from_me" });
  });

  it("rejects a reaction that names no message", () => {
    expect(
      fromWebhookEnvelope(reactionEnvelope({ message_id: undefined })),
    ).toBeUndefined();
  });
});

describe("edits", () => {
  const MESSAGE_ID = "89e3566e-1d13-49e5-a8ee-48490d5bfeb7";
  const image = {
    type: "media",
    url: "https://cdn.test/a.png",
    mime_type: "image/png",
  };

  function editedEnvelope(overrides?: Record<string, unknown>): unknown {
    return {
      webhook_version: "2026-02-03",
      event_type: "message.edited",
      event_id: "edit-event-1",
      created_at: "2026-02-05T19:33:00.000Z",
      data: {
        chat: { id: "8f392755-6865-4b18-880a-227f9d8b458f", is_group: false },
        id: MESSAGE_ID,
        direction: "inbound",
        edited_at: "2026-02-05T19:32:59.000Z",
        part: { index: 1, text: "Hello, edited" },
        sender_handle: { handle: GUARDIAN, service: "iMessage" },
        ...overrides,
      },
    };
  }

  it("turns an edit into a new version of the stored message", () => {
    const edit = fromWebhookEnvelope(editedEnvelope()) as LinqEdit;
    const stored = fromPolledMessage(
      polledMessage({ parts: [image, { type: "text", value: "Hello!" }] }),
    );
    const event = eventOf(
      normalizeLinqInbound(withEdit(stored, edit)!, RECEIVED_AT),
    );
    expect(event.message).toEqual({
      eventKind: "edit",
      content: "Hello, edited",
      conversationExternalId: "8f392755-6865-4b18-880a-227f9d8b458f",
      externalMessageId: "edit-event-1",
    });
    expect(event.source.messageId).toBe(MESSAGE_ID);
    expect(event.source.chatType).toBe("imessage");
    expect(event.raw).toEqual(editedEnvelope() as Record<string, unknown>);
  });

  it("applies an edit only to the text part and message it names", () => {
    const edit = fromWebhookEnvelope(editedEnvelope()) as LinqEdit;
    for (const overrides of [
      {},
      { parts: [{ type: "text", value: "Hello!" }, image] },
      { id: "another-message", parts: [image, { type: "text", value: "a" }] },
      { chat_id: "another-chat", parts: [image, { type: "text", value: "a" }] },
    ]) {
      expect(
        withEdit(fromPolledMessage(polledMessage(overrides)), edit),
      ).toBeUndefined();
    }
  });

  it("ignores the assistant's own edits and rejects unreadable ones", () => {
    expect(fromWebhookEnvelope(editedEnvelope({ direction: "outbound" }))).toBe(
      "ignored",
    );
    expect(
      fromWebhookEnvelope(editedEnvelope({ part: undefined })),
    ).toBeUndefined();
  });
});

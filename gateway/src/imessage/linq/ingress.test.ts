import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { eq } from "drizzle-orm";
import pino from "pino";

import "../../__tests__/test-preload.js";
import { createConversationTaskQueue } from "../../channels/conversation-queue.js";
import type { GatewayConfig } from "../../config.js";
import {
  getGatewayDb,
  initGatewayDb,
  resetGatewayDb,
} from "../../db/connection.js";
import {
  contactChannels,
  contacts,
  inboundSeenEvents,
} from "../../db/schema.js";
import type {
  HandleInboundOptions,
  InboundResult,
} from "../../handlers/handle-inbound.js";
import type { GatewayInboundEvent } from "../../types.js";
import { createLinqIngress, reachedAnOutcome } from "./ingress.js";
import type { LinqInbound } from "./normalize.js";

const GUARDIAN = "+12025550142";
const config = {
  gatewayInternalBaseUrl: "http://gateway.test",
} as GatewayConfig;
const log = pino({ level: "silent" });

function inbound(overrides?: Partial<LinqInbound>): LinqInbound {
  return {
    messageId: "msg-1",
    chatId: "chat-1",
    isGroup: false,
    isFromMe: false,
    handle: GUARDIAN,
    service: "iMessage",
    parts: [{ type: "text", value: "hello there" }],
    sentAt: "2026-11-12T05:58:04.513Z",
    raw: {},
    ...overrides,
  };
}

function reaction(overrides?: Partial<LinqInbound>): LinqInbound {
  return inbound({
    messageId: "event-1",
    parts: [],
    reaction: { op: "added", emoji: "\u{1F44D}", targetMessageId: "msg-1" },
    ...overrides,
  });
}

function harness(
  result: InboundResult | Error = { forwarded: true, rejected: false },
) {
  const calls: {
    event: GatewayInboundEvent;
    options?: HandleInboundOptions;
  }[] = [];
  let next = result;
  const ingress = createLinqIngress({
    config,
    log,
    chatId: "chat-1",
    guardianHandle: GUARDIAN,
    queue: createConversationTaskQueue(),
    notifyRecordActivity: () => {},
    deliver: async (_config, event, options) => {
      calls.push({ event, options });
      if (next instanceof Error) throw next;
      return next;
    },
  });
  return {
    ingress,
    calls,
    setResult: (r: InboundResult | Error) => {
      next = r;
    },
  };
}

beforeAll(async () => {
  resetGatewayDb();
  await initGatewayDb();
  const db = getGatewayDb();
  const now = Date.now();
  db.insert(contacts)
    .values({
      id: "guardian-contact",
      displayName: "Alice",
      role: "guardian",
      principalId: "principal-1",
      createdAt: now,
      updatedAt: now,
    })
    .run();
  db.insert(contactChannels)
    .values({
      id: "guardian-channel",
      contactId: "guardian-contact",
      type: "imessage",
      address: GUARDIAN,
      externalChatId: "chat-1",
      status: "active",
      policy: "allow",
      verifiedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .run();
});

afterAll(() => {
  resetGatewayDb();
});

beforeEach(() => {
  getGatewayDb().delete(inboundSeenEvents).run();
  getGatewayDb()
    .update(contactChannels)
    .set({ status: "active" })
    .where(eq(contactChannels.id, "guardian-channel"))
    .run();
});

describe("Linq ingress", () => {
  it("hands an iMessage to the gateway pipeline with the iMessage reply route", async () => {
    const h = harness();
    expect(await h.ingress(inbound())).toBe("handled");

    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.event.message.content).toBe("hello there");
    expect(h.calls[0]!.options).toEqual({
      replyCallbackUrl: "http://gateway.test/deliver/imessage?chatId=chat-1",
    });
  });

  it("drops SMS, unknown transports, other chats, and other senders before forwarding", async () => {
    const h = harness();
    for (const overrides of [
      { service: "SMS" as const },
      { service: "RCS" as const },
      { service: undefined },
      { chatId: "chat-2" },
      { handle: "+12025550100" },
    ]) {
      expect(await h.ingress(inbound(overrides))).toBe("handled");
    }
    expect(h.calls).toHaveLength(0);
  });

  it("hands over each reaction once, including the same one added again", async () => {
    const h = harness();
    expect(await h.ingress(reaction())).toBe("handled");
    expect(await h.ingress(reaction())).toBe("handled");
    expect(await h.ingress(reaction({ messageId: "event-2" }))).toBe("handled");
    expect(h.calls.map(({ event }) => event.message.reaction?.emoji)).toEqual([
      "\u{1F44D}",
      "\u{1F44D}",
    ]);
  });

  it("holds reactions to the same transport, chat and sender checks", async () => {
    const h = harness();
    for (const overrides of [
      { service: "SMS" as const },
      { service: "RCS" as const },
      { service: undefined },
      { chatId: "chat-2" },
      { handle: "+12025550100" },
      { isFromMe: true },
    ]) {
      expect(await h.ingress(reaction(overrides))).toBe("handled");
    }
    getGatewayDb()
      .update(contactChannels)
      .set({ status: "revoked" })
      .where(eq(contactChannels.id, "guardian-channel"))
      .run();
    expect(await h.ingress(reaction())).toBe("handled");
    expect(h.calls).toHaveLength(0);
  });

  it("does not forward media or other non-text parts, even with a caption", async () => {
    const h = harness();
    const caption = { type: "text", value: "caption" } as const;
    const photo = {
      type: "media",
      url: "https://example.invalid/photo.jpg",
    } as const;
    for (const [index, parts] of [
      [photo],
      [caption, photo],
      [caption, { type: "media" } as const],
      [caption, { type: "other", kind: "app_card" } as const],
    ].entries()) {
      expect(
        await h.ingress(inbound({ messageId: `mixed-${index}`, parts })),
      ).toBe("handled");
    }
    expect(h.calls).toHaveLength(0);
    expect(await h.ingress(inbound())).toBe("handled");
    expect(h.calls).toHaveLength(1);
  });

  it("does not forward a pinned sender after its guardian channel is revoked", async () => {
    getGatewayDb()
      .update(contactChannels)
      .set({ status: "revoked" })
      .where(eq(contactChannels.id, "guardian-channel"))
      .run();
    const h = harness();
    expect(await h.ingress(inbound())).toBe("handled");
    expect(h.calls).toHaveLength(0);
  });

  it("hands the same Linq message over once, however many paths find it", async () => {
    const h = harness();
    expect(await h.ingress(inbound())).toBe("handled");
    expect(await h.ingress(inbound())).toBe("handled");
    expect(h.calls).toHaveLength(1);
  });

  it("asks for a retry, and allows one, when the runtime forward failed", async () => {
    const h = harness({ forwarded: false, rejected: false });
    expect(await h.ingress(inbound())).toBe("retry");

    h.setResult({ forwarded: true, rejected: false });
    expect(await h.ingress(inbound())).toBe("handled");
    expect(h.calls).toHaveLength(2);
  });

  it("asks for a retry when the pipeline throws", async () => {
    const h = harness(new Error("circuit open"));
    expect(await h.ingress(inbound())).toBe("retry");
  });

  it("treats a refusal as final", async () => {
    const h = harness({
      forwarded: false,
      rejected: true,
      rejectionReason: "x",
    });
    expect(await h.ingress(inbound())).toBe("handled");
    expect(await h.ingress(inbound())).toBe("handled");
    expect(h.calls).toHaveLength(1);
  });

  it("drops our own echoes and group chats without touching the pipeline", async () => {
    const h = harness();
    expect(await h.ingress(inbound({ isFromMe: true }))).toBe("handled");
    expect(await h.ingress(inbound({ messageId: "g", isGroup: true }))).toBe(
      "handled",
    );
    expect(h.calls).toHaveLength(0);
  });
});

describe("reachedAnOutcome", () => {
  it("reads a quiet forward failure as no outcome and everything else as one", () => {
    expect(reachedAnOutcome({ forwarded: false, rejected: false })).toBe(false);
    expect(reachedAnOutcome({ forwarded: true, rejected: false })).toBe(true);
    expect(reachedAnOutcome({ forwarded: false, rejected: true })).toBe(true);
    expect(
      reachedAnOutcome({
        forwarded: false,
        rejected: false,
        verificationIntercepted: true,
      }),
    ).toBe(true);
    expect(
      reachedAnOutcome({
        forwarded: false,
        rejected: false,
        inviteIntercepted: true,
      }),
    ).toBe(true);
  });
});

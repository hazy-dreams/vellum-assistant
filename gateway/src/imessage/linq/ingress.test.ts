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
import { initSigningKey } from "../../auth/token-service.js";
import { createConversationTaskQueue } from "../../channels/conversation-queue.js";
import type { GatewayConfig } from "../../config.js";
import {
  getGatewayDb,
  initGatewayDb,
  resetGatewayDb,
} from "../../db/connection.js";
import { AdmissionPolicyStore } from "../../db/admission-policy-store.js";
import {
  contactChannels,
  contacts,
  inboundSeenEvents,
} from "../../db/schema.js";
import type {
  HandleInboundOptions,
  InboundResult,
} from "../../handlers/handle-inbound.js";
import {
  initAdmissionPolicyCache,
  resetAdmissionPolicyCache,
} from "../../risk/admission-policy-cache.js";
import type { GatewayInboundEvent } from "../../types.js";
import {
  createLinqEditIngress,
  createLinqIngress,
  reachedAnOutcome,
} from "./ingress.js";
import type { LinqEdit, LinqInbound } from "./normalize.js";

const GUARDIAN = "+12025550142";

initSigningKey(Buffer.from("test-signing-key-at-least-32-bytes-long"));

/** Stands in for both Linq's CDN and the assistant's upload endpoint. */
const requests: { path: string; authorization: string | null }[] = [];
const uploads: Record<string, unknown>[] = [];
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
let onDownload: () => void = () => {};
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const path = new URL(req.url).pathname;
    requests.push({ path, authorization: req.headers.get("authorization") });
    if (path === "/v1/attachments") {
      uploads.push((await req.json()) as (typeof uploads)[number]);
      return Response.json({ id: `att-${uploads.length}` });
    }
    onDownload();
    return path.startsWith("/cdn/gone")
      ? new Response("gone", { status: 404 })
      : new Response(PNG);
  },
});
const cdn = `http://127.0.0.1:${server.port}/cdn`;

const config = {
  gatewayInternalBaseUrl: "http://gateway.test",
  assistantRuntimeBaseUrl: `http://127.0.0.1:${server.port}`,
  maxAttachmentBytes: { default: 1024 * 1024 },
  maxAttachmentConcurrency: 3,
  runtimeTimeoutMs: 5_000,
} as GatewayConfig;
const log = pino({ level: "silent" });

/** Linq's stored messages, and the ids looked up there. */
const stored = new Map<string, unknown>();
const lookups: string[] = [];
/** Chats marked as read, or an error to answer with. */
const read: string[] = [];
let readError: Error | undefined;
const client = {
  markChatRead: async (chatId: string) => {
    read.push(chatId);
    if (readError) {
      throw readError;
    }
  },
  getMessage: async (id: string) => {
    lookups.push(id);
    if (!stored.has(id)) {
      throw new Error("not found");
    }
    return stored.get(id);
  },
};

function storedMessage(overrides?: Record<string, unknown>) {
  return {
    id: "earlier-1",
    chat_id: "chat-1",
    is_from_me: true,
    from: "+12025550123",
    service: "iMessage",
    parts: [{ type: "text", value: "dinner at 7?" }],
    created_at: "2026-11-12T05:57:00.000Z",
    ...overrides,
  };
}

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

function photo(name = "photo.png", size = PNG.length) {
  return {
    type: "media",
    url: `${cdn}/${name}?signature=abc`,
    filename: name,
    mime_type: "image/png",
    size_bytes: size,
  } as const;
}

function reaction(overrides?: Partial<LinqInbound>): LinqInbound {
  return inbound({
    messageId: "event-1",
    parts: [],
    reaction: { op: "added", emoji: "\u{1F44D}", targetMessageId: "msg-1" },
    ...overrides,
  });
}

function vote(overrides?: Partial<LinqInbound>): LinqInbound {
  return inbound({
    messageId: "event-1",
    parts: [],
    vote: { pollMessageId: "poll-1", optionId: "opt-a" },
    ...overrides,
  });
}

function harness(
  result: InboundResult | Error = { forwarded: true, rejected: false },
  isStopped?: () => boolean,
) {
  const calls: {
    event: GatewayInboundEvent;
    options?: HandleInboundOptions;
  }[] = [];
  let next = result;
  const ingress = createLinqIngress({
    config,
    log,
    client,
    chatId: "chat-1",
    guardianHandle: GUARDIAN,
    queue: createConversationTaskQueue(),
    notifyRecordActivity: () => {},
    ...(isStopped ? { isStopped } : {}),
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
  initAdmissionPolicyCache();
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

afterAll(async () => {
  resetAdmissionPolicyCache();
  resetGatewayDb();
  await server.stop(true);
});

beforeEach(() => {
  requests.length = 0;
  uploads.length = 0;
  stored.clear();
  lookups.length = 0;
  read.length = 0;
  readError = undefined;
  onDownload = () => {};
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

  it("hands over a vote, and only the guardian's own", async () => {
    const h = harness();
    for (const overrides of [
      { service: "SMS" as const },
      { service: undefined },
      { chatId: "chat-2" },
      { handle: "+12025550100" },
      { isFromMe: true },
      { isGroup: true },
    ]) {
      expect(await h.ingress(vote(overrides))).toBe("handled");
    }
    expect(h.calls).toHaveLength(0);
    expect(await h.ingress(vote())).toBe("handled");
    expect(await h.ingress(vote())).toBe("handled");
    expect(h.calls.map(({ event }) => event.message.callbackData)).toEqual([
      "poll:poll-1:opt-a",
    ]);
  });

  it("marks the chat read once the assistant has a message", async () => {
    const h = harness();
    await h.ingress(inbound());
    expect(read).toEqual(["chat-1"]);
    await h.ingress(reaction());
    await h.ingress(vote({ messageId: "event-2" }));
    await h.ingress(inbound({ handle: "+12025550100", messageId: "m-2" }));
    h.setResult({ forwarded: false, rejected: true });
    await h.ingress(inbound({ messageId: "m-3" }));
    h.setResult({ forwarded: false, rejected: false });
    await h.ingress(inbound({ messageId: "m-4" }));
    expect(read).toEqual(["chat-1"]);
  });

  it("delivers a message whose read receipt fails exactly once", async () => {
    readError = new Error("receipts are off");
    const h = harness();
    expect(await h.ingress(inbound())).toBe("handled");
    expect(await h.ingress(inbound())).toBe("handled");
    expect(h.calls).toHaveLength(1);
  });

  it("stores a photo with the assistant and hands it over with its caption", async () => {
    const h = harness();
    const parts = [{ type: "text", value: "look at this" } as const, photo()];
    expect(await h.ingress(inbound({ parts }))).toBe("handled");

    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.event.message.content).toBe("look at this");
    expect(h.calls[0]!.options?.attachmentIds).toEqual(["att-1"]);
    expect(uploads).toEqual([
      {
        filename: "photo.png",
        mimeType: "image/png",
        data: PNG.toString("base64"),
        trustedSource: true,
      },
    ]);
    // The url is the only credential the download needs.
    expect(requests[0]).toEqual({
      path: "/cdn/photo.png",
      authorization: null,
    });
  });

  it("hands over photos sent without any text", async () => {
    const h = harness();
    const parts = [photo("a.png"), photo("b.png")];
    expect(await h.ingress(inbound({ parts }))).toBe("handled");
    expect(h.calls[0]!.event.message.content).toBe("");
    expect(h.calls[0]!.options?.attachmentIds).toEqual(["att-1", "att-2"]);
  });

  it("still delivers the caption and the other photos when one can't be fetched", async () => {
    const h = harness();
    const parts = [
      { type: "text", value: "look" } as const,
      photo("gone.png"),
      photo("huge.png", 2 * 1024 * 1024),
      photo("ok.png"),
    ];
    expect(await h.ingress(inbound({ parts }))).toBe("handled");
    const { event, options } = h.calls[0]!;
    expect(options?.attachmentIds).toEqual(["att-1"]);
    expect(event.message.content).toStartWith("look\n\n");
    expect(event.message.content).toContain(
      'could not be retrieved: "gone.png"',
    );
    expect(event.message.content).toContain('too large to receive: "huge.png"');
    expect(requests.map(({ path }) => path)).not.toContain("/cdn/huge.png");
  });

  it("downloads nothing for a message that fails a gate", async () => {
    const h = harness();
    const parts = [photo()];
    for (const [index, overrides] of [
      { service: "SMS" as const },
      { chatId: "chat-2" },
      { handle: "+12025550100" },
      { isFromMe: true },
      { isGroup: true },
    ].entries()) {
      await h.ingress(
        inbound({ messageId: `g-${index}`, parts, ...overrides }),
      );
    }
    getGatewayDb()
      .update(contactChannels)
      .set({ status: "revoked" })
      .where(eq(contactChannels.id, "guardian-channel"))
      .run();
    await h.ingress(inbound({ parts }));
    expect(requests).toEqual([]);
    expect(h.calls).toHaveLength(0);
  });

  it("downloads nothing while the channel is turned off", async () => {
    const store = new AdmissionPolicyStore();
    store.set("imessage", "no_one");
    initAdmissionPolicyCache();
    try {
      const h = harness({ forwarded: false, rejected: true });
      expect(await h.ingress(inbound({ parts: [photo()] }))).toBe("handled");
      expect(h.calls).toHaveLength(1);
      expect(requests).toEqual([]);
    } finally {
      store.remove("imessage");
      initAdmissionPolicyCache();
    }
  });

  it("holds a message back when the channel stops during its download", async () => {
    let stopped = false;
    onDownload = () => {
      stopped = true;
    };
    const h = harness(undefined, () => stopped);
    expect(await h.ingress(inbound({ parts: [photo()] }))).toBe("retry");
    expect(h.calls).toHaveLength(0);

    stopped = false;
    onDownload = () => {};
    expect(await h.ingress(inbound({ parts: [photo()] }))).toBe("handled");
    expect(h.calls).toHaveLength(1);
  });

  it("hands over a link sent with a preview", async () => {
    const h = harness();
    const parts = [{ type: "link", value: "https://example.com/a" } as const];
    expect(await h.ingress(inbound({ parts }))).toBe("handled");
    expect(h.calls[0]!.event.message.content).toBe("https://example.com/a");
  });

  it("says which of the assistant's bubbles a reply was made to", async () => {
    stored.set("earlier-1", storedMessage());
    const h = harness();
    await h.ingress(inbound({ replyTo: { messageId: "earlier-1" } }));

    expect(h.calls[0]!.event.source.replyTo).toEqual({
      fromAssistant: true,
      text: "dinner at 7?",
    });
    // Approvals and commands read the text, so the quote stays out of it.
    expect(h.calls[0]!.event.message.content).toBe("hello there");
  });

  it("still hands over a reply whose bubble can't be read", async () => {
    stored.set("elsewhere", storedMessage({ chat_id: "another-chat" }));
    for (const id of ["gone", "elsewhere"]) {
      const h = harness();
      expect(
        await h.ingress(
          inbound({ messageId: `msg-${id}`, replyTo: { messageId: id } }),
        ),
      ).toBe("handled");
      expect(h.calls[0]!.event.source.replyTo).toEqual({});
    }
  });

  it("looks up nothing for a message that isn't a reply or fails a gate", async () => {
    const h = harness();
    await h.ingress(inbound());
    await h.ingress(
      inbound({
        messageId: "msg-2",
        handle: "+12025550100",
        replyTo: { messageId: "earlier-1" },
      }),
    );
    expect(lookups).toEqual([]);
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

describe("Linq edits", () => {
  const edit = (overrides?: Partial<LinqEdit>): LinqEdit => ({
    eventId: "edit-1",
    editedMessageId: "earlier-1",
    chatId: "chat-1",
    partIndex: 0,
    text: "dinner at 8?",
    editedAt: "2026-11-12T06:00:00.000Z",
    raw: {},
    ...overrides,
  });
  const fromGuardian = (overrides?: Record<string, unknown>) =>
    storedMessage({ is_from_me: false, from: GUARDIAN, ...overrides });

  it("hands over the edited message once", async () => {
    stored.set("earlier-1", fromGuardian());
    const h = harness();
    const ingressEdit = createLinqEditIngress(
      { client, chatId: "chat-1", log },
      h.ingress,
    );
    await ingressEdit(edit());
    await ingressEdit(edit());

    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.event.message).toMatchObject({
      eventKind: "edit",
      content: "dinner at 8?",
      externalMessageId: "edit-1",
    });
    expect(h.calls[0]!.event.source.messageId).toBe("earlier-1");
  });

  it("holds edits to the same transport, chat and sender checks", async () => {
    const h = harness();
    const ingressEdit = createLinqEditIngress(
      { client, chatId: "chat-1", log },
      h.ingress,
    );
    await ingressEdit(edit({ chatId: "chat-2" }));
    expect(lookups).toEqual([]);
    for (const overrides of [
      { service: "SMS" },
      { service: null },
      { from: "+12025550100" },
      { is_from_me: true },
      { chat_id: "chat-2" },
    ]) {
      stored.set("earlier-1", fromGuardian(overrides));
      await ingressEdit(edit());
    }
    stored.clear();
    await ingressEdit(edit());
    expect(h.calls).toEqual([]);
  });

  it("skips an older edit of the same bubble that arrives late", async () => {
    stored.set(
      "earlier-1",
      fromGuardian({
        parts: [
          { type: "text", value: "one" },
          { type: "text", value: "two" },
        ],
      }),
    );
    const h = harness();
    const ingressEdit = createLinqEditIngress(
      { client, chatId: "chat-1", log },
      h.ingress,
    );
    const late = "2026-11-12T05:59:00.000Z";
    await ingressEdit(edit({ text: "newest" }));
    await ingressEdit(edit({ eventId: "edit-2", editedAt: late }));
    await ingressEdit(
      edit({ eventId: "edit-3", editedAt: late, partIndex: 1, text: "other" }),
    );

    expect(h.calls.map(({ event }) => event.message.content)).toEqual([
      "newest\n\ntwo",
      "one\n\nother",
    ]);
  });

  it("keeps quick edits in order when the first lookup is slow", async () => {
    stored.set("earlier-1", fromGuardian());
    const firstLookup = Promise.withResolvers<void>();
    let looked = 0;
    const h = harness();
    const ingressEdit = createLinqEditIngress(
      {
        client: {
          getMessage: async (id) => {
            if (++looked === 1) {
              await firstLookup.promise;
            }
            return client.getMessage(id);
          },
        },
        chatId: "chat-1",
        log,
      },
      h.ingress,
    );
    const edits = [
      ingressEdit(edit()),
      ingressEdit(edit({ eventId: "edit-2", text: "dinner at 9?" })),
    ];
    await Bun.sleep(5);
    firstLookup.resolve();
    await Promise.all(edits);

    expect(h.calls.map(({ event }) => event.message.content)).toEqual([
      "dinner at 8?",
      "dinner at 9?",
    ]);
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

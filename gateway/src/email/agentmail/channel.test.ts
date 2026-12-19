/**
 * The AgentMail channel against a fake AgentMail: a real WebSocket server and
 * a fake API, with the real gate, contact store and claims behind it. Only the
 * assistant runtime is stubbed, so what reaches it is what would start a turn.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { ServerWebSocket } from "bun";
import pino from "pino";

import type { GatewayConfig } from "../../config.js";
import type { FetchInit } from "../../fetch.js";
import type { RuntimeInboundPayload } from "../../runtime/client.js";

const INBOX = "assistant@example.org";
const OWNER = "owner@example.com";
const FRIEND = "friend@example.com";
const DMARC_PASS = { spf: "pass", dkim: "pass", dmarc: "pass" };

let delivered: RuntimeInboundPayload[] = [];
let runtimeUp = true;
let failedHandoffs = 0;
mock.module("../../runtime/client.js", () => ({
  CircuitBreakerOpenError: class extends Error {},
  AttachmentValidationError: class extends Error {},
  uploadAttachment: async () => ({ id: "att-1" }),
  resetConversation: async () => {},
  forwardToRuntime: async (
    _: GatewayConfig,
    payload: RuntimeInboundPayload,
  ) => {
    if (!runtimeUp) {
      failedHandoffs++;
      throw new Error("runtime down");
    }
    delivered.push(payload);
    return {
      accepted: true,
      duplicate: false,
      eventId: payload.externalMessageId,
    };
  },
}));
mock.module("../../db/assistant-db-proxy.js", () => ({
  assistantDbQuery: async () => [],
  assistantDbRun: async () => {},
}));
const actualIpc = await import("../../ipc/assistant-client.js");
mock.module("../../ipc/assistant-client.js", () => ({
  ...actualIpc,
  ipcCallAssistant: async () => ({ ok: true }),
}));

const { testSecurityDir } = await import("../../__tests__/test-preload.js");
const { getGatewayDb, initGatewayDb, resetGatewayDb } =
  await import("../../db/connection.js");
const { contactChannels, contacts, inboundSeenEvents, ingressInvites } =
  await import("../../db/schema.js");
const { initAdmissionPolicyCache, resetAdmissionPolicyCache } =
  await import("../../risk/admission-policy-cache.js");
const { bustGuardianIntegrityCache } =
  await import("../../auth/guardian-integrity.js");
const { seedInvite, INVITE_CODE } =
  await import("../../__tests__/helpers/contact-fixtures.js");
const { AgentMailClient } = await import("./client.js");
const { AgentMailChannel } = await import("./channel.js");

type Mail = Record<string, unknown> & { message_id: string };

/** AgentMail, as far as the channel can tell. */
class FakeAgentMail {
  readonly mail = new Map<string, Mail>();
  readonly subscriptions: unknown[] = [];
  readonly replies: { id: string; body: unknown }[] = [];
  repliesAccepted = true;
  sockets = new Set<ServerWebSocket<unknown>>();
  keyAccepted = true;
  reads = 0;
  fetched: string[] = [];
  pageSize = 100;
  rateLimited = false;
  private readonly server = Bun.serve({
    port: 0,
    fetch: (request, server) =>
      server.upgrade(request) ? undefined : new Response(null, { status: 400 }),
    websocket: {
      open: (socket) => void this.sockets.add(socket),
      close: (socket) => void this.sockets.delete(socket),
      message: (socket, data) => {
        this.subscriptions.push(JSON.parse(String(data)));
        socket.send(JSON.stringify({ type: "subscribed", inbox_ids: [INBOX] }));
      },
    },
  });

  get url(): string {
    return `ws://localhost:${this.server.port}`;
  }

  readonly fetch = async (url: string, init?: FetchInit): Promise<Response> => {
    if (!this.keyAccepted) {
      return new Response("{}", { status: 403 });
    }
    const { pathname: path, searchParams } = new URL(url);
    const [encodedId = "", action] =
      path.split("/messages/")[1]?.split("/") ?? [];
    const id = decodeURIComponent(encodedId);
    if (action === "reply") {
      this.replies.push({ id, body: JSON.parse(String(init?.body)) });
      return new Response("{}", { status: this.repliesAccepted ? 200 : 500 });
    }
    if (id) {
      this.fetched.push(id);
      if (this.rateLimited) {
        return new Response("{}", {
          status: 429,
          headers: { "retry-after": "1" },
        });
      }
      const found = this.mail.get(id);
      return found ? Response.json(found) : new Response("{}", { status: 404 });
    }
    this.reads++;
    const start = Number(searchParams.get("page_token") ?? 0);
    const end = start + this.pageSize;
    return Response.json({
      messages: [...this.mail.values()]
        .reverse()
        .slice(start, end)
        .map(({ message_id }) => ({ message_id })),
      ...(end < this.mail.size ? { next_page_token: String(end) } : {}),
    });
  };

  /** Mail lands in the inbox without any event being sent. */
  store(id: string, overrides: Record<string, unknown> = {}): void {
    this.mail.set(id, {
      message_id: id,
      thread_id: "thread-1",
      labels: ["received", "unread"],
      created_at: new Date().toISOString(),
      from: `Owner <${OWNER}>`,
      subject: "Hello",
      extracted_text: `body of ${id}`,
      authentication_results: DMARC_PASS,
      ...overrides,
    });
  }

  announce(id: string): void {
    for (const socket of this.sockets) {
      socket.send(
        JSON.stringify({
          type: "event",
          event_type: "message.received",
          message: { message_id: id },
        }),
      );
    }
  }

  stop(): void {
    void this.server.stop(true);
  }
}

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 4_000;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error("condition was never met");
    }
    await Bun.sleep(5);
  }
}

function seedSender(id: string, role: string, address: string): void {
  const now = Date.now();
  getGatewayDb()
    .insert(contacts)
    .values({ id, displayName: id, role, createdAt: now, updatedAt: now })
    .run();
  getGatewayDb()
    .insert(contactChannels)
    .values({
      id: `channel-${id}`,
      contactId: id,
      type: "email",
      address,
      externalChatId: address,
      status: "active",
      policy: "allow",
      verifiedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .run();
}

const config = {
  routingEntries: [],
  defaultAssistantId: "self",
  unmappedPolicy: "default",
  maxAttachmentBytes: { default: 1024 },
  maxAttachmentConcurrency: 1,
} as unknown as GatewayConfig;

let provider: FakeAgentMail;
let channel: InstanceType<typeof AgentMailChannel>;

function connect(): void {
  channel = new AgentMailChannel({
    config,
    log: pino({ level: "silent" }),
    apiKey: "test-key",
    inboxId: INBOX,
    address: INBOX,
    stateDir: testSecurityDir,
    notifyRecordActivity: () => {},
    client: new AgentMailClient({
      apiKey: "test-key",
      inboxId: INBOX,
      fetch: provider.fetch,
    }),
    createSocket: () => new WebSocket(provider.url) as never,
  });
  channel.start();
}

async function connectLive(): Promise<void> {
  connect();
  await until(
    () =>
      provider.subscriptions.length > 0 &&
      provider.reads > 0 &&
      channel.getConnectionHealth().connected,
  );
}

/** Announce `ids`, then a message from the owner, and wait for that one. */
async function announceThenSettle(...ids: string[]): Promise<string[]> {
  provider.store("settle");
  for (const id of [...ids, "settle"]) {
    provider.announce(id);
  }
  await until(() => delivered.some((p) => p.externalMessageId === "settle"));
  return delivered
    .map((p) => p.externalMessageId)
    .filter((id) => id !== "settle");
}

beforeEach(async () => {
  resetGatewayDb();
  resetAdmissionPolicyCache();
  await initGatewayDb();
  const db = getGatewayDb();
  for (const table of [
    ingressInvites,
    contactChannels,
    contacts,
    inboundSeenEvents,
  ]) {
    db.delete(table).run();
  }
  seedSender("owner", "guardian", OWNER);
  seedSender("friend", "contact", FRIEND);
  bustGuardianIntegrityCache();
  initAdmissionPolicyCache();
  rmSync(join(testSecurityDir, "email-agentmail-state.json"), { force: true });
  delivered = [];
  runtimeUp = true;
  failedHandoffs = 0;
  provider = new FakeAgentMail();
});

afterEach(() => {
  channel.stop();
  provider.stop();
  resetAdmissionPolicyCache();
  resetGatewayDb();
});

describe("AgentMail channel", () => {
  test("announced mail from the owner reaches the assistant once, in its thread", async () => {
    await connectLive();
    expect(provider.subscriptions).toEqual([
      {
        type: "subscribe",
        inbox_ids: [INBOX],
        event_types: ["message.received"],
      },
    ]);
    provider.store("m1", {
      in_reply_to: "<root@example.com>",
      references: ["<root@example.com>"],
      attachments: [{ attachment_id: "file-1", filename: "a.pdf", size: 9 }],
    });

    expect(await announceThenSettle("m1", "m1")).toEqual(["m1"]);
    const [payload] = delivered;
    expect(payload!.conversationExternalId).toBe("thread-1");
    expect(payload!.actorExternalId).toBe(OWNER);
    expect(payload!.content).toContain("body of m1");
    expect(payload!.content).toContain("a.pdf (id file-1, 9 bytes)");
    expect(payload!.sourceMetadata).toMatchObject({
      emailProvider: "agentmail",
      emailInReplyTo: "<root@example.com>",
      trustVerdict: { trustClass: "guardian" },
    });
  });

  test("a trusted contact gets through; everyone else stays in the inbox", async () => {
    await connectLive();
    provider.store("contact", { from: FRIEND });
    provider.store("stranger", { from: "news@example.net" });
    provider.store("self", { from: INBOX });

    expect(await announceThenSettle("stranger", "self", "contact")).toEqual([
      "contact",
    ]);
    expect(provider.replies).toEqual([]);
  });

  test.each([
    ["a failed check", { authentication_results: { dmarc: "fail" } }],
    ["an empty result", { authentication_results: {} }],
    ["no result", { authentication_results: undefined }],
    ["an unreadable result", { authentication_results: { dmarc: 1 } }],
    [
      "a signature from another domain",
      {
        authentication_results: {
          dmarc: "none",
          dkim: "pass",
          dkim_domain: "example.net",
        },
      },
    ],
    ["a spam label", { labels: ["received", "spam"] }],
    ["an unauthenticated label", { labels: ["received", "unauthenticated"] }],
    ["no labels", { labels: undefined }],
  ])("the owner's address with %s starts nothing", async (_, overrides) => {
    await connectLive();
    provider.store("forged", overrides);
    expect(await announceThenSettle("forged")).toEqual([]);
  });

  test("the owner's own domain signature is enough without a DMARC policy", async () => {
    await connectLive();
    provider.store("signed", {
      authentication_results: {
        dmarc: "none",
        dkim: "pass",
        dkim_domain: "example.com",
      },
    });
    expect(await announceThenSettle("signed")).toEqual(["signed"]);
  });

  test("an invited person's code makes them a contact; a forged one does not", async () => {
    seedInvite({ contactId: "friend", sourceChannel: "email" });
    await connectLive();
    const guest = { from: "guest@example.com", extracted_text: INVITE_CODE };
    provider.store("forged", { ...guest, authentication_results: undefined });
    expect(await announceThenSettle("forged")).toEqual([]);
    const usedCount = () =>
      getGatewayDb().select().from(ingressInvites).get()!.useCount;
    expect(usedCount()).toBe(0);

    provider.store("code", guest);
    provider.announce("code");
    await until(() => usedCount() === 1);
    provider.store("after", { from: "guest@example.com" });
    provider.announce("after");
    await until(() => delivered.some((p) => p.externalMessageId === "after"));
    expect(delivered.some((p) => p.externalMessageId === "code")).toBe(false);
    expect(provider.replies).toEqual([
      {
        id: "code",
        body: { to: ["guest@example.com"], text: expect.any(String) },
      },
    ]);
  });

  test("a code whose reply could not be sent is not judged again", async () => {
    provider.repliesAccepted = false;
    seedInvite({ contactId: "friend", sourceChannel: "email" });
    await connectLive();
    provider.store("code", {
      from: "guest@example.com",
      extracted_text: INVITE_CODE,
    });
    provider.announce("code");
    await until(() => provider.replies.length === 1);

    expect(await announceThenSettle("code")).toEqual([]);
    expect(provider.replies).toHaveLength(1);
  });

  test("mail from before the inbox was connected is not replayed", async () => {
    provider.store("old", { created_at: "2026-01-01T00:00:00.000Z" });
    await connectLive();
    expect(await announceThenSettle()).toEqual([]);
  });

  test("a restart picks up what arrived while it was off, once, oldest first", async () => {
    await connectLive();
    provider.store("seen");
    expect(await announceThenSettle("seen")).toEqual(["seen"]);
    channel.stop();
    provider.store("first");
    provider.store("second");

    connect();
    await until(() => delivered.length === 4);
    expect(delivered.map((p) => p.externalMessageId)).toEqual([
      "seen",
      "settle",
      "first",
      "second",
    ]);
  });

  test("a long backlog is read to the end", async () => {
    await connectLive();
    channel.stop();
    provider.pageSize = 1;
    const ids = Array.from({ length: 12 }, (_, i) => `backlog-${i}`);
    for (const id of ids) {
      provider.store(id);
    }

    connect();
    await until(() => delivered.length === ids.length);
    expect(delivered.map((p) => p.externalMessageId)).toEqual(ids);
  });

  test("a rate limit stops the read until AgentMail allows more", async () => {
    await connectLive();
    channel.stop();
    const ids = ["first", "second", "third"];
    for (const id of ids) {
      provider.store(id);
    }
    provider.rateLimited = true;

    connect();
    await until(() => provider.fetched.length > 0);
    await Bun.sleep(50);
    expect(provider.fetched).toEqual(["first"]);

    provider.rateLimited = false;
    await until(() => delivered.length === ids.length);
    expect(delivered.map((p) => p.externalMessageId)).toEqual(ids);
  });

  test("a reply arrives without its quoted history, a forward with it", async () => {
    await connectLive();
    const body = { extracted_text: "the note", text: "the note\n\n> the rest" };
    provider.store("reply", { subject: "Re: Hello", ...body });
    provider.store("forward", { subject: "Fwd: Hello", ...body });
    await announceThenSettle("reply", "forward");
    const contentOf = (id: string) =>
      delivered.find((p) => p.externalMessageId === id)!.content;
    expect(contentOf("reply")).not.toContain("the rest");
    expect(contentOf("forward")).toContain("the rest");
  });

  test("a dropped connection is replaced and what it missed is read", async () => {
    await connectLive();
    for (const socket of provider.sockets) {
      socket.terminate();
    }
    provider.store("missed");
    await until(() => delivered.length === 1);
    expect(provider.subscriptions).toHaveLength(2);
  });

  test("mail the assistant could not take is kept for the next read", async () => {
    runtimeUp = false;
    connect();
    provider.store("held");
    await until(() => failedHandoffs > 0);
    await Bun.sleep(50);
    expect(delivered).toEqual([]);

    runtimeUp = true;
    channel.stop();
    connect();
    await until(() => delivered.length === 1);
    expect(delivered[0]!.externalMessageId).toBe("held");
  });

  test("a refused key turns the channel off and reports it", async () => {
    provider.keyAccepted = false;
    connect();
    await until(
      () =>
        channel.getConnectionHealth().connected === false &&
        provider.sockets.size === 0,
    );
    await Bun.sleep(50);
    expect(channel.getConnectionHealth().connected).toBe(false);
    expect(delivered).toEqual([]);
  });
});

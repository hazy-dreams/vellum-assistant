/**
 * Mail waking a chosen conversation: which conversation hears about it, what
 * it is told, and what happens when it cannot be woken.
 */
import { beforeEach, describe, expect, mock, test } from "bun:test";

mock.module("../config/env.js", () => ({
  isHttpAuthDisabled: () => true,
  getGatewayInternalBaseUrl: () => "http://127.0.0.1:7830",
}));

const realWake = await import("../runtime/agent-wake.js");
const wakes: Array<Parameters<typeof realWake.wakeAgentForOpportunity>[0]> = [];
let wakeResult: Awaited<ReturnType<typeof realWake.wakeAgentForOpportunity>>;
mock.module("../runtime/agent-wake.js", () => ({
  ...realWake,
  wakeAgentForOpportunity: async (opts: (typeof wakes)[number]) => {
    wakes.push(opts);
    return wakeResult;
  },
}));

import { eq } from "drizzle-orm";

import {
  createConversation,
  deleteConversation,
} from "../persistence/conversation-crud.js";
import { getDb } from "../persistence/db-connection.js";
import { initializeDb } from "../persistence/db-init.js";
import {
  getBindingByConversation,
  upsertBinding,
} from "../persistence/external-conversation-store.js";
import { channelInboundEvents } from "../persistence/schema/index.js";
import { sweepFailedEvents } from "../runtime/channel-retry-sweep.js";
import {
  handleChannelInbound,
  setAdapterProcessMessage,
} from "./helpers/channel-test-adapter.js";
import { setConfig } from "./helpers/set-config.js";

await initializeDb();

const MESSAGE_ID = "<abc@mail.example.com>";
const ENCODED_ID = "%3Cabc%40mail.example.com%3E";

let chosen: string;
const turns: string[] = [];

function choose(conversationId?: string): void {
  setConfig("email", {
    agentmail: {
      inboxId: "inbox",
      address: "assistant@example.com",
      ...(conversationId ? { conversationId } : {}),
    },
  });
}

async function receive(
  trustClass: "guardian" | "trusted_contact" = "guardian",
  emailProvider = "agentmail",
): Promise<void> {
  const response = await handleChannelInbound(
    new Request("http://localhost/channels/inbound", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sourceChannel: "email",
        interface: "email",
        conversationExternalId: "thread-1",
        externalMessageId: MESSAGE_ID,
        content: "the body of the email",
        actorExternalId: "sender@example.com",
        actorDisplayName: "Sender",
        sourceMetadata: {
          emailProvider,
          trustVerdict: {
            trustClass,
            canonicalSenderId: "sender@example.com",
            contactId: "contact-1",
            channelId: "channel-1",
            type: "email",
            address: "sender@example.com",
            externalChatId: "thread-1",
            status: "active",
            policy: "allow",
            memberDisplayName: "Sender",
          },
          admissionPolicy: "trusted_contacts",
        },
      }),
    }),
  );
  expect(await response.json()).toMatchObject({ accepted: true });
  await Bun.sleep(0);
}

const event = () =>
  getDb()
    .select()
    .from(channelInboundEvents)
    .where(eq(channelInboundEvents.externalMessageId, MESSAGE_ID))
    .get()!;

beforeEach(() => {
  const db = getDb();
  for (const table of [
    "channel_inbound_events",
    "conversation_keys",
    "external_conversation_bindings",
    "messages",
    "conversations",
  ]) {
    db.run(`DELETE FROM ${table}`);
  }
  wakes.length = 0;
  turns.length = 0;
  wakeResult = { invoked: true, producedToolCalls: false };
  setAdapterProcessMessage(async (conversationId: string) => {
    turns.push(conversationId);
    return { messageId: crypto.randomUUID() };
  });
  chosen = createConversation("Chat").id;
  upsertBinding({
    conversationId: chosen,
    sourceChannel: "imessage",
    externalChatId: "chat-1",
  });
  choose(chosen);
});

describe("mail with a chosen conversation", () => {
  test("wakes it without starting a turn or taking over its chat", async () => {
    await receive();

    expect(wakes).toHaveLength(1);
    expect(wakes[0]).toMatchObject({
      conversationId: chosen,
      trustContext: { trustClass: "guardian", sourceChannel: "vellum" },
      clientless: true,
      untrustedOutput: { source: "email" },
    });
    expect(wakes[0]!.hint).toContain("your guardian");
    expect(wakes[0]!.hint).toContain(`assistant email download ${ENCODED_ID}`);
    expect(wakes[0]!.hint).not.toContain("the body of the email");
    expect(turns).toEqual([]);
    expect(getBindingByConversation(chosen)?.sourceChannel).toBe("imessage");
    expect(event()).toMatchObject({
      conversationId: chosen,
      processingStatus: "processed",
    });
  });

  test("says when the sender is a contact, with the address fenced", async () => {
    await receive("trusted_contact");
    expect(wakes[0]!.hint).toContain("a trusted contact, not your guardian");
    expect(wakes[0]!.hint).not.toContain("sender@example.com");
    expect(wakes[0]!.untrustedOutput?.content).toContain("sender@example.com");
  });

  test("announces the same email once", async () => {
    await receive();
    await receive();
    expect(wakes).toHaveLength(1);
  });

  test("tries again later when the conversation stays busy", async () => {
    wakeResult = {
      invoked: false,
      producedToolCalls: false,
      reason: "timeout",
    };
    await receive();
    expect(event()).toMatchObject({
      processingStatus: "failed",
      processingAttempts: 0,
    });

    wakeResult = { invoked: true, producedToolCalls: false };
    getDb()
      .update(channelInboundEvents)
      .set({ retryAfter: Date.now() - 1 })
      .run();
    await sweepFailedEvents(async () => {
      throw new Error("the sweep must not run a turn");
    });
    expect(wakes).toHaveLength(2);
    expect(event().processingStatus).toBe("processed");
  });

  test("a retry is still a wake after another conversation is chosen", async () => {
    wakeResult = {
      invoked: false,
      producedToolCalls: false,
      reason: "timeout",
    };
    await receive();

    choose(createConversation("Another chat").id);
    wakeResult = { invoked: true, producedToolCalls: false };
    getDb()
      .update(channelInboundEvents)
      .set({ retryAfter: Date.now() - 1 })
      .run();
    await sweepFailedEvents(async () => {
      throw new Error("the sweep must not run a turn");
    });
    expect(wakes.map((wake) => wake.conversationId)).toEqual([chosen, chosen]);
    expect(event().processingStatus).toBe("processed");
  });

  test("keeps a failed wake for a retry", async () => {
    wakeResult = {
      invoked: false,
      producedToolCalls: false,
      reason: "run_error",
    };
    await receive();
    expect(event()).toMatchObject({
      processingStatus: "failed",
      processingAttempts: 1,
    });
  });
});

describe("mail goes to its own thread's conversation", () => {
  test("when no conversation is chosen", async () => {
    choose();
    await receive();
    expect(wakes).toEqual([]);
    expect(turns).toEqual([event().conversationId]);
    expect(turns).not.toContain(chosen);
  });

  test("when another provider received it", async () => {
    await receive("guardian", "mailgun");
    expect(wakes).toEqual([]);
    expect(turns).toEqual([event().conversationId]);
    expect(turns).not.toContain(chosen);
  });

  test("when the chosen one was deleted", async () => {
    deleteConversation(chosen);
    await receive();
    expect(wakes).toEqual([]);
    expect(turns).toEqual([event().conversationId]);
  });
});

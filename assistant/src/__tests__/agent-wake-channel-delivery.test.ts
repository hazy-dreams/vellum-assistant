/**
 * A wake in a conversation bound to a chat that shows every message on its
 * own (iMessage) sends what it writes to that chat, the way a turn does. A
 * wake in an unbound conversation (a memory fork, a job's own conversation)
 * sends nothing. A sent row records the id the chat gave it, and the wake
 * waits for its sends on every exit, a crash included.
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import type { AgentLoopRunOptions } from "../agent/loop.js";
import type { Conversation } from "../daemon/conversation.js";
import {
  createConversation,
  getMessages,
} from "../persistence/conversation-crud.js";
import { getDb } from "../persistence/db-connection.js";
import { initializeDb } from "../persistence/db-init.js";
import { upsertBinding } from "../persistence/external-conversation-store.js";
import {
  channelOutboundPosts,
  externalConversationBindings,
} from "../persistence/schema/index.js";
import { ensurePromptFiles } from "../prompts/system-prompt.js";
import type { Message } from "../providers/types.js";
import {
  __resetWakeChainForTests,
  wakeAgentForOpportunity,
} from "../runtime/agent-wake.js";
import * as gatewayClient from "../runtime/gateway-client.js";
import { mockProcessingClaim } from "./helpers/mock-processing-claim.js";

await initializeDb();

type Sent = { callbackUrl: string; chatId: string; text: string | undefined };
type Run = (options: AgentLoopRunOptions) => Promise<{
  history: Message[];
  exitReason: null;
}>;
let sent: Sent[] = [];
let deliverSpy: ReturnType<typeof spyOn> | undefined;

function writes(written: Message[]): Run {
  return async (options) => ({
    history: [...options.messages, ...written],
    exitReason: null,
  });
}

function makeTarget(conversationId: string, run: Run): Conversation {
  const messages: Message[] = [];
  const target = {
    conversationId,
    currentCallSite: "mainAgent",
    toolsDisabledDepth: 0,
    hasNoClient: false,
    agentLoop: {
      run,
      setSystemPrompt: () => {},
    },
    messages,
    trimAgedSightFrames: (msgs: Message[]) => msgs,
    getMessages: () => messages,
    ...mockProcessingClaim(),
    canHandoffAtCheckpoint: () => false,
    setTrustContext: () => {},
    getTurnChannelContext: () => null,
    getTurnInterfaceContext: () => null,
    drainQueue: async () => {},
    kickDrainQueue: async () => {},
    maybeCompact: async () => null,
    buildCurrentSystemPrompt: () => "system",
    syncLoopSystemPrompt: () => {},
    systemPrompt: "",
    modelOverride: undefined,
  };
  return target as unknown as Conversation;
}

function text(t: string): Message {
  return { role: "assistant", content: [{ type: "text", text: t }] };
}

async function wake(conversationId: string, run: Run) {
  const target = makeTarget(conversationId, run);
  await wakeAgentForOpportunity(
    {
      conversationId,
      hint: "A workflow completed.",
      source: "workflow_completed",
    },
    { resolveTarget: async () => target },
  );
}

function boundConversation(channel: string, chatId: string): string {
  const { id } = createConversation("wake delivery");
  upsertBinding({
    conversationId: id,
    sourceChannel: channel,
    externalChatId: chatId,
  });
  return id;
}

beforeEach(() => {
  ensurePromptFiles();
  __resetWakeChainForTests();
  getDb().delete(externalConversationBindings).run();
  getDb().delete(channelOutboundPosts).run();
  sent = [];
  deliverSpy = spyOn(gatewayClient, "deliverChannelReply").mockImplementation(
    async (callbackUrl, payload) => {
      // A real send takes time; the wake must not finish before it lands, or
      // the next turn's reply could reach the chat first.
      await new Promise((resolve) => setTimeout(resolve, 5));
      sent.push({ callbackUrl, chatId: payload.chatId, text: payload.text });
      return { ok: true, ts: `linq-${sent.length}` };
    },
  );
});

afterEach(() => {
  deliverSpy?.mockRestore();
});

describe("a wake's messages and the conversation's chat", () => {
  test("an iMessage-bound wake sends each message it writes, in order", async () => {
    const id = boundConversation("imessage", "chat-1");

    await wake(
      id,
      writes([
        {
          role: "assistant",
          content: [
            { type: "text", text: "on it, checking the run" },
            {
              type: "tool_use",
              id: "tu-1",
              name: "bash",
              input: { command: "true" },
            },
          ],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "tu-1", content: "ok" },
          ],
        },
        text("all 41 pages trimmed"),
      ]),
    );

    expect(sent.map((s) => s.text)).toEqual([
      "on it, checking the run",
      "all 41 pages trimmed",
    ]);
    for (const s of sent) {
      expect(s.chatId).toBe("chat-1");
      expect(s.callbackUrl).toBe("/deliver/imessage?chatId=chat-1");
    }
  });

  test("each sent row records the id the chat gave it", async () => {
    const id = boundConversation("imessage", "chat-1");

    await wake(id, writes([text("first"), text("second")]));

    const rows = getMessages(id).filter((m) => m.role === "assistant");
    expect(
      rows.map((m) => JSON.parse(JSON.parse(m.metadata!).providerMeta)),
    ).toEqual([
      {
        source: "imessage",
        conversationExternalId: "chat-1",
        eventKind: "message",
        messageId: "linq-1",
      },
      {
        source: "imessage",
        conversationExternalId: "chat-1",
        eventKind: "message",
        messageId: "linq-2",
      },
    ]);
    const posts = getDb()
      .select()
      .from(channelOutboundPosts)
      .all()
      .filter((p) => p.conversationId === id);
    expect(
      posts
        .map((p) => [p.providerMessageId, p.messageId, p.externalChatId])
        .sort(),
    ).toEqual([
      ["linq-1", rows[0]!.id, "chat-1"],
      ["linq-2", rows[1]!.id, "chat-1"],
    ]);
  });

  test("a wake that crashes after sending still waits for the send", async () => {
    const id = boundConversation("imessage", "chat-1");

    await wake(id, async (options) => {
      const history = [
        ...options.messages,
        {
          role: "assistant" as const,
          content: [
            { type: "text" as const, text: "on it, checking the run" },
            {
              type: "tool_use" as const,
              id: "tu-1",
              name: "bash",
              input: { command: "true" },
            },
          ],
        },
        {
          role: "user" as const,
          content: [
            {
              type: "tool_result" as const,
              tool_use_id: "tu-1",
              content: "ok",
            },
          ],
        },
      ];
      await options.onCheckpoint?.({
        turnIndex: 0,
        toolCount: 1,
        hasToolUse: true,
        history,
      });
      throw new Error("provider went away");
    });

    // The wake has released the conversation by now, so the next turn could
    // already reply: the checkpoint's message must be in the chat first.
    expect(sent.map((s) => s.text)).toEqual(["on it, checking the run"]);
  });

  test("an unbound conversation sends nothing", async () => {
    const { id } = createConversation("memory fork");

    await wake(id, writes([text("filed three facts")]));

    expect(sent).toEqual([]);
    const [row] = getMessages(id).filter((m) => m.role === "assistant");
    expect(JSON.parse(row!.metadata!).providerMeta).toBeUndefined();
  });

  test("a deliberate silence sends nothing", async () => {
    const id = boundConversation("imessage", "chat-1");

    await wake(id, writes([text("<no_response/>")]));

    expect(sent).toEqual([]);
  });

  test("a channel that shows only a turn's final reply is left alone", async () => {
    const id = boundConversation("telegram", "tg-1");

    await wake(id, writes([text("done")]));

    expect(sent).toEqual([]);
  });
});

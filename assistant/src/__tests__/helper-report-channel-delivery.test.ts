/**
 * When a helper the assistant started reports back, the assistant's answer
 * goes to the chat the conversation is bound to, if that channel shows every
 * message on its own (iMessage). The helper's own report never does.
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { setConfig } from "./helpers/set-config.js";

setConfig("memory", { enabled: false });

import { Conversation } from "../daemon/conversation.js";
import {
  deleteConversation,
  setConversation,
} from "../daemon/conversation-registry.js";
import { RiskLevel } from "../permissions/types.js";
import {
  createConversation,
  getMessages,
} from "../persistence/conversation-crud.js";
import { initializeDb } from "../persistence/db-init.js";
import { upsertBinding } from "../persistence/external-conversation-store.js";
import { defaultMaxTokensContinuePlugin } from "../plugins/defaults/index.js";
import { registerPlugin, unregisterPlugin } from "../plugins/registry.js";
import type { ProviderResponse } from "../providers/types.js";
import * as gatewayClient from "../runtime/gateway-client.js";
import { injectMessageIntoParent } from "../subagent/notify.js";
import { registerTool } from "../tools/registry.js";
import {
  createMockProvider,
  textResponse,
  toolUseResponse,
} from "./helpers/mock-provider.js";
import { waitFor } from "./helpers/wait-for.js";

await initializeDb();

const CHECK_TOOL = "check_findings";
registerTool({
  name: CHECK_TOOL,
  description: "test tool",
  category: "test",
  defaultRiskLevel: RiskLevel.Low,
  input_schema: { type: "object", properties: {} },
  execute: async () => ({ content: "two options", isError: false }),
});

const REPORT = '[Subagent "research" completed]\n\nraw findings';
const REPORT_METADATA = {
  subagentNotification: {
    subagentId: "sub-1",
    label: "research",
    status: "completed",
    conversationId: "sub-conv-1",
  },
};

let conversation: Conversation;
let processingWhenSent: boolean[] = [];
let sent: Array<{ chatId: string; text: string | undefined }> = [];
let deliverSpy: ReturnType<typeof spyOn> | undefined;

function open(responses: ProviderResponse[], channel?: string): string {
  const { id } = createConversation("helper report");
  if (channel) {
    upsertBinding({
      conversationId: id,
      sourceChannel: channel,
      externalChatId: "chat-1",
    });
  }
  conversation = new Conversation(
    id,
    createMockProvider(responses).provider,
    "system prompt",
    () => {},
    "/tmp",
    { maxTokens: 4096 },
  );
  conversation.setTrustContext({
    trustClass: "guardian",
    sourceChannel: "vellum",
  });
  setConversation(id, conversation);
  return id;
}

async function turnFinished(id: string, answers: number): Promise<void> {
  await waitFor(
    () =>
      !conversation.isProcessing() &&
      getMessages(id).filter((m) => m.role === "assistant").length === answers,
  );
}

beforeEach(() => {
  sent = [];
  processingWhenSent = [];
  deliverSpy = spyOn(gatewayClient, "deliverChannelReply").mockImplementation(
    async (_callbackUrl, payload) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      sent.push({ chatId: payload.chatId, text: payload.text });
      processingWhenSent.push(conversation.isProcessing());
      return { ok: true, ts: `linq-${sent.length}` };
    },
  );
});

afterEach(() => {
  deliverSpy?.mockRestore();
  unregisterPlugin(defaultMaxTokensContinuePlugin.manifest.name);
  deleteConversation(conversation.conversationId);
  conversation.dispose();
});

describe("answers to a helper's report", () => {
  test("go to the iMessage chat as written, before the next turn can start", async () => {
    const id = open(
      [
        {
          ...toolUseResponse("tu-1", CHECK_TOOL, {}),
          content: [
            { type: "text", text: "checking what it found" },
            { type: "tool_use", id: "tu-1", name: CHECK_TOOL, input: {} },
          ],
        },
        textResponse("the research is done: two options"),
      ],
      "imessage",
    );

    injectMessageIntoParent(id, REPORT, REPORT_METADATA);
    await turnFinished(id, 2);

    expect(sent).toEqual([
      { chatId: "chat-1", text: "checking what it found" },
      { chatId: "chat-1", text: "the research is done: two options" },
    ]);
    expect(processingWhenSent).toEqual([true, true]);
    const [first] = getMessages(id).filter((m) => m.role === "assistant");
    expect(JSON.parse(JSON.parse(first!.metadata!).providerMeta)).toMatchObject(
      {
        source: "imessage",
        conversationExternalId: "chat-1",
        messageId: "linq-1",
      },
    );
  });

  test("an answer cut off at the output limit goes out whole", async () => {
    registerPlugin(defaultMaxTokensContinuePlugin);
    const id = open(
      [
        { ...textResponse("the first half"), stopReason: "max_tokens" },
        textResponse("and the second half"),
      ],
      "imessage",
    );

    injectMessageIntoParent(id, REPORT, REPORT_METADATA);
    await turnFinished(id, 2);

    expect(sent.map(({ text }) => text)).toEqual([
      "the first half",
      "and the second half",
    ]);
  });

  test("two reports answered in one turn send that answer once", async () => {
    const id = open([textResponse("both are done")], "imessage");

    injectMessageIntoParent(id, REPORT, REPORT_METADATA);
    injectMessageIntoParent(id, REPORT, REPORT_METADATA);
    await turnFinished(id, 1);

    expect(sent).toEqual([{ chatId: "chat-1", text: "both are done" }]);
  });

  test("stay silent when the assistant has nothing to say", async () => {
    const id = open([textResponse("<no_response/>")], "imessage");

    injectMessageIntoParent(id, REPORT, REPORT_METADATA);
    await turnFinished(id, 1);

    expect(sent).toEqual([]);
  });

  test.each(["no chat", "slack"])(
    "stay in the app for a conversation bound to %s",
    async (channel) => {
      const id = open(
        [textResponse("done")],
        channel === "slack" ? channel : undefined,
      );

      injectMessageIntoParent(id, REPORT, REPORT_METADATA);
      await turnFinished(id, 1);

      expect(sent).toEqual([]);
    },
  );

  test("a queued app message's reply stays in the app", async () => {
    const id = open([textResponse("hi from the app")], "imessage");

    conversation.enqueueMessage({ content: "hello", queueWhenIdle: true });
    await conversation.kickDrainQueue("loop_complete", "test");
    await turnFinished(id, 1);

    expect(sent).toEqual([]);
  });
});

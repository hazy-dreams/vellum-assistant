/**
 * The Codex subscription endpoint picks the replica holding a conversation's
 * prompt cache from the request's session headers. A summary call without them
 * re-reads the whole history uncached.
 */
import { beforeEach, describe, expect, mock, test } from "bun:test";

mock.module("../persistence/conversation-crud.js", () => ({
  setConversationProcessingStartedAt: () => {},
  isConversationProcessing: () => false,
  getMessages: () => [],
  reserveMessage: mock(async () => ({ id: "msg-reserve" })),
}));

mock.module("../persistence/attachments-store.js", () => ({
  getAttachmentMetadataForMessage: () => [],
  getAttachmentContent: () => null,
}));

mock.module("../persistence/llm-request-log-store.js", () => ({
  recordRequestLog: () => "mock-log",
}));

interface SentRequest {
  params: Record<string, unknown>;
  headers: Record<string, string> | undefined;
}

const sentRequests: SentRequest[] = [];

const COMPACTION_RESPONSE = `<compaction_result>
<summary>
Earlier turns summarized here.
</summary>
<key_state>
- Nothing pending.
</key_state>
<tail_start timestamp="2026-05-21 (Thursday) 10:00:00 -05:00 (America/Chicago)" preview="tail anchor message" />
</compaction_result>`;

mock.module("openai", () => ({
  default: class MockOpenAI {
    responses = {
      create: async (
        params: Record<string, unknown>,
        options?: { headers?: Record<string, string> },
      ) => {
        sentRequests.push({ params, headers: options?.headers });
        return {
          [Symbol.asyncIterator]: async function* () {
            yield {
              type: "response.output_text.delta",
              delta: COMPACTION_RESPONSE,
            };
            yield {
              type: "response.completed",
              response: {
                model: "gpt-6.2-sol",
                status: "completed",
                output: [],
                usage: { input_tokens: 10, output_tokens: 5 },
              },
            };
          },
        };
      },
    };
  },
}));

import {
  runAssistantDrivenCompaction,
  runEmergencyCompaction,
} from "../context/compactor.js";
import { OpenAIResponsesProvider } from "../providers/openai/responses-provider.js";
import { RetryProvider } from "../providers/retry.js";
import type { Message } from "../providers/types.js";

const CONVERSATION_ID = "conv-cache-routing";

const MESSAGES: Message[] = [
  { role: "user", content: [{ type: "text", text: "old user turn" }] },
  { role: "assistant", content: [{ type: "text", text: "old reply" }] },
  { role: "user", content: [{ type: "text", text: "tail anchor message" }] },
  {
    role: "assistant",
    content: [{ type: "tool_use", id: "tool-1", name: "bash", input: {} }],
  },
  {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: "tool-1", content: "ok" }],
  },
];

describe("compaction requests on the Codex subscription endpoint", () => {
  beforeEach(() => {
    sentRequests.length = 0;
  });

  test.each([
    ["regular", runAssistantDrivenCompaction],
    ["emergency", runEmergencyCompaction],
  ])("%s compaction is pinned to its conversation", async (_name, compact) => {
    await compact({
      conversationId: CONVERSATION_ID,
      messages: MESSAGES,
      provider: new RetryProvider(
        new OpenAIResponsesProvider("sk-test", "gpt-6.2-sol", {
          codexSubscription: true,
        }),
      ),
      systemPrompt: "you are a test assistant",
      compaction: { enabled: true, autoThreshold: 0.7 },
      maxInputTokens: 100_000,
      previousEstimatedInputTokens: 90_000,
    });

    expect(sentRequests).toHaveLength(1);
    expect(sentRequests[0]!.params.prompt_cache_key).toBe(CONVERSATION_ID);
    expect(sentRequests[0]!.headers).toMatchObject({
      "session-id": CONVERSATION_ID,
      "thread-id": CONVERSATION_ID,
    });
  });
});

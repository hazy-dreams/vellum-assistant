/**
 * `applyHarnessSummary`: saving a compaction an agent harness ran on its own
 * session. The harness already wrote the summary, so the summary provider is
 * never called.
 */
import { describe, expect, mock, test } from "bun:test";

mock.module("../persistence/conversation-crud.js", () => ({
  setConversationProcessingStartedAt: () => {},
  isConversationProcessing: () => false,
  getMessages: () => [],
}));

mock.module("../persistence/attachments-store.js", () => ({
  getAttachmentMetadataForMessage: () => [],
  getAttachmentContent: () => null,
}));

mock.module("../persistence/llm-request-log-store.js", () => ({
  recordRequestLog: () => {},
}));

import {
  applyHarnessSummary,
  CONTEXT_SUMMARY_MARKER,
  isSyntheticCompactionMessage,
} from "../context/compactor.js";
import type { Message, Provider } from "../providers/types.js";

const user = (text: string): Message => ({
  role: "user",
  content: [{ type: "text", text }],
});
const assistant = (text: string): Message => ({
  role: "assistant",
  content: [{ type: "text", text }],
});
const toolUse: Message = {
  role: "assistant",
  content: [{ type: "tool_use", id: "toolu_1", name: "bash", input: {} }],
};
const toolResult: Message = {
  role: "user",
  content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }],
};

function run(
  messages: Message[],
  summary: string,
  tailStartIndex: number,
  nonPersistedPrefixCount = 0,
) {
  let providerCalls = 0;
  const provider: Provider = {
    name: "mock-provider",
    sendMessage: async () => {
      providerCalls++;
      throw new Error("the harness summary needs no summary call");
    },
  };
  const result = applyHarnessSummary({
    conversationId: "conv-harness",
    messages,
    provider,
    systemPrompt: "system",
    compaction: { enabled: true, autoThreshold: 0.7 },
    maxInputTokens: 100_000,
    previousEstimatedInputTokens: 90_000,
    nonPersistedPrefixCount,
    summary,
    tailStartIndex,
  });
  return { result, providerCalls };
}

describe("applyHarnessSummary", () => {
  const history = [
    user("Plan the trip"),
    assistant("Booked the flight"),
    user("Now the hotel"),
    toolUse,
    toolResult,
  ];

  test("replaces history before the cut with the harness summary, keeping the tail verbatim", () => {
    const { result, providerCalls } = run(history, "  Trip planned.  ", 3);
    expect(providerCalls).toBe(0);
    expect(result.compacted).toBe(true);
    expect(result.summaryCalls).toBe(0);
    expect(result.summaryText).toBe("Trip planned.");
    expect(result.compactedMessages).toBe(3);
    expect(result.compactedPersistedMessages).toBe(3);
    expect(result.preservedTailMessages).toBe(2);
    const [head, ...tail] = result.messages;
    expect(isSyntheticCompactionMessage(head)).toBe(true);
    expect(head?.role).toBe("assistant");
    const headText = head?.content[0];
    expect(headText?.type === "text" && headText.text).toContain(
      CONTEXT_SUMMARY_MARKER,
    );
    expect(headText?.type === "text" && headText.text).toContain(
      "Trip planned.",
    );
    expect(tail).toEqual([toolUse, toolResult]);
  });

  test("does not count summarized synthetic head messages as saved rows", () => {
    const { result } = run(history, "Trip planned.", 3, 1);
    expect(result.compactedMessages).toBe(3);
    expect(result.compactedPersistedMessages).toBe(2);
  });

  test.each([
    ["an empty summary", "   ", 3],
    ["a cut at the head", "Trip planned.", 0],
    ["a cut past the end", "Trip planned.", 6],
    ["a fractional cut", "Trip planned.", 2.5],
    ["a tail opening on a tool result", "Trip planned.", 4],
  ])("saves nothing for %s", (_label, summary, tailStartIndex) => {
    const { result, providerCalls } = run(history, summary, tailStartIndex);
    expect(providerCalls).toBe(0);
    expect(result.compacted).toBe(false);
    expect(result.messages).toBe(history);
    expect(result.compactedMessages).toBe(0);
  });
});

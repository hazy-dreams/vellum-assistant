/**
 * The compaction summary call bounds its own input to the context window.
 *
 * With no tool pair to anchor an emergency split, an overflow recovery routes
 * the full conversation straight into `runAssistantDrivenCompaction`, as does
 * moving a chat whose model kept its own session. If that history exceeds the
 * window, its oldest part is summarized first, or front-truncated when that
 * fails, so the final request still fits. Below the window the
 * request is sent untouched so its prefix stays byte-aligned with the agent's
 * warm cache (the budget-path cache reuse must not regress).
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

import { runAssistantDrivenCompaction } from "../context/compactor.js";
import { estimatePromptTokens } from "../context/token-estimator.js";
import type { Message, Provider } from "../providers/types.js";

const TRUNCATION_MARKER = "summary covers only the visible portion";

function turnTimestamp(turn: number): string {
  const hour = String(10 + Math.floor(turn / 60)).padStart(2, "0");
  const minute = String(turn % 60).padStart(2, "0");
  return `2026-05-21 (Thursday) ${hour}:${minute}:00 -05:00 (America/Chicago)`;
}

function userTurn(turn: number, body: string): Message {
  return {
    role: "user",
    content: [
      {
        type: "text",
        text: `<turn_context>\ncurrent_time: ${turnTimestamp(
          turn,
        )}\n</turn_context>\n[U${turn}] ${body}`,
      },
    ],
  };
}

function assistantTurn(turn: number, body: string): Message {
  return {
    role: "assistant",
    content: [{ type: "text", text: `[A${turn}] ${body}` }],
  };
}

const SUMMARY = "Earlier turns summarized in the assistant's own voice.";

function compactionResponse(tailTurn: number, preview: string): string {
  return `<compaction_result>
<summary>
${SUMMARY}
</summary>
<key_state>
- Nothing critical pending.
</key_state>
<tail_start timestamp="${turnTimestamp(tailTurn)}" preview="${preview}" />
</compaction_result>`;
}

function textOf(messages: Message[]): string {
  return messages
    .flatMap(({ content }) => content)
    .map((block) => ("text" in block ? block.text : ""))
    .join("\n");
}

/** Answers `response`, and `earlierPart` when asked for an earlier part. */
function makeCapturingProvider(
  response: string,
  earlierPart: (call: number) => string = () => "unused",
): {
  provider: Provider;
  requests: Message[][];
  lastRequest: () => Message[] | null;
} {
  const requests: Message[][] = [];
  const provider: Provider = {
    name: "mock-provider",
    sendMessage: async (messages: Message[]) => {
      requests.push(messages);
      const text = textOf(messages).includes("this is its earlier part")
        ? earlierPart(requests.length)
        : response;
      return {
        content: [{ type: "text", text }],
        model: "mock-model",
        usage: { inputTokens: 100, outputTokens: 50 },
        stopReason: "end_turn",
      };
    },
  };
  return { provider, requests, lastRequest: () => requests.at(-1) ?? null };
}

function heavyTurns(count: number): Message[] {
  return Array.from({ length: count }, (_, turn) => [
    userTurn(turn, "Heavy user turn body that carries real weight. ".repeat(8)),
    assistantTurn(
      turn,
      "Heavy assistant reply that also carries weight. ".repeat(8),
    ),
  ]).flat();
}

function compact(
  messages: Message[],
  provider: Provider,
  overrides: { fixedTailStartIndex?: number } = {},
) {
  return runAssistantDrivenCompaction({
    conversationId: "conv-test",
    messages,
    provider,
    systemPrompt: "system",
    compaction: { enabled: true, autoThreshold: 0.7 },
    maxInputTokens: 10_000,
    force: true,
    previousEstimatedInputTokens: 90_000,
    ...overrides,
  });
}

function estimate(messages: Message[]): number {
  return estimatePromptTokens(messages, "system", {
    providerName: "mock-provider",
  });
}

describe("runAssistantDrivenCompaction: summary call input budget", () => {
  test("summarizes a history many windows long part by part", async () => {
    const messages = heavyTurns(200);
    const { provider, requests } = makeCapturingProvider(
      compactionResponse(198, "Heavy user turn body"),
      (call) => `Part ${call} in short.`,
    );

    const result = await compact(messages, provider);

    expect(result.compacted).toBe(true);
    expect(requests.length).toBeGreaterThan(3);
    for (const request of requests) {
      expect(estimate(request)).toBeLessThan(10_000);
    }
    // Every turn reaches the model once, and each part carries the summary of
    // the ones before it.
    const sent = requests.map(textOf);
    for (let turn = 0; turn < 200; turn++) {
      expect(sent.filter((text) => text.includes(`[U${turn}] `))).toHaveLength(
        1,
      );
      expect(sent.filter((text) => text.includes(`[A${turn}] `))).toHaveLength(
        1,
      );
    }
    for (const [index, text] of sent.slice(1).entries()) {
      expect(text).toContain(`Part ${index + 1} in short.`);
    }
    expect(sent.at(-1)).not.toContain(TRUNCATION_MARKER);

    expect(result.summaryCalls).toBe(requests.length);
    expect(result.summaryInputTokens).toBe(100 * requests.length);
    expect(result.summaryOutputTokens).toBe(50 * requests.length);
  });

  test("never folds the messages the caller keeps into a summary", async () => {
    const messages = heavyTurns(40);
    const { provider, requests } = makeCapturingProvider(
      compactionResponse(0, ""),
      (call) => `Part ${call} in short.`,
    );

    const result = await compact(messages, provider, {
      fixedTailStartIndex: 20,
    });

    expect(result.compacted).toBe(true);
    expect(textOf(requests[0]!)).toContain("[A9] ");
    expect(textOf(requests[0]!)).not.toContain("[U10] ");
    // What is kept is too long on its own, so the request drops some of it, but
    // not the summary.
    expect(estimate(requests.at(-1)!)).toBeLessThan(10_000);
    expect(textOf(requests.at(-1)!)).toContain("Part 1 in short.");
    expect(result.messages).toHaveLength(1 + messages.length - 20);
  });

  test("drops the oldest messages when their summary fails", async () => {
    const { provider, lastRequest } = makeCapturingProvider(
      compactionResponse(38, "Heavy user turn body"),
      () => "",
    );

    const result = await compact(heavyTurns(40), provider);

    expect(result.compacted).toBe(true);
    const sent = lastRequest()!;
    expect(estimate(sent)).toBeLessThan(10_000);
    expect(textOf(sent)).toContain(TRUNCATION_MARKER);
  });

  test("sends the full history untouched when it already fits below the budget", async () => {
    // GIVEN a small history whose estimate is well under the window — the
    // common budget-triggered compaction.
    const messages: Message[] = [];
    for (let i = 0; i < 8; i++) {
      messages.push(userTurn(i, "short user turn body"));
      messages.push(assistantTurn(i, "short assistant reply body"));
    }

    const maxInputTokens = 200_000;
    const prefixBudget =
      maxInputTokens - 800 - Math.floor(maxInputTokens * 0.15);
    expect(estimate(messages)).toBeLessThan(prefixBudget);

    const { provider, lastRequest } = makeCapturingProvider(
      compactionResponse(6, "short user turn body"),
    );

    // WHEN the summary call runs against the below-budget history.
    const result = await runAssistantDrivenCompaction({
      conversationId: "conv-test",
      messages,
      provider,
      systemPrompt: "system",
      compaction: { enabled: true, autoThreshold: 0.7 },
      maxInputTokens,
      force: true,
      previousEstimatedInputTokens: 90_000,
    });

    expect(result.compacted).toBe(true);

    // THEN no truncation marker is prepended and the request carries every
    // history message plus the single instruction, with the leading message
    // byte-identical to the original — keeping the prefix cache warm.
    const sent = lastRequest();
    expect(sent).not.toBeNull();
    expect(sent?.length).toBe(messages.length + 1);
    const firstBlock = sent?.[0]?.content[0];
    const firstText = firstBlock && "text" in firstBlock ? firstBlock.text : "";
    expect(firstText).not.toContain(TRUNCATION_MARKER);
    const originalFirst = messages[0]?.content[0];
    expect(firstText).toBe(
      originalFirst && "text" in originalFirst ? originalFirst.text : "",
    );
  });
});

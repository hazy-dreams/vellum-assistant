import { afterEach, describe, expect, spyOn, test } from "bun:test";

import * as compactModule from "../plugins/defaults/compaction/compact.js";
import type { ContextWindowResult } from "../plugins/defaults/compaction/window-manager.js";
import type { Message } from "../providers/types.js";
import { HarnessCompaction, harnessTailStart } from "./harness-compaction.js";
import type { AgentEvent } from "./loop.js";

const user = (text: string): Message => ({
  role: "user",
  content: [{ type: "text", text }],
});
const assistant = (text: string): Message => ({
  role: "assistant",
  content: [{ type: "text", text }],
});

describe("harnessTailStart", () => {
  test("keeps the last exchange, from the last assistant message on", () => {
    expect(
      harnessTailStart([
        user("a"),
        assistant("b"),
        user("c"),
        assistant("d"),
        user("e"),
      ]),
    ).toBe(3);
  });

  test("keeps nothing when no assistant message follows the head", () => {
    expect(harnessTailStart([assistant("head"), user("a"), user("b")])).toBe(3);
  });
});

describe("HarnessCompaction", () => {
  const restore: Array<() => void> = [];
  afterEach(() => {
    for (const undo of restore.splice(0)) {
      undo();
    }
  });

  const history = [user("a"), assistant("b"), user("c"), assistant("d")];
  const summaryHead = assistant("<context_summary>\nsaved\n</context_summary>");

  function stubCompact(compacted: boolean) {
    const spy = spyOn(compactModule, "defaultCompact").mockImplementation(
      async (args) =>
        ({
          messages: compacted ? [summaryHead, history[3]!] : args.messages,
          compacted,
          previousEstimatedInputTokens: 1000,
          estimatedInputTokens: compacted ? 100 : 1000,
          maxInputTokens: 2000,
          thresholdTokens: 1400,
          compactedMessages: compacted ? 3 : 0,
          compactedPersistedMessages: compacted ? 3 : 0,
          summaryCalls: 0,
          summaryInputTokens: 0,
          summaryOutputTokens: 0,
          summaryModel: "",
          summaryText: compacted ? "saved" : "",
        }) satisfies ContextWindowResult,
    );
    restore.push(() => spy.mockRestore());
    return spy;
  }

  function harness(injectionLedgerResets?: Set<string>) {
    const events: AgentEvent[] = [];
    return {
      events,
      compaction: new HarnessCompaction({
        conversationId: "conv-harness",
        requestId: "req-1",
        emit: (event) => {
          events.push(event);
        },
        injectionLedgerResets,
      }),
    };
  }

  test("saves the harness summary through the shared pipeline as one start/strip/end sequence", async () => {
    const compact = stubCompact(true);
    const { events, compaction } = harness();
    await compaction.started(history);
    await compaction.started(history);
    const result = await compaction.finished(history, "saved");

    expect(result).toEqual([summaryHead, history[3]!]);
    expect(compact).toHaveBeenCalledTimes(1);
    expect(compact.mock.calls[0]![0]).toMatchObject({
      conversationId: "conv-harness",
      messages: history,
      force: true,
      fixedTailStartIndex: 3,
      harnessSummary: "saved",
    });
    expect(events.map((event) => event.type)).toEqual([
      "context_compacting",
      "history_stripped",
      "compaction_completed",
    ]);
    const [start, strip, end] = events as [
      Extract<AgentEvent, { type: "context_compacting" }>,
      Extract<AgentEvent, { type: "history_stripped" }>,
      Extract<AgentEvent, { type: "compaction_completed" }>,
    ];
    expect(start).toMatchObject({ requestId: "req-1", trigger: "budget" });
    expect(strip.compactionId).toBe(start.compactionId);
    expect(end).toMatchObject({
      compactionId: start.compactionId,
      requestId: "req-1",
      startedAt: start.startedAt,
      compacted: true,
    });
  });

  test("records a compaction only the harness can read without a summary", async () => {
    const compact = stubCompact(true);
    const { events, compaction } = harness();
    await compaction.started(history);
    const result = await compaction.kept(
      history,
      {
        content: [],
        model: "gpt-5.5",
        stopReason: "stop",
        usage: { inputTokens: 1_900, outputTokens: 40 },
      },
      2_000,
    );

    expect(result).toEqual(history);
    expect(compact).not.toHaveBeenCalled();
    expect(events.map((event) => event.type)).toEqual([
      "context_compacting",
      "history_stripped",
      "compaction_completed",
    ]);
    expect(events.at(-1)).toMatchObject({
      compacted: false,
      previousEstimatedInputTokens: 1_900,
      estimatedInputTokens: 40,
      maxInputTokens: 2_000,
    });
  });

  test("starts the sequence itself when the harness never reported compacting", async () => {
    stubCompact(true);
    const { events, compaction } = harness();
    await compaction.finished(history, "saved");
    expect(events.map((event) => event.type)).toEqual([
      "context_compacting",
      "history_stripped",
      "compaction_completed",
    ]);
  });

  test("continues from the history the dispatcher committed when nothing was saved", async () => {
    stubCompact(false);
    const injected: Message = {
      role: "user",
      content: [
        {
          type: "text",
          text: "<channel_capabilities>\nweb\n</channel_capabilities>",
        },
        { type: "text", text: "c" },
      ],
    };
    const messages = [user("a"), assistant("b"), injected];

    const kept = harness(new Set());
    expect(await kept.compaction.finished(messages, "saved")).toBe(messages);

    // The dispatcher reports a ledger reset by adding the compaction id.
    const resets = new Set<string>();
    const events: AgentEvent[] = [];
    const reset = new HarnessCompaction({
      conversationId: "conv-harness",
      requestId: "req-1",
      emit: (event) => {
        events.push(event);
        if (event.type === "compaction_completed") {
          resets.add(event.compactionId);
        }
      },
      injectionLedgerResets: resets,
    });
    const result = await reset.finished(messages, "saved");
    expect(result.at(-1)).toEqual(user("c"));
    expect(resets.size).toBe(0);
  });
});

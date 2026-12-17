/**
 * The "Compacting context" activity label must be replaced once the pass
 * ends: the client keeps showing a label until the next activity state, and
 * the model's resumed thinking does not always send one.
 */
import { describe, expect, test } from "bun:test";

import type { AgentEvent } from "../agent/loop.js";
import {
  createEventHandlerState,
  dispatchAgentEvent,
  type EventHandlerDeps,
} from "../daemon/conversation-agent-loop-handlers.js";

type ActivityCall = [string, string, { statusText?: string } | undefined];

function fixture() {
  const activity: ActivityCall[] = [];
  const deps = {
    ctx: {
      conversationId: "conversation-compaction-status",
      messages: [],
      emitActivityState: (
        phase: string,
        reason: string,
        opts?: { statusText?: string },
      ) => {
        activity.push([phase, reason, opts]);
      },
    },
    reqId: "req-1",
    onEvent: () => {},
    rlog: { warn: () => {}, info: () => {}, debug: () => {} },
  } as unknown as EventHandlerDeps;
  return { state: createEventHandlerState(), deps, activity };
}

describe("compaction activity status", () => {
  test("a finished pass replaces the compacting label", async () => {
    const { state, deps, activity } = fixture();
    const messages = [
      {
        role: "user" as const,
        content: [{ type: "text" as const, text: "hi" }],
      },
    ];
    await dispatchAgentEvent(state, deps, {
      type: "context_compacting",
      compactionId: "c-1",
      requestId: "req-1",
      trigger: "budget",
      startedAt: 1,
      messages,
    } as AgentEvent);
    expect(activity.at(-1)?.[1]).toBe("context_compacting");

    await dispatchAgentEvent(state, deps, {
      type: "compaction_completed",
      compactionId: "c-1",
      requestId: "req-1",
      trigger: "budget",
      startedAt: 1,
      finishedAt: 2,
      compacted: false,
      messages,
    } as unknown as AgentEvent);

    const last = activity.at(-1);
    expect(last?.[0]).toBe("thinking");
    expect(last?.[1]).toBe("thinking_delta");
    expect(last?.[2]?.statusText).toBe("Thinking");
  });
});

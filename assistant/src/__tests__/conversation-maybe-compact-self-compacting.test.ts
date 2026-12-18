import { describe, expect, mock, test } from "bun:test";

import { Conversation } from "../daemon/conversation.js";

/** The real `maybeCompact` over a stand-in for the state it reads. */
function conversation(compactsItself: boolean) {
  const result = { compacted: true };
  const runCompaction = mock(
    async (_force: boolean, _sizing?: unknown) => result,
  );
  const self = {
    compactsItself: () => compactsItself,
    agentLoop: { compactionCircuit: { isOpen: async () => false } },
    runCompaction,
  };
  return {
    result,
    runCompaction,
    maybeCompact: () =>
      Conversation.prototype.maybeCompact.call(self as unknown as Conversation),
  };
}

describe("Conversation.maybeCompact", () => {
  test("leaves a conversation whose model compacts its own session", async () => {
    const claude = conversation(true);
    expect(await claude.maybeCompact()).toBeNull();
    expect(claude.runCompaction).not.toHaveBeenCalled();
  });

  test("runs the auto-threshold compaction otherwise", async () => {
    const native = conversation(false);
    const outcome: unknown = await native.maybeCompact();
    expect(outcome).toBe(native.result);
    expect(native.runCompaction).toHaveBeenCalledWith(false, undefined);
  });
});

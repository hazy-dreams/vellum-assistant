import { beforeEach, describe, expect, mock, test } from "bun:test";

interface Row {
  id: string;
  lastMessageAt: number | null;
  updatedAt: number;
  contextCompactedAt: number | null;
}

let rows: Row[] = [];
const listFilters: unknown[] = [];
mock.module("../persistence/conversation-queries.js", () => ({
  listConversations: (filter: unknown) => {
    listFilters.push(filter);
    return rows;
  },
}));

class FakeConversation {
  tokens = 0;
  busy = false;
  selfCompacting = false;
  claimLost = false;
  compactCalls = 0;
  released: number[] = [];
  drained = 0;
  contextWindowManager = { estimateInputTokens: () => this.tokens };
  getMessages() {
    return [];
  }
  hasInFlightWork() {
    return this.busy;
  }
  compactsItself() {
    return this.selfCompacting;
  }
  async acquireProcessingFenced() {
    return this.claimLost ? null : 7;
  }
  releaseProcessing(owner: number) {
    this.released.push(owner);
    return true;
  }
  async kickDrainQueue() {
    this.drained++;
  }
  async forceCompact() {
    this.compactCalls++;
    return {
      compacted: true,
      previousEstimatedInputTokens: this.tokens,
      estimatedInputTokens: 90_000,
    };
  }
}

const conversations = new Map<string, FakeConversation>();
mock.module("../daemon/conversation-store.js", () => ({
  getConversationIfExists: async (id: string) => conversations.get(id) ?? null,
}));

const { runIdleCompaction, QUIET_MS, MIN_TOKENS } =
  await import("../daemon/idle-compaction.js");

const NOW = 1_800_000_000_000;

function add(
  id: string,
  quietFor: number,
  tokens: number,
  extra?: Partial<Row>,
) {
  rows.push({
    id,
    lastMessageAt: NOW - quietFor,
    updatedAt: NOW - quietFor,
    contextCompactedAt: null,
    ...extra,
  });
  const conversation = new FakeConversation();
  conversation.tokens = tokens;
  conversations.set(id, conversation);
  return conversation;
}

describe("runIdleCompaction", () => {
  beforeEach(() => {
    rows = [];
    listFilters.length = 0;
    conversations.clear();
  });

  test("only lists iMessage conversations", async () => {
    await runIdleCompaction(NOW);
    expect(listFilters).toEqual([{ originChannel: "imessage" }]);
  });

  test("compacts a conversation quiet for 4h and over 200k, then releases and drains", async () => {
    const c = add("quiet-big", QUIET_MS, MIN_TOKENS + 1);
    expect(await runIdleCompaction(NOW)).toEqual(["quiet-big"]);
    expect(c.compactCalls).toBe(1);
    expect(c.released).toEqual([7]);
    expect(c.drained).toBe(1);
  });

  test("leaves a conversation that was active within 4h", async () => {
    const c = add("recent", QUIET_MS - 1, MIN_TOKENS + 1);
    expect(await runIdleCompaction(NOW)).toEqual([]);
    expect(c.compactCalls).toBe(0);
  });

  test("leaves a conversation at or under 200k", async () => {
    const c = add("small", QUIET_MS, MIN_TOKENS);
    expect(await runIdleCompaction(NOW)).toEqual([]);
    expect(c.compactCalls).toBe(0);
  });

  test("skips a conversation already compacted since its last message", async () => {
    const c = add("done", QUIET_MS, MIN_TOKENS + 1, {
      contextCompactedAt: NOW - QUIET_MS + 1,
    });
    expect(await runIdleCompaction(NOW)).toEqual([]);
    expect(c.compactCalls).toBe(0);
  });

  test("leaves a conversation whose model compacts its own session", async () => {
    const c = add("claude", QUIET_MS, MIN_TOKENS + 1);
    c.selfCompacting = true;
    expect(await runIdleCompaction(NOW)).toEqual([]);
    expect(c.compactCalls).toBe(0);
    expect(c.released).toEqual([]);
  });

  test("skips a busy conversation and one whose claim is lost", async () => {
    const busy = add("busy", QUIET_MS, MIN_TOKENS + 1);
    busy.busy = true;
    const raced = add("raced", QUIET_MS, MIN_TOKENS + 1);
    raced.claimLost = true;
    expect(await runIdleCompaction(NOW)).toEqual([]);
    expect(busy.compactCalls + raced.compactCalls).toBe(0);
    expect(raced.released).toEqual([]);
  });

  test("releases the claim when compaction throws", async () => {
    const c = add("throws", QUIET_MS, MIN_TOKENS + 1);
    c.forceCompact = async () => {
      throw new Error("summary failed");
    };
    await expect(runIdleCompaction(NOW)).rejects.toThrow("summary failed");
    expect(c.released).toEqual([7]);
    expect(c.drained).toBe(1);
  });
});

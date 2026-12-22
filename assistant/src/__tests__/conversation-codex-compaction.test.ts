import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, mock, test } from "bun:test";

import { Conversation } from "../daemon/conversation.js";
import { formatCompactResult } from "../daemon/conversation-process.js";
import { createConversation } from "../persistence/conversation-crud.js";
import { findConversationDir } from "../persistence/conversation-disk-view.js";
import { initializeDb } from "../persistence/db-init.js";
import type { ContextWindowResult } from "../plugins/defaults/compaction/window-manager.js";
import {
  seenMark,
  writeCodexSession,
} from "../providers/openai/codex-session/state.js";
import type { Message, SendMessageOptions } from "../providers/types.js";
import { setConfig } from "./helpers/set-config.js";

await initializeDb();
setConfig("llm", { codex: { executablePath: process.execPath } });

const history: Message[] = [
  { role: "user", content: [{ type: "text", text: "Hello" }] },
  { role: "assistant", content: [{ type: "text", text: "Hi" }] },
];

/** `forceCompact` in a ChatGPT chat, over a stand-in for the rest of it. */
function chatgptChat({ held }: { held: boolean }) {
  const { id } = createConversation("Codex chat");
  const directory = findConversationDir(id)!;
  mkdirSync(directory, { recursive: true });
  if (held) {
    const recordPath = join(directory, "record.jsonl");
    writeFileSync(recordPath, "record");
    writeCodexSession(directory, {
      version: 1,
      threadId: "thread",
      recordPath,
      marks: [
        {
          ...seenMark(history.slice(0, 1)),
          replied: true,
          contextTokens: 9_000,
          recordBytes: 6,
        },
      ],
    });
  }
  const sendMessage = mock(
    async (_messages: Message[], _options?: SendMessageOptions) => ({
      content: [],
      model: "gpt-5.5",
      stopReason: "stop",
      usage: { inputTokens: 9_000, outputTokens: 50 },
      fromOwnSession: true,
    }),
  );
  const self = Object.assign(Object.create(Conversation.prototype), {
    conversationId: id,
    messages: history,
    resolveSizingWindow: () => ({
      effectiveContextWindow: { harness: "codex", maxInputTokens: 200_000 },
    }),
    resolveMainProvider: async () => ({ provider: { sendMessage } }),
    stripInjections: mock(async () => {}),
    runUserCompaction: (run: () => Promise<unknown>) => run(),
    runCompaction: mock(async () => "Vellum's own compaction"),
  });
  Object.defineProperty(self, "contextWindowManager", {
    value: { tokenCountInputs: { systemPrompt: "System", tools: [] } },
  });
  return { self, directory, sendMessage };
}

describe("compacting a ChatGPT chat", () => {
  test("has Codex compact its session and keeps every message", async () => {
    const { self, directory, sendMessage } = chatgptChat({ held: true });

    const result: ContextWindowResult = await self.forceCompact();

    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [messages, options] = sendMessage.mock.calls[0]!;
    expect(messages).toBe(history);
    expect(options!.config!.codexSession).toEqual({
      directory,
      maxInputTokens: 200_000,
      compact: true,
    });
    expect(result).toMatchObject({
      compacted: true,
      compactedMessages: 0,
      previousEstimatedInputTokens: 9_000,
      summaryText: "",
    });
    expect(result.messages).toBe(history);
    expect(self.stripInjections).toHaveBeenCalledTimes(1);
    expect(self.runCompaction).not.toHaveBeenCalled();
    expect(formatCompactResult(result)).not.toContain("0 messages");
  });

  test("uses Vellum's compactor until Codex holds the chat", async () => {
    const { self, sendMessage } = chatgptChat({ held: false });

    expect(self.compactsItself()).toBe(false);
    expect(await self.forceCompact()).toBe("Vellum's own compaction");
    expect(sendMessage).not.toHaveBeenCalled();
  });

  test("measures the chat by Codex's session", () => {
    const { self } = chatgptChat({ held: true });

    expect(self.compactsItself()).toBe(true);
    expect(self.estimateContextTokens()).toBe(9_000);
  });
});

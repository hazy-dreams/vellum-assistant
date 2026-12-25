import { expect, test } from "bun:test";

import { resolveModelDisplayName } from "@/assistant/model-display";

test("a ChatGPT subscription model borrows OpenAI's name for it", () => {
  expect(resolveModelDisplayName("chatgpt", "gpt-6.1-sol")).toBe("GPT-6.1 Sol");
});

test("a subscription model nobody has named shows its id", () => {
  expect(resolveModelDisplayName("chatgpt", "gpt-future")).toBe("gpt-future");
  expect(resolveModelDisplayName("claude-agent-sdk", "opus")).toBe("opus");
});

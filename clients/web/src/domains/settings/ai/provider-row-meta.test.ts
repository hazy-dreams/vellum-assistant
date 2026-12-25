import { describe, expect, test } from "bun:test";

import { getModelsForProvider } from "@/assistant/llm-model-catalog";
import {
  isDefaultProviderId,
  providerRowMeta,
} from "@/domains/settings/ai/provider-row-meta";
import type { ProviderConnection } from "@/generated/daemon/types.gen";

function connection(auth: ProviderConnection["auth"]): ProviderConnection {
  return {
    name: "openai-conn",
    provider: "openai",
    auth,
  } as ProviderConnection;
}

describe("default-provider eligibility", () => {
  test("the chatgpt identity row can be set as default", () => {
    expect(isDefaultProviderId("chatgpt")).toBe(true);
  });
});

describe("providerRowMeta model counts", () => {
  test("an api-key openai row counts the full catalog", () => {
    const total = getModelsForProvider("openai").length;
    expect(
      providerRowMeta(
        connection({ type: "api_key", credential: "credential/openai" }),
      ),
    ).toBe(`${total} models  •  Own API key`);
  });

  test("a ChatGPT subscription row shows no built-in count", () => {
    expect(
      providerRowMeta({
        name: "chatgpt-subscription",
        provider: "chatgpt",
        auth: {
          type: "oauth_subscription",
          credential: "credential/chatgpt",
        },
      } as ProviderConnection),
    ).toBe("ChatGPT subscription");
  });
});

describe("providerRowMeta ollama endpoint", () => {
  test("ollama without a stored URL shows catalog models and keyless auth", () => {
    const total = getModelsForProvider("ollama").length;
    expect(
      providerRowMeta({
        name: "ollama",
        provider: "ollama",
        auth: { type: "none" },
      } as ProviderConnection),
    ).toBe(`${total} models  •  No API key needed`);
  });

  test("ollama with a stored URL prefixes the host", () => {
    const total = getModelsForProvider("ollama").length;
    expect(
      providerRowMeta({
        name: "ollama",
        provider: "ollama",
        auth: { type: "none" },
        baseUrl: "http://192.168.1.50:11434/v1",
      } as ProviderConnection),
    ).toBe(`192.168.1.50:11434  •  ${total} models  •  No API key needed`);
  });
});

test("Claude subscription can be default and identifies local subscription auth", () => {
  expect(isDefaultProviderId("claude-agent-sdk")).toBe(true);
  expect(
    providerRowMeta({
      ...connection({ type: "none" }),
      provider: "claude-agent-sdk",
    }),
  ).toBe("Claude subscription · Local Claude Code sign-in");
});

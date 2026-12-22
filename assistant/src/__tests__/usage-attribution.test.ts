import { beforeEach, describe, expect, test } from "bun:test";

// The pre-existing describes pin attribution under the legacy cascade
// (flag-off); the trailing describe pins the override-or-default mapping.
import { resolveCallSiteConfig } from "../config/llm-resolver.js";
import { getConfig } from "../config/loader.js";
import { type LLMCallSite } from "../config/schemas/llm.js";
import {
  resolveUsageAttribution,
  sanitizeUsageMetadataValue,
} from "../usage/attribution.js";
import { setConfig } from "./helpers/set-config.js";

/** Seed the workspace `llm` config for real; the loader schema-merges it. */
function setLlmConfig(raw: unknown): void {
  setConfig("llm", raw);
}

function expectResolvedProviderModelMatchesResolver(
  callSite: LLMCallSite,
  overrideProfile?: string,
): void {
  const snapshot = resolveUsageAttribution({
    callSite,
    ...(overrideProfile != null ? { overrideProfile } : {}),
  });
  const resolved = resolveCallSiteConfig(callSite, getConfig().llm, {
    ...(overrideProfile != null ? { overrideProfile } : {}),
  });

  expect(snapshot.resolvedProvider).toBe(resolved.provider);
  expect(snapshot.resolvedModel).toBe(resolved.model);
}

beforeEach(() => {
  setConfig("llm", {});
});

describe("sanitizeUsageMetadataValue", () => {
  test("trims, drops empty values, caps long values, and rejects controls", () => {
    expect(sanitizeUsageMetadataValue("  profile-1  ")).toBe("profile-1");
    expect(sanitizeUsageMetadataValue("   ")).toBeNull();
    expect(sanitizeUsageMetadataValue(`profile\n1`)).toBeNull();
    expect(sanitizeUsageMetadataValue("profile\u00851")).toBeNull();
    expect(sanitizeUsageMetadataValue("x".repeat(200))).toHaveLength(128);
  });
});

describe("resolveUsageAttribution — single-winner semantics", () => {
  const completeProfile = {
    source: "user",
    provider: "openai",
    provider_connection: "openai-personal",
    model: "gpt-5.5",
    maxTokens: 9000,
  };

  test("a non-forced override wins attribution on a background call site", () => {
    setLlmConfig({
      profiles: { mine: completeProfile },
      callSites: {
        conversationSummarization: { profile: "quality-optimized" },
      },
      defaultProvider: { provider: "anthropic" },
    });
    const snapshot = resolveUsageAttribution({
      callSite: "conversationSummarization",
      overrideProfile: "mine",
    });
    expect(snapshot.appliedProfile).toBe("mine");
    expect(snapshot.profileSource).toBe("conversation");
    expect(snapshot.resolvedModel).toBe("gpt-5.5");
  });

  test("attribution provider/model agree with the resolver", () => {
    setLlmConfig({
      profiles: { mine: completeProfile },
      defaultProvider: { provider: "anthropic" },
    });
    expectResolvedProviderModelMatchesResolver("conversationSummarization");
    expectResolvedProviderModelMatchesResolver("mainAgent", "mine");
  });

  test("a chat summary is credited to the model the chat runs on", () => {
    setLlmConfig({
      profiles: {
        mine: completeProfile,
        main: { ...completeProfile, model: "gpt-5.4" },
      },
      activeProfile: "main",
      defaultProvider: { provider: "anthropic" },
    });

    const inherited = resolveUsageAttribution({ callSite: "compactionAgent" });
    expect(inherited.callSite).toBe("compactionAgent");
    expect(inherited.resolvedModel).toBe("gpt-5.4");

    const pinned = resolveUsageAttribution({
      callSite: "compactionAgent",
      overrideProfile: "mine",
    });
    expect(pinned.callSite).toBe("compactionAgent");
    expect(pinned.appliedProfile).toBe("mine");
    expect(pinned.resolvedModel).toBe("gpt-5.5");
  });
});

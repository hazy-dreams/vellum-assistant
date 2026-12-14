import { describe, expect, test } from "bun:test";

import {
  resolveCallSiteConfig,
  resolveShippedDefaultProfileKey,
  selectWinningProfile,
} from "../config/llm-resolver.js";
import { LLMSchema } from "../config/schemas/llm.js";

const PROFILES = {
  opus: { source: "user", provider: "claude-agent-sdk", model: "opus" },
  haiku: { source: "user", provider: "claude-agent-sdk", model: "haiku" },
  sonnet: { source: "user", provider: "claude-agent-sdk", model: "sonnet" },
  off: {
    source: "user",
    provider: "claude-agent-sdk",
    model: "haiku",
    status: "disabled",
  },
} as const;

function llm(extra: Record<string, unknown> = {}) {
  return LLMSchema.parse({ profiles: PROFILES, ...extra });
}

describe("helper tier fallback", () => {
  test("a per-job override beats the helper", () => {
    const config = llm({
      activeProfile: "opus",
      fastHelperProfile: "haiku",
      callSites: { conversationTitle: { profile: "sonnet" } },
    });
    const winner = selectWinningProfile("conversationTitle", config);
    expect(winner).toMatchObject({
      profileName: "sonnet",
      source: "call_site",
    });
  });

  test("an unset job runs on its tier's helper", () => {
    const config = llm({
      activeProfile: "sonnet",
      smartHelperProfile: "opus",
      fastHelperProfile: "haiku",
    });
    expect(selectWinningProfile("conversationTitle", config)).toMatchObject({
      profileName: "haiku",
      source: "helper",
    });
    expect(selectWinningProfile("compactionAgent", config)).toMatchObject({
      profileName: "opus",
      source: "helper",
    });
  });

  test("an unset or unusable helper falls back to the active profile", () => {
    expect(
      selectWinningProfile("conversationTitle", llm({ activeProfile: "opus" })),
    ).toMatchObject({ profileName: "opus", source: "active" });
    expect(
      selectWinningProfile(
        "conversationTitle",
        llm({ activeProfile: "opus", fastHelperProfile: "off" }),
      ),
    ).toMatchObject({ profileName: "opus", source: "active" });
  });

  test("the main agent ignores the helpers", () => {
    const config = llm({
      activeProfile: "sonnet",
      smartHelperProfile: "opus",
      fastHelperProfile: "haiku",
    });
    expect(selectWinningProfile("mainAgent", config)).toMatchObject({
      profileName: "sonnet",
      source: "active",
    });
  });

  test("with nothing selected, the first usable profile in order wins", () => {
    const config = llm({ profileOrder: ["off", "sonnet", "opus"] });
    expect(selectWinningProfile("conversationTitle", config)).toMatchObject({
      profileName: "sonnet",
      source: "default",
    });
  });

  test("the fallback skips a verdict-only profile", () => {
    const config = LLMSchema.parse({
      profiles: {
        judge: { source: "user", provider: "typesafe", model: "jev-latest" },
        ...PROFILES,
      },
      profileOrder: ["judge", "sonnet"],
    });
    expect(selectWinningProfile("mainAgent", config)).toMatchObject({
      profileName: "sonnet",
      source: "default",
    });
  });

  test("the helper tier never leaks into the resolved config", () => {
    const config = llm({ activeProfile: "opus", fastHelperProfile: "haiku" });
    const resolved = resolveCallSiteConfig("conversationTitle", config);
    expect(resolved.model).toBe("haiku");
    expect("helper" in resolved).toBe(false);
  });

  test("no profiles at all resolves to no winner", () => {
    expect(
      selectWinningProfile("mainAgent", LLMSchema.parse({})),
    ).toMatchObject({ profileName: null, entry: null });
  });

  test("the shipped default reports the helper, then the active profile", () => {
    const config = llm({ activeProfile: "opus", fastHelperProfile: "haiku" });
    expect(resolveShippedDefaultProfileKey("conversationTitle", config)).toBe(
      "haiku",
    );
    expect(resolveShippedDefaultProfileKey("compactionAgent", config)).toBe(
      "opus",
    );
  });

  test("the schema rejects a helper that names a missing profile", () => {
    const parsed = LLMSchema.safeParse({
      profiles: PROFILES,
      smartHelperProfile: "nope",
    });
    expect(parsed.success).toBe(false);
  });
});

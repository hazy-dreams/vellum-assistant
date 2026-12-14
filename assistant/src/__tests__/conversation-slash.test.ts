import { beforeEach, describe, expect, test } from "bun:test";

import { getConfig } from "../config/loader.js";
import { setConfig } from "./helpers/set-config.js";

// ─── Fixture config ─────────────────────────────────────────────────────────

let mockLlm: Record<string, unknown> = {};

const { resolveSlash } = await import("../daemon/conversation-slash.js");

/**
 * Install the current fixture `llm` config for real. A schema-valid baseline
 * is seeded first so the loader caches a config object; `llm` is then
 * overwritten on that live cached object so fixtures reach the resolver
 * exactly as authored.
 */
function applyConfig(): void {
  setConfig("llm", { profiles: {} });
  const config = getConfig() as { llm: unknown };
  config.llm = mockLlm;
}

beforeEach(() => {
  mockLlm = { profiles: {} };
  applyConfig();
});

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("/model switch", () => {
  test("rejects a managed backup profile as a direct selection", async () => {
    const result = await resolveSlash("/model balanced-backup");
    expect(result.kind).toBe("unknown");
    expect((result as { message: string }).message).toContain(
      "Profile `balanced-backup` not found",
    );
  });

  test("rejects an unknown profile with the available set", async () => {
    const result = await resolveSlash("/model nope");
    expect(result.kind).toBe("unknown");
    const message = (result as { message: string }).message;
    expect(message).toContain("`nope` not found");
  });

  test("validates against the same set under a BYO default provider", async () => {
    mockLlm = {
      profiles: {},
      defaultProvider: { provider: "anthropic" },
    };
    applyConfig();

    const result = await resolveSlash("/model nope");
    expect((result as { message: string }).message).toContain(
      "`nope` not found",
    );
  });
});

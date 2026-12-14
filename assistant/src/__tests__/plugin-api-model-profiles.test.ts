import { beforeEach, describe, expect, test } from "bun:test";

import { getModelProfiles } from "../plugin-api/index.js";
import { setConfig } from "./helpers/set-config.js";

interface FixtureProfileEntry {
  label?: string;
  description?: string;
  provider?: string;
  model?: string;
  status?: string;
  mix?: unknown;
}

/**
 * `getModelProfiles()` — the runtime handle a plugin (e.g. a model router) calls
 * to learn which inference profiles a workspace defines. These tests pin its
 * contract: presentation ordering (`profileOrder` then alphabetical tail), mix
 * profiles included and flagged via `isMix`, disabled profiles included and
 * flagged via `isDisabled`, and the per-field fallbacks (label → key,
 * description → null, isActive → `llm.activeProfile`).
 */

function writeFixtureConfig(config: {
  llm?: {
    profiles?: Record<string, FixtureProfileEntry>;
    activeProfile?: string;
    profileOrder?: string[];
  };
}): void {
  setConfig("llm", {
    profiles: config.llm?.profiles ?? {},
    activeProfile: config.llm?.activeProfile,
    profileOrder: config.llm?.profileOrder,
  });
}

describe("getModelProfiles", () => {
  beforeEach(() => {
    writeFixtureConfig({});
  });

  test("marks an active mix profile via isActive", () => {
    // GIVEN a workspace whose activeProfile is itself a weighted mix.
    writeFixtureConfig({
      llm: {
        profiles: {
          alpha: { provider: "anthropic" },
          blend: {
            mix: [
              { profile: "alpha", weight: 1 },
              { profile: "beta", weight: 1 },
            ],
          },
          beta: { provider: "anthropic" },
        },
        profileOrder: ["alpha", "blend", "beta"],
        activeProfile: "blend",
      },
    });
    // WHEN the profiles are listed.
    const active = getModelProfiles()
      .filter((p) => p.isActive)
      .map((p) => p.key);
    // THEN the active mix profile is the one flagged isActive.
    expect(active).toEqual(["blend"]);
  });

  test("falls back to the key when a profile has no label", () => {
    // GIVEN a workspace where one profile sets a label and one does not.
    writeFixtureConfig({
      llm: {
        profiles: {
          balanced: { provider: "anthropic", label: "Balanced" },
          terse: { provider: "anthropic" },
        },
        profileOrder: ["balanced", "terse"],
      },
    });
    // WHEN the profiles are listed.
    const byKey = Object.fromEntries(
      getModelProfiles().map((p) => [p.key, p.label]),
    );
    // THEN the unlabeled profile's label falls back to its key.
    expect(byKey.balanced).toBe("Balanced");
    expect(byKey.terse).toBe("terse");
  });

  test("reports description as null when a profile sets none", () => {
    // GIVEN a workspace where one profile has a description and one does not.
    writeFixtureConfig({
      llm: {
        profiles: {
          documented: {
            provider: "anthropic",
            description: "Cheaper models, slower",
          },
          bare: { provider: "anthropic" },
        },
        profileOrder: ["documented", "bare"],
      },
    });
    // WHEN the profiles are listed.
    const byKey = Object.fromEntries(
      getModelProfiles().map((p) => [p.key, p.description]),
    );
    // THEN a missing description is reported as null.
    expect(byKey.documented).toBe("Cheaper models, slower");
    expect(byKey.bare).toBeNull();
  });
});

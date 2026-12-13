import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { AssistantConfigSchema } from "../config/schema.js";
import { convertPinnedSubscriptionProfilesToChatgptMigration as migration } from "../workspace/migrations/162-convert-pinned-subscription-profiles-to-chatgpt.js";
import { WORKSPACE_MIGRATIONS } from "../workspace/migrations/registry.js";
import { assertNotLiveDb } from "./assert-not-live-db.js";

let workspaceDir: string;

function writeConfig(data: Record<string, unknown>): void {
  writeFileSync(
    join(workspaceDir, "config.json"),
    JSON.stringify(data, null, 2) + "\n",
  );
}

function readConfigText(): string {
  return readFileSync(join(workspaceDir, "config.json"), "utf-8");
}

function readProfiles(): Record<string, Record<string, unknown>> {
  return JSON.parse(readConfigText()).llm.profiles;
}

beforeEach(() => {
  workspaceDir = join(
    tmpdir(),
    `vellum-migration-162-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  mkdirSync(workspaceDir, { recursive: true });
});

afterEach(() => {
  if (existsSync(workspaceDir)) {
    assertNotLiveDb(workspaceDir);
    rmSync(workspaceDir, { recursive: true, force: true });
  }
});

describe("162-convert-pinned-subscription-profiles-to-chatgpt migration", () => {
  test("is registered under its id", () => {
    expect(WORKSPACE_MIGRATIONS.map((m) => m.id)).toContain(
      "162-convert-pinned-subscription-profiles-to-chatgpt",
    );
  });

  test("converts pinned subscription profiles and keeps their tuning", () => {
    writeConfig({
      llm: {
        profiles: {
          writer: {
            provider: "openai",
            provider_connection: "chatgpt-subscription",
            model: "gpt-9.1-example",
            effort: "high",
            contextWindow: { maxInputTokens: 272000 },
            allowUnlisted: true,
            label: "Writer",
          },
        },
      },
    });

    migration.run(workspaceDir);

    expect(readProfiles().writer).toEqual({
      provider: "chatgpt",
      model: "gpt-9.1-example",
      effort: "high",
      contextWindow: { maxInputTokens: 272000 },
      allowUnlisted: true,
      label: "Writer",
    });
    expect(
      AssistantConfigSchema.safeParse(JSON.parse(readConfigText())).success,
    ).toBe(true);
  });

  test("leaves other providers, connections and encoded models alone", () => {
    const profiles = {
      apiKey: {
        provider: "openai",
        provider_connection: "openai-work",
        model: "gpt-9.1-example",
      },
      unpinned: { provider: "openai", model: "gpt-9.1-example" },
      encoded: {
        provider: "openai",
        provider_connection: "chatgpt-subscription",
        model: "openai/gpt-9.1-example",
      },
      claude: { provider: "anthropic", model: "claude-example" },
    };
    writeConfig({
      llm: {
        profiles,
        defaultProvider: {
          provider: "openai",
          connectionName: "chatgpt-subscription",
        },
      },
    });
    const before = readConfigText();

    migration.run(workspaceDir);

    expect(readConfigText()).toBe(before);
  });

  test("is idempotent and tolerates missing or malformed config", () => {
    migration.run(workspaceDir);
    writeFileSync(join(workspaceDir, "config.json"), "{not json");
    migration.run(workspaceDir);
    expect(readConfigText()).toBe("{not json");

    writeConfig({
      llm: {
        profiles: {
          writer: {
            provider: "openai",
            provider_connection: "chatgpt-subscription",
            model: "gpt-9.1-example",
          },
        },
      },
    });
    migration.run(workspaceDir);
    const once = readConfigText();
    migration.run(workspaceDir);
    expect(readConfigText()).toBe(once);
  });
});

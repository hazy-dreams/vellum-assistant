import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { LLMSchema } from "../config/schemas/llm.js";
import { retireDefaultProfilesMigration as migration } from "../workspace/migrations/163-retire-default-profiles.js";
import { WORKSPACE_MIGRATIONS } from "../workspace/migrations/registry.js";
import { assertNotLiveDb } from "./assert-not-live-db.js";

let workspaceDir: string;

function writeConfig(data: Record<string, unknown>): void {
  writeFileSync(
    join(workspaceDir, "config.json"),
    JSON.stringify(data, null, 2) + "\n",
  );
}

function readLlm(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(workspaceDir, "config.json"), "utf-8"))
    .llm;
}

function dbPath(): string {
  return join(workspaceDir, "data", "db", "assistant.db");
}

function createPinDb(pins: Array<[string, string | null]>): void {
  mkdirSync(join(workspaceDir, "data", "db"), { recursive: true });
  assertNotLiveDb(dbPath());
  const db = new Database(dbPath());
  db.exec(
    "CREATE TABLE conversations (id TEXT PRIMARY KEY, inference_profile TEXT)",
  );
  db.exec("CREATE TABLE cron_jobs (id TEXT PRIMARY KEY)");
  for (const [id, pin] of pins) {
    db.query("INSERT INTO conversations VALUES (?, ?)").run(id, pin);
  }
  db.close();
}

function readPins(): Record<string, string | null> {
  const db = new Database(dbPath(), { readonly: true });
  const rows = db
    .query("SELECT id, inference_profile AS pin FROM conversations")
    .all() as Array<{ id: string; pin: string | null }>;
  db.close();
  return Object.fromEntries(rows.map((row) => [row.id, row.pin]));
}

beforeEach(() => {
  workspaceDir = join(
    tmpdir(),
    `vellum-migration-163-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  mkdirSync(workspaceDir, { recursive: true });
});

afterEach(() => {
  if (existsSync(workspaceDir)) {
    assertNotLiveDb(workspaceDir);
    rmSync(workspaceDir, { recursive: true, force: true });
  }
});

describe("163-retire-default-profiles migration", () => {
  test("is registered under its id", () => {
    expect(WORKSPACE_MIGRATIONS.map((m) => m.id)).toContain(
      "163-retire-default-profiles",
    );
  });

  test("turns referenced defaults into user profiles and drops the rest", async () => {
    writeConfig({
      llm: {
        defaultProvider: {
          provider: "openai",
          connectionName: "chatgpt-subscription",
        },
        activeProfile: "mine",
        callSites: {
          conversationTitle: { profile: "cost-optimized" },
          memoryRetrieval: { profile: "balanced-backup" },
        },
        profiles: {
          mine: {
            source: "user",
            provider: "anthropic",
            model: "claude-sonnet-4-6",
            fallbackProfile: "balanced-backup",
          },
          "cost-optimized": { source: "managed", label: "Cheap" },
          balanced: { source: "managed" },
          "jev-managed": { source: "managed" },
        },
        profileOrder: [
          "balanced",
          "quality-optimized",
          "cost-optimized",
          "balanced-backup",
          "jev-managed",
          "mine",
        ],
      },
    });

    await migration.run(workspaceDir);
    const llm = readLlm();
    const profiles = llm.profiles as Record<string, Record<string, unknown>>;

    expect(Object.keys(profiles).sort()).toEqual(["cost-optimized", "mine"]);
    expect(profiles["cost-optimized"]).toMatchObject({
      source: "user",
      provider: "chatgpt",
      label: "Cheap",
    });
    expect(profiles["cost-optimized"].provider_connection).toBeUndefined();
    expect(profiles.mine.fallbackProfile).toBeUndefined();
    expect(llm.profileOrder).toEqual(["cost-optimized", "mine"]);
    const callSites = llm.callSites as Record<string, Record<string, unknown>>;
    expect(callSites.conversationTitle.profile).toBe("cost-optimized");
    expect(callSites.memoryRetrieval.profile).toBeUndefined();
    expect(LLMSchema.safeParse(llm).success).toBe(true);
  });

  test("carries a stub's topP override onto the converted profile", async () => {
    writeConfig({
      llm: {
        defaultProvider: { provider: "anthropic" },
        activeProfile: "balanced",
        profiles: { balanced: { source: "managed", topP: 0.5 } },
      },
    });
    await migration.run(workspaceDir);
    const profiles = readLlm().profiles as Record<
      string,
      Record<string, unknown>
    >;
    expect(profiles.balanced).toMatchObject({ source: "user", topP: 0.5 });
  });

  test("a preset named in a saved workflow script survives", async () => {
    mkdirSync(join(workspaceDir, "workflows", "digest"), { recursive: true });
    writeFileSync(
      join(workspaceDir, "workflows", "digest", "workflow.ts"),
      'await leaf("summarize", { profile: "cost-optimized" });\n',
    );
    writeConfig({
      llm: {
        defaultProvider: { provider: "anthropic" },
        profiles: {
          "cost-optimized": { source: "managed" },
          balanced: { source: "managed" },
        },
      },
    });
    await migration.run(workspaceDir);
    const profiles = readLlm().profiles as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(profiles)).toEqual(["cost-optimized"]);
    expect(profiles["cost-optimized"]).toMatchObject({
      source: "user",
      provider: "anthropic",
    });
  });

  test("keeps a user-owned profile that shadows a reserved name", async () => {
    writeConfig({
      llm: {
        defaultProvider: { provider: "anthropic" },
        profiles: {
          balanced: {
            source: "user",
            provider: "anthropic",
            model: "claude-opus-4-8",
          },
        },
      },
    });
    await migration.run(workspaceDir);
    const profiles = readLlm().profiles as Record<
      string,
      Record<string, unknown>
    >;
    expect(profiles.balanced.model).toBe("claude-opus-4-8");
  });

  test("a database pin keeps its preset alive as a user profile", async () => {
    createPinDb([["c1", "quality-optimized"]]);
    writeConfig({
      llm: {
        defaultProvider: { provider: "claude-agent-sdk" },
        profiles: { "quality-optimized": { source: "managed" } },
      },
    });
    await migration.run(workspaceDir);
    const profiles = readLlm().profiles as Record<
      string,
      Record<string, unknown>
    >;
    expect(profiles["quality-optimized"]).toMatchObject({
      source: "user",
      provider: "claude-agent-sdk",
      model: "opus",
    });
    expect(readPins()).toEqual({ c1: "quality-optimized" });
  });

  test("clears database pins to presets it cannot convert", async () => {
    createPinDb([
      ["c1", "balanced"],
      ["c2", "mine"],
      ["c3", null],
    ]);
    writeConfig({
      llm: {
        activeProfile: "balanced",
        profiles: {
          mine: { source: "user", provider: "anthropic", model: "x" },
        },
      },
    });
    await migration.run(workspaceDir);
    expect(readPins()).toEqual({ c1: null, c2: "mine", c3: null });
    expect(readLlm().activeProfile).toBeUndefined();
  });

  test("drops a mix left with fewer than two arms", async () => {
    writeConfig({
      llm: {
        profiles: {
          a: { source: "user", provider: "anthropic", model: "x" },
          blend: {
            source: "user",
            mix: [
              { profile: "a", weight: 1 },
              { profile: "os-beta", weight: 1 },
            ],
          },
        },
        activeProfile: "blend",
      },
    });
    await migration.run(workspaceDir);
    const llm = readLlm();
    expect(Object.keys(llm.profiles as object)).toEqual(["a"]);
    expect(llm.activeProfile).toBeUndefined();
  });

  test("is idempotent and tolerates missing or broken config", async () => {
    await migration.run(workspaceDir);
    writeFileSync(join(workspaceDir, "config.json"), "{not json");
    await migration.run(workspaceDir);
    writeConfig({ llm: { profiles: { balanced: { source: "managed" } } } });
    await migration.run(workspaceDir);
    const once = readFileSync(join(workspaceDir, "config.json"), "utf-8");
    await migration.run(workspaceDir);
    expect(readFileSync(join(workspaceDir, "config.json"), "utf-8")).toBe(once);
  });
});

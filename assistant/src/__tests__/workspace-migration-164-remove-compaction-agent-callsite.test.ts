import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { removeCompactionAgentCallsiteMigration } from "../workspace/migrations/164-remove-compaction-agent-callsite.js";

let workspaceDir: string;

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "vellum-migration-164-"));
});

afterEach(() => {
  rmSync(workspaceDir, { recursive: true, force: true });
});

function migrate(config: string): string {
  const path = join(workspaceDir, "config.json");
  writeFileSync(path, config);
  removeCompactionAgentCallsiteMigration.run(workspaceDir);
  return readFileSync(path, "utf-8");
}

describe("164-remove-compaction-agent-callsite migration", () => {
  test("removes only the compactionAgent entry", () => {
    const migrated = migrate(
      JSON.stringify({
        llm: {
          activeProfile: "main",
          callSites: {
            compactionAgent: { profile: "main" },
            subagentSpawn: { profile: "helper" },
          },
        },
        other: true,
      }),
    );
    expect(JSON.parse(migrated)).toEqual({
      llm: {
        activeProfile: "main",
        callSites: { subagentSpawn: { profile: "helper" } },
      },
      other: true,
    });
    expect(migrate(migrated)).toBe(migrated);
  });

  test("removes callSites when nothing else was set", () => {
    const migrated = migrate(
      JSON.stringify({
        llm: { callSites: { compactionAgent: { profile: "main" } } },
      }),
    );
    expect(JSON.parse(migrated)).toEqual({ llm: {} });
  });

  test.each([
    '{"llm":{"callSites":{"subagentSpawn":{"profile":"helper"}}}}',
    '{"llm":{"callSites":[]}}',
    '{"llm":null}',
    "[]",
    "{not json",
  ])("leaves %s alone", (config) => {
    expect(migrate(config)).toBe(config);
  });

  test("does nothing without a config file", () => {
    expect(() =>
      removeCompactionAgentCallsiteMigration.run(workspaceDir),
    ).not.toThrow();
  });
});

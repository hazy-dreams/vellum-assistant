/**
 * Service modes come from the schema defaults, both in the config.json written
 * on first launch and in memory when the file has no `services` key.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";

// ---------------------------------------------------------------------------
// Mocks — declared before imports that depend on platform/logger
// ---------------------------------------------------------------------------

const WORKSPACE_DIR = process.env.VELLUM_WORKSPACE_DIR!;
const CONFIG_PATH = join(WORKSPACE_DIR, "config.json");

afterAll(() => {
  mock.restore();
});

import { invalidateConfigCache, loadConfig } from "../config/loader.js";
import { setStorePathForTesting } from "./encrypted-store-test-helpers.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function ensureTestDir(): void {
  const dirs = [
    WORKSPACE_DIR,
    join(WORKSPACE_DIR, "data"),
    join(WORKSPACE_DIR, "data", "memory"),
    join(WORKSPACE_DIR, "data", "memory", "knowledge"),
    join(WORKSPACE_DIR, "data", "logs"),
  ];
  for (const dir of dirs) {
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
  }
}

function resetWorkspace(): void {
  if (existsSync(WORKSPACE_DIR)) {
    for (const name of readdirSync(WORKSPACE_DIR)) {
      rmSync(join(WORKSPACE_DIR, name), { recursive: true, force: true });
    }
  }
  ensureTestDir();
}

function readConfig(): Record<string, unknown> {
  return JSON.parse(readFileSync(CONFIG_PATH, "utf-8"));
}

const SCHEMA_MANAGED_DEFAULT_SERVICES = [
  "google-oauth",
  "notion-oauth",
] as const;

// web-search and image-generation are absent: they carry no mode at all.
const SCHEMA_YOUR_OWN_DEFAULT_SERVICES = [
  "outlook-oauth",
  "linear-oauth",
  "github-oauth",
] as const;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("service mode defaults", () => {
  beforeEach(() => {
    resetWorkspace();
    setStorePathForTesting(join(WORKSPACE_DIR, "keys.enc"));
    invalidateConfigCache();
  });

  afterEach(() => {
    setStorePathForTesting(null);
    invalidateConfigCache();
  });

  test("no config file: the written service modes follow schema defaults (your-own except google/notion-oauth which are managed)", () => {
    loadConfig();

    expect(existsSync(CONFIG_PATH)).toBe(true);
    const written = readConfig() as { services?: Record<string, unknown> };
    expect(written.services).toBeDefined();
    const services = written.services!;
    for (const svc of SCHEMA_YOUR_OWN_DEFAULT_SERVICES) {
      expect((services[svc] as { mode?: string })?.mode).toBe("your-own");
    }
    for (const svc of SCHEMA_MANAGED_DEFAULT_SERVICES) {
      expect((services[svc] as { mode?: string })?.mode).toBe("managed");
    }
  });

  test("config file without a services key: the in-memory modes follow schema defaults (your-own except google/notion-oauth which are managed)", () => {
    writeFileSync(
      CONFIG_PATH,
      JSON.stringify(
        {
          llm: {
            profiles: {
              balanced: { provider: "anthropic", model: "claude-sonnet-4.5" },
            },
            activeProfile: "balanced",
          },
        },
        null,
        2,
      ) + "\n",
    );

    const config = loadConfig();

    for (const svc of SCHEMA_YOUR_OWN_DEFAULT_SERVICES) {
      expect(
        (config.services as unknown as Record<string, { mode: string }>)[svc]!
          .mode,
      ).toBe("your-own");
    }
    for (const svc of SCHEMA_MANAGED_DEFAULT_SERVICES) {
      expect(
        (config.services as unknown as Record<string, { mode: string }>)[svc]!
          .mode,
      ).toBe("managed");
    }
  });
});

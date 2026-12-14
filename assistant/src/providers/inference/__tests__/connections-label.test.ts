import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { drizzle } from "drizzle-orm/bun-sqlite";

import { migrateCreateProviderConnections } from "../../../persistence/migrations/243-provider-connections.js";
import { migrateProviderConnectionStatusLabel } from "../../../persistence/migrations/244-provider-connection-status-label.js";
import { migrateProviderConnectionBaseUrlAndModels } from "../../../persistence/migrations/250-provider-connection-base-url-and-models.js";
import { migrateDropProviderConnectionStatus } from "../../../persistence/migrations/265-drop-provider-connection-status.js";
import * as schema from "../../../persistence/schema/index.js";
import {
  createConnection,
  getConnection,
  updateConnection,
} from "../connections.js";

function createTestDb() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA journal_mode=WAL");
  return drizzle(sqlite, { schema });
}

function bootDb() {
  const db = createTestDb();
  migrateCreateProviderConnections(db);
  // 244 adds status + label columns. 265 drops status. This mirrors the
  // production migration sequence so the Drizzle schema (which no longer
  // declares status) stays consistent with the DB shape.
  migrateProviderConnectionStatusLabel(db);
  migrateDropProviderConnectionStatus(db);
  migrateProviderConnectionBaseUrlAndModels(db);
  return db;
}

describe("connection CRUD label defaults", () => {
  test("new connection without label gets label=null", () => {
    const db = bootDb();
    const result = createConnection(db, {
      name: "my-conn",
      provider: "anthropic",
      auth: { type: "none" },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.connection.label).toBeNull();
    }
  });

  test("createConnection passes explicit label", () => {
    const db = bootDb();
    const result = createConnection(db, {
      name: "labeled-conn",
      provider: "openai",
      auth: { type: "none" },
      label: "My OpenAI",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.connection.label).toBe("My OpenAI");
    }
  });

  test("getConnection returns label from DB", () => {
    const db = bootDb();
    createConnection(db, {
      name: "get-me",
      provider: "gemini",
      auth: { type: "none" },
      label: "Gemini Pro",
    });

    const conn = getConnection(db, "get-me");
    expect(conn).not.toBeNull();
    expect(conn!.label).toBe("Gemini Pro");
  });

  test("updateConnection clears label when set to null", () => {
    const db = bootDb();
    createConnection(db, {
      name: "clear-label",
      provider: "openai",
      auth: { type: "none" },
      label: "Old Label",
    });

    const result = updateConnection(db, "clear-label", {
      auth: { type: "none" },
      label: null,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.connection.label).toBeNull();
    }
  });
});

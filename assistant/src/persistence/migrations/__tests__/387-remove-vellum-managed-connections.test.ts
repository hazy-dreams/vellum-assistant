import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { drizzle } from "drizzle-orm/bun-sqlite";

import * as schema from "../../schema.js";
import { migrateRemoveVellumManagedConnections } from "../387-remove-vellum-managed-connections.js";

function createTestDb() {
  const sqlite = new Database(":memory:");
  sqlite.exec(/*sql*/ `
    CREATE TABLE provider_connections (
      name        TEXT PRIMARY KEY,
      provider    TEXT NOT NULL,
      auth        TEXT NOT NULL,
      label       TEXT,
      base_url    TEXT,
      models      TEXT,
      created_at  INTEGER NOT NULL,
      updated_at  INTEGER NOT NULL
    );
  `);
  return { sqlite, db: drizzle(sqlite, { schema }) };
}

function insertRow(
  sqlite: Database,
  name: string,
  provider: string,
  auth: string,
): void {
  sqlite
    .query(
      /*sql*/ `INSERT INTO provider_connections (name, provider, auth, created_at, updated_at)
       VALUES (?, ?, ?, 1, 1)`,
    )
    .run(name, provider, auth);
}

function names(sqlite: Database): string[] {
  return (
    sqlite
      .query(`SELECT name FROM provider_connections ORDER BY name`)
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}

describe("migration 387: remove Vellum-managed connections", () => {
  test("deletes vellum-provider and platform-auth rows, keeps the rest", () => {
    const { sqlite, db } = createTestDb();
    insertRow(sqlite, "vellum", "vellum", '{"type":"platform"}');
    insertRow(sqlite, "stray", "anthropic", '{"type":"platform"}');
    insertRow(sqlite, "odd-vellum", "vellum", '{"type":"none"}');
    insertRow(
      sqlite,
      "anthropic-personal",
      "anthropic",
      '{"type":"api_key","credential":"credential/anthropic/api_key"}',
    );
    insertRow(sqlite, "ollama-personal", "ollama", '{"type":"none"}');
    insertRow(sqlite, "broken", "openai", "not json");

    migrateRemoveVellumManagedConnections(db);

    expect(names(sqlite)).toEqual([
      "anthropic-personal",
      "broken",
      "ollama-personal",
    ]);
  });

  test("is idempotent", () => {
    const { sqlite, db } = createTestDb();
    insertRow(sqlite, "vellum", "vellum", '{"type":"platform"}');
    migrateRemoveVellumManagedConnections(db);
    migrateRemoveVellumManagedConnections(db);
    expect(names(sqlite)).toEqual([]);
  });

  test("no-ops when the table does not exist", () => {
    const sqlite = new Database(":memory:");
    const db = drizzle(sqlite, { schema });
    expect(() => migrateRemoveVellumManagedConnections(db)).not.toThrow();
  });
});

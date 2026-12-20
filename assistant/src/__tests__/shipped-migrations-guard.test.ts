import { describe, expect, test } from "bun:test";

import { migrationSteps } from "../persistence/steps.js";
import { WORKSPACE_MIGRATIONS } from "../workspace/migrations/registry.js";
import shipped from "./fixtures/shipped-migrations.json" with { type: "json" };

/**
 * Shipped migrations are never deleted, renamed or reordered, because installs
 * record them by name. Append the name of a new migration to
 * `fixtures/shipped-migrations.json`; never edit an existing line.
 */

const MESSAGE =
  "Append new migrations to fixtures/shipped-migrations.json. Never change an existing entry.";

describe("shipped migrations guard", () => {
  test("database migrations only grow at the end", () => {
    const names = migrationSteps.map((step) =>
      typeof step === "function" ? step.name : step.run.name,
    );
    expect(names, MESSAGE).toEqual(shipped.database);
  });

  test("workspace migrations only grow at the end", () => {
    const ids = WORKSPACE_MIGRATIONS.map((migration) => migration.id);
    expect(ids, MESSAGE).toEqual(shipped.workspace);
  });
});

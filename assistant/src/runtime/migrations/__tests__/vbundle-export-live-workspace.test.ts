/**
 * The export runs against a workspace the assistant is still using. Files may
 * vanish or be rewritten at any moment, and the bundle must stay importable.
 */

import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

// The config is sanitized after the workspace is listed and before any listed
// file is read, which makes it the point to change the workspace from.
let onWorkspaceListed = (): void => {};
const realSanitize = await import("../../../config/sanitize-for-transfer.js");
const { sanitizeConfigForTransfer } = realSanitize;
mock.module("../../../config/sanitize-for-transfer.js", () => ({
  ...realSanitize,
  sanitizeConfigForTransfer: (json: string) => {
    onWorkspaceListed();
    return sanitizeConfigForTransfer(json);
  },
}));

const { streamExportVBundle } = await import("../vbundle-builder.js");
const { validateVBundle } = await import("../vbundle-validator.js");
const { defaultV1Options } = await import("./v1-test-helpers.js");

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vbundle-live-"));
  mkdirSync(join(dir, "data", "db"), { recursive: true });
  writeFileSync(join(dir, "data", "db", "assistant.db"), "db");
  writeFileSync(join(dir, "config.json"), "{}");
});

afterEach(() => {
  onWorkspaceListed = () => {};
  rmSync(dir, { recursive: true, force: true });
});

async function exportAndValidate(): Promise<{
  paths: string[];
  errors: unknown[];
}> {
  const result = await streamExportVBundle({
    workspaceDir: dir,
    ...defaultV1Options(),
  });
  try {
    const { errors } = validateVBundle(
      new Uint8Array(readFileSync(result.tempPath)),
    );
    return { paths: result.manifest.contents.map((f) => f.path), errors };
  } finally {
    await result.cleanup();
  }
}

describe("streamExportVBundle on a workspace in use", () => {
  test("leaves out a file deleted after the workspace was listed", async () => {
    writeFileSync(join(dir, "kept.txt"), "kept");
    writeFileSync(join(dir, "pruned.txt"), "pruned");
    onWorkspaceListed = () => unlinkSync(join(dir, "pruned.txt"));

    const { paths, errors } = await exportAndValidate();

    expect(errors).toEqual([]);
    expect(paths).toContain("workspace/kept.txt");
    expect(paths).not.toContain("workspace/pruned.txt");
  });

  test("stays valid while files are rewritten, resized and deleted", async () => {
    const filler = "x".repeat(256 * 1024);
    for (let i = 0; i < 80; i++) {
      writeFileSync(join(dir, `filler-${i}.txt`), filler);
      writeFileSync(join(dir, `live-${i}.txt`), filler);
    }
    let round = 0;
    const churn = setInterval(() => {
      round++;
      for (let i = 0; i < 80; i++) {
        const path = join(dir, `live-${i}.txt`);
        if ((i + round) % 5 === 0) {
          rmSync(path, { force: true });
        } else {
          writeFileSync(path, String(round % 10).repeat(1000 * (i + round)));
        }
      }
    }, 10);

    try {
      const { paths, errors } = await exportAndValidate();
      expect(round).toBeGreaterThan(1);
      expect(errors).toEqual([]);
      expect(paths).toContain("workspace/filler-79.txt");
    } finally {
      clearInterval(churn);
    }
  });

  test("archives the database snapshots and removes its working files", async () => {
    const dbPath = join(dir, "data", "db", "assistant.db");
    let workDir = "";
    const result = await streamExportVBundle({
      workspaceDir: dir,
      ...defaultV1Options(),
      snapshotDatabases: async (target) => {
        workDir = target;
        const copy = join(target, "assistant.db");
        writeFileSync(copy, "consistent snapshot");
        return new Map([[dbPath, copy]]);
      },
    });
    try {
      const entry = result.manifest.contents.find(
        (f) => f.path === "workspace/data/db/assistant.db",
      );
      expect(entry?.size_bytes).toBe("consistent snapshot".length);
      expect(() => readdirSync(workDir)).toThrow("ENOENT");
    } finally {
      await result.cleanup();
    }
  });
});

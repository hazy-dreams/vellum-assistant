/**
 * Tests for restoreFromSnapshot and verifySnapshot. Restores run for real
 * against a workspace under the temp dir.
 */

import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { defaultV1Options } from "../../runtime/migrations/__tests__/v1-test-helpers.js";
import { buildVBundle } from "../../runtime/migrations/vbundle-builder.js";
import { DefaultPathResolver } from "../../runtime/migrations/vbundle-import-analyzer.js";
import type { ManifestType } from "../../runtime/migrations/vbundle-validator.js";
import { restoreFromSnapshot, verifySnapshot } from "../restore.js";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

let TEST_DIR: string;

beforeEach(() => {
  TEST_DIR = join(
    tmpdir(),
    `vellum-restore-test-${randomBytes(6).toString("hex")}`,
  );
  mkdirSync(TEST_DIR, { recursive: true });
});

afterEach(() => {
  try {
    rmSync(TEST_DIR, { recursive: true, force: true });
  } catch {
    // best-effort
  }
});

/** A live workspace holding one note the backups below don't have. */
function makeWorkspace(): {
  workspaceDir: string;
  pathResolver: DefaultPathResolver;
} {
  const workspaceDir = join(TEST_DIR, "workspace");
  mkdirSync(workspaceDir, { recursive: true });
  writeFileSync(join(workspaceDir, "live.txt"), "live");
  return {
    workspaceDir,
    pathResolver: new DefaultPathResolver(
      workspaceDir,
      join(workspaceDir, "hooks"),
    ),
  };
}

/**
 * Build a tiny in-memory plaintext .vbundle and write it to a path. Returns
 * the file path along with the manifest the builder embedded so tests can
 * compare against it.
 */
function writeTinyPlaintextBundle(fileName: string): {
  path: string;
  manifest: ManifestType;
} {
  const { archive, manifest } = buildVBundle({
    files: [
      { path: "data/db/assistant.db", data: new Uint8Array() },
      {
        path: "workspace/notes/hello.txt",
        data: new TextEncoder().encode("hello world"),
      },
      {
        path: "workspace/notes/about.txt",
        data: new TextEncoder().encode("a tiny bundle for tests"),
      },
    ],
    ...defaultV1Options(),
  });

  const path = join(TEST_DIR, fileName);
  writeFileSync(path, archive);
  return { path, manifest };
}

describe("verifySnapshot", () => {
  test("plaintext: returns valid:true and the manifest for a well-formed bundle", async () => {
    const { path, manifest } = writeTinyPlaintextBundle("plain.vbundle");

    const result = await verifySnapshot(path);

    expect(result.valid).toBe(true);
    expect(result.manifest).toBeDefined();
    expect(result.error).toBeUndefined();
    expect(result.manifest?.checksum).toBe(manifest.checksum);
    // 3 = synthetic data/db/assistant.db + workspace/notes/hello.txt + workspace/notes/about.txt
    expect(result.manifest?.contents.length).toBe(3);
  });

  test("encrypted path is rejected with a gateway redirect error", async () => {
    // Write a dummy file with .vbundle.enc extension — the content doesn't
    // matter because the rejection is based purely on file extension.
    const encPath = join(TEST_DIR, "plain.vbundle.enc");
    writeFileSync(encPath, "dummy encrypted content");

    const result = await verifySnapshot(encPath);
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/gateway/i);
  });

  test("corrupt manifest: returns valid:false with the validation error", async () => {
    // Build a valid bundle, then tamper bytes in the middle
    const { archive } = buildVBundle({
      files: [
        { path: "data/db/assistant.db", data: new Uint8Array() },
        {
          path: "workspace/notes/hello.txt",
          data: new TextEncoder().encode("hello"),
        },
      ],
      ...defaultV1Options(),
    });

    const tampered = Buffer.from(archive);
    const tamperOffset = Math.floor(tampered.length / 2);
    tampered[tamperOffset] = tampered[tamperOffset] ^ 0xff;
    tampered[tamperOffset + 1] = tampered[tamperOffset + 1] ^ 0xff;

    const path = join(TEST_DIR, "corrupt.vbundle");
    writeFileSync(path, tampered);

    const result = await verifySnapshot(path);

    expect(result.valid).toBe(false);
    expect(result.error).toBeDefined();
    expect(result.manifest).toBeUndefined();
  });
});

describe("restoreFromSnapshot", () => {
  test("replaces the workspace with the snapshot and keeps the snapshot", async () => {
    const { path, manifest } = writeTinyPlaintextBundle("plain.vbundle");
    const before = readFileSync(path);
    const workspace = makeWorkspace();

    const result = await restoreFromSnapshot(path, workspace);

    expect(result.manifest.checksum).toBe(manifest.checksum);
    expect(result.restoredFiles).toBe(3);
    expect(
      readFileSync(join(workspace.workspaceDir, "notes", "hello.txt"), "utf8"),
    ).toBe("hello world");
    expect(existsSync(join(workspace.workspaceDir, "live.txt"))).toBe(false);
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  test("encrypted path is rejected with a gateway redirect error", async () => {
    const encPath = join(TEST_DIR, "plain.vbundle.enc");
    writeFileSync(encPath, "dummy encrypted content");

    await expect(restoreFromSnapshot(encPath, makeWorkspace())).rejects.toThrow(
      /gateway/i,
    );
  });

  test("credentials in a bundle are not written to the workspace", async () => {
    const { archive } = buildVBundle({
      files: [
        { path: "data/db/assistant.db", data: new Uint8Array() },
        {
          path: "workspace/notes/hello.txt",
          data: new TextEncoder().encode("hello"),
        },
        {
          path: "credentials/openai_api_key",
          data: new TextEncoder().encode("sk-test-1234"),
        },
      ],
      ...defaultV1Options(),
    });
    const path = join(TEST_DIR, "with-creds.vbundle");
    writeFileSync(path, archive);
    const workspace = makeWorkspace();

    await restoreFromSnapshot(path, workspace);

    const names = readdirSync(workspace.workspaceDir, {
      recursive: true,
    }).map(String);
    expect(names.some((name) => name.includes("openai_api_key"))).toBe(false);
  });

  test("a file that is not a backup leaves the workspace alone", async () => {
    const path = join(TEST_DIR, "garbage.vbundle");
    writeFileSync(path, Buffer.from("not a real bundle"));
    const workspace = makeWorkspace();

    await expect(restoreFromSnapshot(path, workspace)).rejects.toThrow(
      /^Snapshot (failed validation|restore failed)/,
    );
    expect(readdirSync(workspace.workspaceDir)).toEqual(["live.txt"]);
  });

  test("a second restore is refused while one is running", async () => {
    const { path } = writeTinyPlaintextBundle("plain.vbundle");
    const workspace = makeWorkspace();

    const first = restoreFromSnapshot(path, workspace);
    await expect(restoreFromSnapshot(path, workspace)).rejects.toThrow(
      /still running/,
    );
    expect((await first).restoredFiles).toBe(3);

    expect((await restoreFromSnapshot(path, workspace)).restoredFiles).toBe(3);
  });

  test("a missing backup is reported, even after an interrupted import", async () => {
    const workspace = makeWorkspace();
    writeFileSync(join(workspace.workspaceDir, ".import-marker.json"), "{}");

    await expect(
      restoreFromSnapshot(join(TEST_DIR, "missing.vbundle"), workspace),
    ).rejects.toThrow(/ENOENT/);
    expect(existsSync(join(workspace.workspaceDir, "live.txt"))).toBe(true);
  });

  test("a backup from a newer version leaves the workspace alone", async () => {
    const incompatPath = join(TEST_DIR, "incompat.vbundle");
    const { archive } = buildVBundle({
      files: [
        { path: "data/db/assistant.db", data: new Uint8Array() },
        {
          path: "workspace/notes/hello.txt",
          data: new TextEncoder().encode("hello"),
        },
      ],
      ...defaultV1Options(),
      compatibility: {
        min_runtime_version: "99.0.0",
        max_runtime_version: null,
      },
    });
    writeFileSync(incompatPath, archive);
    const workspace = makeWorkspace();

    await expect(restoreFromSnapshot(incompatPath, workspace)).rejects.toThrow(
      /Snapshot restore failed.*99\.0\.0/,
    );
    expect(readdirSync(workspace.workspaceDir)).toEqual(["live.txt"]);
  });
});

describe("snapshot path detection", () => {
  test("plaintext path that doesn't exist surfaces an I/O error from verify", async () => {
    const path = join(TEST_DIR, "missing.vbundle");
    expect(existsSync(path)).toBe(false);

    const result = await verifySnapshot(path);

    expect(result.valid).toBe(false);
    expect(result.error).toBeDefined();
  });
});

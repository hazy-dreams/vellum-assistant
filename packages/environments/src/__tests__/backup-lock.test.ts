import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { deleteBackup, lockBackup, unlockBackup } from "../backup-lock.js";

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "backup-lock-"));
  file = join(dir, "one.vbundle");
  writeFileSync(file, "data");
});

afterEach(() => {
  if (existsSync(file)) {
    unlockBackup(file);
  }
  rmSync(dir, { recursive: true, force: true });
});

test("deleteBackup removes a backup whether or not it is locked", () => {
  lockBackup(file);
  deleteBackup(file);
  expect(existsSync(file)).toBe(false);
  expect(() => deleteBackup(file)).toThrow(/ENOENT/);
});

describe.if(process.platform === "darwin")("macOS lock", () => {
  test("blocks deleting, moving and overwriting, but not reading", () => {
    expect(lockBackup(file)).toBe(true);
    expect(() => unlinkSync(file)).toThrow(/EPERM/);
    expect(() => renameSync(file, join(dir, "two"))).toThrow(/EPERM/);
    expect(() => writeFileSync(file, "x")).toThrow(/EPERM/);
    expect(() => rmSync(dir, { recursive: true, force: true })).toThrow();
    expect(readFileSync(file, "utf8")).toBe("data");
  });

  test("a copy can be deleted once it is unlocked", () => {
    lockBackup(file);
    const copy = join(dir, "copy.vbundle");
    copyFileSync(file, copy);
    unlockBackup(copy);
    unlinkSync(copy);
    expect(existsSync(copy)).toBe(false);
  });
});

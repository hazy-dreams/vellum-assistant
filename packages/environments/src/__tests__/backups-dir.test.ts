import { describe, expect, test } from "bun:test";

import { parseCliBackupFilename } from "../backups-dir.js";

const STAMP = "2026-09-15T14-27-28-123Z";
const CREATED_AT = new Date("2026-09-15T14:27:28.123Z");

describe("parseCliBackupFilename", () => {
  test("reads the kind and time from the CLI's own filenames", () => {
    expect(
      parseCliBackupFilename("alpha", `alpha-pre-upgrade-${STAMP}.vbundle`),
    ).toEqual({ kind: "pre-upgrade", createdAt: CREATED_AT });
    expect(
      parseCliBackupFilename("alpha", `alpha-pre-teleport-${STAMP}.vbundle`),
    ).toEqual({ kind: "pre-teleport", createdAt: CREATED_AT });
    expect(parseCliBackupFilename("alpha", `alpha-${STAMP}.vbundle`)).toEqual({
      kind: "manual",
      createdAt: CREATED_AT,
    });
  });

  test("skips an assistant whose id extends this one, or the reverse", () => {
    for (const name of [
      `alpha-prod-${STAMP}.vbundle`,
      `alpha-prod-pre-upgrade-${STAMP}.vbundle`,
      `alpha-pre-teleport-prod-pre-teleport-${STAMP}.vbundle`,
    ]) {
      expect(parseCliBackupFilename("alpha", name)).toBeNull();
    }
    expect(
      parseCliBackupFilename("alpha-prod", `alpha-pre-upgrade-${STAMP}.vbundle`),
    ).toBeNull();
  });

  test("skips files the CLI did not name", () => {
    for (const name of [
      `alpha-before-trip-${STAMP}.vbundle`,
      `alpha-pre-upgrade-${STAMP}.vbundle.enc`,
      "alpha-pre-upgrade.vbundle",
      "alpha-2026-99-99T99-99-99-999Z.vbundle",
      "alpha",
    ]) {
      expect(parseCliBackupFilename("alpha", name)).toBeNull();
    }
  });
});

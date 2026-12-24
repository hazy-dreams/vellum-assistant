import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ConflictError, InternalError } from "./routes/errors.js";
import { beginSelfRestart } from "./self-restart.js";

let dir: string;

/** A stand-in for the CLI that runs `script` with Bun. */
function setCli(script: string, unsetEnv: string[] = []): void {
  process.env.VELLUM_SELF_RESTART = JSON.stringify({
    command: [process.execPath, "-e", script],
    unsetEnv,
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "self-restart-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  delete process.env.VELLUM_SELF_RESTART;
  delete process.env.SELF_RESTART_KEPT;
  delete process.env.SELF_RESTART_PRIVATE;
});

describe("beginSelfRestart", () => {
  test("runs the CLI without the variables only the assistant was given", async () => {
    const out = join(dir, "env.json");
    process.env.SELF_RESTART_KEPT = "kept";
    process.env.SELF_RESTART_PRIVATE = "private";
    setCli(
      `require("fs").writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.env))`,
      ["SELF_RESTART_PRIVATE"],
    );

    await beginSelfRestart();

    const env = JSON.parse(readFileSync(out, "utf-8"));
    expect(env.SELF_RESTART_KEPT).toBe("kept");
    expect(env.SELF_RESTART_PRIVATE).toBeUndefined();
    expect(process.env.SELF_RESTART_PRIVATE).toBe("private");
  });

  test("reports a restart the CLI could not begin", async () => {
    setCli("process.exit(1)");
    await expect(beginSelfRestart()).rejects.toBeInstanceOf(InternalError);
  });

  test("refuses when no CLI started this assistant", async () => {
    await expect(beginSelfRestart()).rejects.toBeInstanceOf(ConflictError);
  });
});

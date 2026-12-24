import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, test } from "bun:test";

import { buildShellInvocation } from "../../util/host-process.js";
import { getDbPath, getWorkspaceDir } from "../../util/platform.js";
import { guardShellInvocation } from "./shell-guard.js";

const dbDir = dirname(getDbPath());

beforeAll(() => {
  mkdirSync(dbDir, { recursive: true });
});

describe("guardShellInvocation", () => {
  test("wraps the command on macOS and names the real database folder", () => {
    const inner = buildShellInvocation("echo hi", "darwin");
    const { command, args } = guardShellInvocation(inner, "darwin");
    expect(command).toBe("/usr/bin/sandbox-exec");
    expect(args).toContain(`DB_DIR=${realpathSync(dbDir)}`);
    expect(args.slice(-4)).toEqual([inner.command, ...inner.args]);
  });

  test.each(["linux", "win32"] as const)(
    "changes nothing on %s",
    (platform) => {
      const inner = buildShellInvocation("echo hi", platform);
      expect(guardShellInvocation(inner, platform)).toEqual(inner);
    },
  );
});

describe.skipIf(process.platform !== "darwin")("on macOS", () => {
  const run = (script: string) => {
    const { command, args } = guardShellInvocation(
      buildShellInvocation(script),
    );
    return spawnSync(command, args, { encoding: "utf8" });
  };

  test("a command can stop what it started, and nothing else", async () => {
    const outside = spawn("sleep", ["30"]);
    try {
      expect(run(`kill -9 ${outside.pid}`).status).not.toBe(0);
      expect(outside.exitCode).toBeNull();
      expect(outside.signalCode).toBeNull();
    } finally {
      outside.kill("SIGKILL");
    }
    expect(run("sleep 30 & kill $!; wait $!").status).toBe(143);
  });

  test("a command can read the database folder but not change or move it", () => {
    const file = join(dbDir, "guard-test.db");
    writeFileSync(file, "kept");
    expect(run(`cat '${file}'`).stdout).toBe("kept");
    for (const attempt of [
      `echo gone > '${file}'`,
      `rm -f '${file}'`,
      `touch '${dbDir}/new'`,
      `mv '${dbDir}' '${dbDir}-moved'`,
      `mv '${dirname(dbDir)}' '${dirname(dbDir)}-moved'`,
      `mv '${getWorkspaceDir()}' '${getWorkspaceDir()}-moved'`,
    ]) {
      expect(run(attempt).status).not.toBe(0);
      expect(readFileSync(file, "utf8")).toBe("kept");
    }
    expect(existsSync(join(dbDir, "new"))).toBe(false);
  });

  test("a command can write elsewhere in the workspace", () => {
    const file = join(getWorkspaceDir(), "guard-test.txt");
    expect(run(`echo ok > '${file}'`).status).toBe(0);
    expect(readFileSync(file, "utf8")).toBe("ok\n");
  });

  test("a command can look up a process outside", () => {
    expect(run(`ps -p ${process.pid} -o pid=`).stdout.trim()).toBe(
      String(process.pid),
    );
  });

  test("the vellum CLI can tell it is inside", () => {
    expect(run("echo $VELLUM_SHELL_GUARD").stdout).toBe("1\n");
  });
});

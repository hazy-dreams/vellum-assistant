import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { getBackupsDir } from "@vellumai/environments/backups-dir";

import { getLocalBackupsDir } from "../../backup/paths.js";
import { buildShellInvocation } from "../../util/host-process.js";
import {
  getDbPath,
  getProtectedDir,
  getWorkspaceDir,
  vellumRoot,
} from "../../util/platform.js";
import { guardShellInvocation } from "./shell-guard.js";

const originalBackupDir = process.env.VELLUM_BACKUP_DIR;
const originalDataHome = process.env.XDG_DATA_HOME;

let readOnlyFolders: string[];

beforeAll(() => {
  process.env.VELLUM_BACKUP_DIR = join(vellumRoot(), "test-backups");
  process.env.XDG_DATA_HOME = join(vellumRoot(), "test-data-home");
  readOnlyFolders = [
    dirname(getDbPath()),
    join(getWorkspaceDir(), ".git"),
    getProtectedDir(),
    join(vellumRoot(), "runtime"),
    getLocalBackupsDir(),
    getBackupsDir(),
  ];
  for (const folder of readOnlyFolders) {
    mkdirSync(folder, { recursive: true });
  }
});

afterAll(() => {
  restoreEnv("VELLUM_BACKUP_DIR", originalBackupDir);
  restoreEnv("XDG_DATA_HOME", originalDataHome);
});

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

describe("guardShellInvocation", () => {
  test("wraps the command on macOS and names each folder's real path", () => {
    const inner = buildShellInvocation("echo hi", "darwin");
    const { command, args } = guardShellInvocation(inner, "darwin");
    expect(command).toBe("/usr/bin/sandbox-exec");
    expect(args.filter((arg) => arg.startsWith("FOLDER_"))).toEqual(
      readOnlyFolders.map((folder, i) => `FOLDER_${i}=${realpathSync(folder)}`),
    );
    const profile = args[args.indexOf("-p") + 1];
    for (const i of readOnlyFolders.keys()) {
      expect(profile).toContain(
        `(deny file-write* (subpath (param "FOLDER_${i}")))`,
      );
    }
    expect(args.slice(-4)).toEqual([inner.command, ...inner.args]);
  });

  test("protects a folder that doesn't exist yet", () => {
    const gitDir = join(getWorkspaceDir(), ".git");
    rmSync(gitDir, { recursive: true });
    try {
      const { args } = guardShellInvocation(
        buildShellInvocation("echo hi", "darwin"),
        "darwin",
      );
      expect(args).toContain(
        `FOLDER_1=${join(realpathSync(getWorkspaceDir()), ".git")}`,
      );
    } finally {
      mkdirSync(gitDir);
    }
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

  test("a command can read a read-only folder but not change or move it", () => {
    for (const folder of readOnlyFolders) {
      const file = join(folder, "guard-test");
      writeFileSync(file, "kept");
      expect(run(`cat '${file}'`).stdout).toBe("kept");
      for (const attempt of [
        `echo gone > '${file}'`,
        `rm -f '${file}'`,
        `touch '${folder}/new'`,
        `mv '${folder}' '${folder}-moved'`,
        `mv '${dirname(folder)}' '${dirname(folder)}-moved'`,
      ]) {
        expect(run(attempt).status).not.toBe(0);
        expect(readFileSync(file, "utf8")).toBe("kept");
      }
      expect(existsSync(join(folder, "new"))).toBe(false);
    }
  });

  test("a deleted file can still be read from the workspace's history", () => {
    const cwd = getWorkspaceDir();
    rmSync(join(cwd, ".git"), { recursive: true });
    const git = (...args: string[]) =>
      expect(
        spawnSync(
          "git",
          ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
          {
            cwd,
          },
        ).status,
      ).toBe(0);
    writeFileSync(join(cwd, "note.md"), "kept");
    git("init", "-q");
    git("add", "note.md");
    git("commit", "-qm", "note");
    expect(run(`rm '${cwd}/note.md'`).status).toBe(0);
    expect(run(`git -C '${cwd}' show HEAD:note.md`).stdout).toBe("kept");
    expect(run(`git -C '${cwd}' update-ref -d HEAD`).status).not.toBe(0);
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

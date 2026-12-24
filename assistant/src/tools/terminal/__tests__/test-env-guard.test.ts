import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, test } from "bun:test";

import { assertNotLiveDb } from "../../../__tests__/assert-not-live-db.js";
import { AcpAgentProcess } from "../../../acp/agent-process.js";
import { VellumAcpClientHandler } from "../../../acp/client-handler.js";
import { buildSanitizedEnv } from "../safe-env.js";
import { withTestEnvGuard } from "../test-env-guard.js";

// Stands in for a real install. It is never created: the toy test only records
// what it would have been pointed at.
const LIVE_WORKSPACE = "/nonexistent-live-assistant/workspace";

// A space, because the guard must survive one in the project's path.
const root = realpathSync(mkdtempSync(join(tmpdir(), "test env guard ")));
const packageDir = join(root, "package");
const srcDir = join(packageDir, "src");
const record = join(root, "record.json");

mkdirSync(srcDir, { recursive: true });
writeFileSync(join(packageDir, "package.json"), `{"name":"toy"}`);
writeFileSync(
  join(packageDir, "bunfig.toml"),
  `[test]\npreload = ["./preload.ts"]\n`,
);
writeFileSync(
  join(packageDir, "preload.ts"),
  `process.env.VELLUM_WORKSPACE_DIR = ${JSON.stringify(join(root, "swapped"))};\n`,
);
writeFileSync(
  join(srcDir, "toy.test.ts"),
  `import { test } from "bun:test";
test("records", async () => {
  await Bun.write(process.env.RECORD!, JSON.stringify({
    workspace: process.env.VELLUM_WORKSPACE_DIR ?? null,
    childOptions: process.env.BUN_OPTIONS,
  }));
});
`,
);
writeFileSync(join(srcDir, "script.ts"), `console.log("script ran");\n`);

afterAll(() => {
  assertNotLiveDb(root);
  rmSync(root, { recursive: true, force: true });
});
beforeEach(() => {
  assertNotLiveDb(record);
  rmSync(record, { force: true });
});

function shellEnv(
  overrides: Record<string, string> = {},
): Record<string, string> {
  return {
    ...buildSanitizedEnv(),
    VELLUM_WORKSPACE_DIR: LIVE_WORKSPACE,
    RECORD: record,
    ...overrides,
  };
}

function run(cwd: string, command: string, env: Record<string, string>) {
  const result = Bun.spawnSync(["/bin/bash", "-c", command], {
    cwd,
    env: { ...env, BUN: process.execPath },
  });
  return {
    exitCode: result.exitCode,
    output: result.stdout.toString() + result.stderr.toString(),
    recorded: existsSync(record)
      ? JSON.parse(readFileSync(record, "utf8"))
      : undefined,
  };
}

describe("tests started from the assistant's shell", () => {
  test("without the guard, a test started outside its package reaches the live workspace", () => {
    const { BUN_OPTIONS: _, ...unguarded } = shellEnv();

    expect(
      run(srcDir, `"$BUN" test ./toy.test.ts`, unguarded).recorded,
    ).toEqual({ workspace: LIVE_WORKSPACE });
  });

  test.each([
    ["outside the package root", srcDir, "./toy.test.ts"],
    // The package preload replaces process.env, but not what children inherit.
    ["from the package root", packageDir, "src/toy.test.ts"],
    ["without naming a file", packageDir, ""],
  ])("refuses to run %s", (_name, cwd, target) => {
    const result = run(cwd, `"$BUN" test ${target}`, shellEnv());

    expect(result.recorded).toBeUndefined();
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("VELLUM_WORKSPACE_DIR");
  });

  test("refuses when NODE_ENV hides that this is a test", () => {
    const env = shellEnv({ NODE_ENV: "production" });

    expect(
      run(srcDir, `"$BUN" test ./toy.test.ts`, env).recorded,
    ).toBeUndefined();
  });

  test("refuses when only a live service is reachable", () => {
    const env = shellEnv({
      VELLUM_WORKSPACE_DIR: join(root, "decoy"),
      VELLUM_DATA_DIR: join(root, "decoy", "data"),
      QDRANT_HTTP_PORT: "6333",
    });
    delete env.INTERNAL_GATEWAY_BASE_URL;
    const result = run(packageDir, `"$BUN" test src/toy.test.ts`, env);

    expect(result.recorded).toBeUndefined();
    expect(result.output).toContain("QDRANT_HTTP_PORT");
  });

  test("the command it prints runs the test, isolated", () => {
    const refused = run(packageDir, `"$BUN" test src/toy.test.ts`, shellEnv());
    const prefix = refused.output.match(/^ {2}(env .*)$/m)?.[1];
    const result = run(
      packageDir,
      `${prefix} "$BUN" test src/toy.test.ts`,
      shellEnv(),
    );

    expect(result.exitCode).toBe(0);
    expect(result.recorded).toEqual({
      workspace: join(root, "swapped"),
      childOptions: "",
    });
  });

  test.each([
    ["a folder deep in the repo", "src", "./toy.test.ts"],
    ["a folder outside the repo", "..", "./repo/src/toy.test.ts"],
  ])("runs the repo's own guard from %s", (_name, folder, target) => {
    const repo = join(root, "repo");
    mkdirSync(join(repo, "scripts", "testbox"), { recursive: true });
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(
      join(repo, "scripts", "testbox", "guard.ts"),
      `console.error("repo guard"); process.exit(1);\n`,
    );
    copyFileSync(join(srcDir, "toy.test.ts"), join(repo, "src", "toy.test.ts"));
    // Isolated, so only the repo's guard can refuse.
    const env = withTestEnvGuard({
      PATH: process.env.PATH,
      RECORD: record,
    }) as Record<string, string>;
    const result = run(join(repo, folder), `"$BUN" test ${target}`, env);

    expect(result.recorded).toBeUndefined();
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("repo guard");
  });

  test("removes only itself for the helpers an isolated test starts", () => {
    const other = `--preload=data:text/javascript;base64,${btoa("globalThis.other = 1;")}`;
    const env = withTestEnvGuard({
      PATH: process.env.PATH,
      RECORD: record,
      BUN_OPTIONS: other,
    }) as Record<string, string>;

    expect(
      run(packageDir, `"$BUN" test src/toy.test.ts`, env).recorded.childOptions,
    ).toBe(other);
  });

  test("leaves commands that are not tests alone", () => {
    const result = run(srcDir, `"$BUN" script.ts`, shellEnv());

    expect(result).toMatchObject({ exitCode: 0, output: "script ran\n" });
  });
});

describe("withTestEnvGuard", () => {
  test("keeps existing Bun options and is not added twice", () => {
    const once = withTestEnvGuard({ BUN_OPTIONS: "--smol" });

    expect(once.BUN_OPTIONS).toStartWith("--smol --preload=data:");
    expect(withTestEnvGuard(once)).toEqual(once);
  });
});

describe("helper agents", () => {
  const guard = withTestEnvGuard({}).BUN_OPTIONS;

  test("an agent process receives the guard", async () => {
    const out = join(root, "agent-options");
    const agent = new AcpAgentProcess(
      "toy",
      {
        command: "/bin/sh",
        args: ["-c", 'printf %s "$BUN_OPTIONS" > "$OUT"'],
        env: { OUT: out },
      } as ConstructorParameters<typeof AcpAgentProcess>[1],
      () => ({}) as never,
    );
    agent.spawn(root);
    while (!existsSync(out) || readFileSync(out, "utf8") === "") {
      await Bun.sleep(5);
    }

    expect(readFileSync(out, "utf8")).toContain(guard);
  });

  test("a terminal an agent opens receives the guard", async () => {
    const handler = new VellumAcpClientHandler("session", () => {}, "parent");
    const { terminalId } = await handler.createTerminal({
      sessionId: "session",
      command: "/bin/sh",
      args: ["-c", 'printf %s "$BUN_OPTIONS"'],
    });
    await handler.waitForTerminalExit({ sessionId: "session", terminalId });
    const { output } = await handler.terminalOutput({
      sessionId: "session",
      terminalId,
    });

    expect(output).toContain(guard);
  });
});

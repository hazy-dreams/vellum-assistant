import {
  afterAll,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";

import * as assistantConfig from "../lib/assistant-config.js";
import * as localMode from "@vellumai/local-mode";

const realAssistantConfig = { ...assistantConfig };
const realLocalMode = { ...localMode };

type StepResult = Awaited<ReturnType<typeof localMode.runSleep>>;

let cloud = "local";
let steps: string[] = [];
let sleepResult: StepResult = { ok: true };
let wakeResult: StepResult = { ok: true };

mock.module("../lib/assistant-config.js", () => ({
  ...realAssistantConfig,
  resolveTargetAssistant: (name?: string) => ({
    assistantId: name ?? "active",
    cloud,
  }),
}));
mock.module("@vellumai/local-mode", () => ({
  ...realLocalMode,
  runSleep: async (_cli: unknown, id: string) => {
    steps.push(`sleep ${id}`);
    return sleepResult;
  },
  runWake: async (_cli: unknown, id: string) => {
    steps.push(`wake ${id}`);
    return wakeResult;
  },
}));

const { restart } = await import("../commands/restart.js");
const { applySelfRestartEnv } = await import("../lib/local.js");

const originalArgv = process.argv;
const exit = spyOn(process, "exit").mockImplementation((code) => {
  throw new Error(`exit ${code}`);
});
const log = spyOn(console, "log").mockImplementation(() => {});
const error = spyOn(console, "error").mockImplementation(() => {});

function run(...args: string[]): Promise<void> {
  process.argv = ["bun", "vellum", "restart", ...args];
  return restart();
}

beforeEach(() => {
  cloud = "local";
  steps = [];
  sleepResult = { ok: true };
  wakeResult = { ok: true };
});

afterAll(() => {
  process.argv = originalArgv;
  exit.mockRestore();
  log.mockRestore();
  error.mockRestore();
  mock.module("../lib/assistant-config.js", () => realAssistantConfig);
  mock.module("@vellumai/local-mode", () => realLocalMode);
});

describe("vellum restart", () => {
  test("stops the assistant, then starts it", async () => {
    await run("alice");
    expect(steps).toEqual(["sleep alice", "wake alice"]);
  });

  test("takes a name with spaces, with or without quotes", async () => {
    await run("Example", "Assistant");
    expect(steps).toEqual([
      "sleep Example Assistant",
      "wake Example Assistant",
    ]);
  });

  test("still starts it when the stop fails, and reports the failure", async () => {
    sleepResult = { ok: false, status: 500, error: "stuck" };
    await expect(run("alice")).rejects.toThrow("exit 1");
    expect(steps).toEqual(["sleep alice", "wake alice"]);
  });

  test("fails when the assistant does not come back", async () => {
    wakeResult = { ok: false, status: 500, error: "port in use" };
    await expect(run("alice")).rejects.toThrow("exit 1");
  });

  test("leaves an assistant on another machine alone", async () => {
    cloud = "paired";
    await expect(run("alice")).rejects.toThrow("exit 1");
    expect(steps).toEqual([]);
  });
});

describe("applySelfRestartEnv", () => {
  test("lists what only the assistant was given, so a restart drops it", () => {
    const env: Record<string, string | undefined> = {
      ...process.env,
      ACTOR_TOKEN_SIGNING_KEY: "private",
    };
    applySelfRestartEnv(env, "alice");

    const spec = JSON.parse(env.VELLUM_SELF_RESTART!);
    expect(spec.command.slice(-3)).toEqual(["restart", "alice", "--detach"]);
    expect(spec.unsetEnv.toSorted()).toEqual([
      "ACTOR_TOKEN_SIGNING_KEY",
      "VELLUM_SELF_RESTART",
    ]);
  });

  test.each(["VELLUM_LOCKFILE_DIR", "NGINX_BIN", "GATEWAY_HOST"])(
    "keeps %s when the assistant isn't given it",
    (name) => {
      const original = process.env[name];
      process.env[name] = "custom";
      const env: Record<string, string | undefined> = {};
      try {
        applySelfRestartEnv(env, "alice");
      } finally {
        if (original === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = original;
        }
      }
      expect(JSON.parse(env.VELLUM_SELF_RESTART!).setEnv).toMatchObject({
        [name]: "custom",
      });
    },
  );

  test("never keeps another assistant's restart command", () => {
    const env = { VELLUM_SELF_RESTART: "someone else's" };
    applySelfRestartEnv(env, undefined);
    expect(env).toEqual({} as typeof env);
  });
});

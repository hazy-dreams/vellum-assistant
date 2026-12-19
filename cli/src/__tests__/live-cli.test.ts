import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AssistantEntry } from "../lib/assistant-config.js";
import * as assistantConfig from "../lib/assistant-config.js";

const realAssistantConfig = { ...assistantConfig };
const resolveAssistantMock = mock<typeof assistantConfig.resolveAssistant>();

mock.module("../lib/assistant-config", () => ({
  ...realAssistantConfig,
  resolveAssistant: resolveAssistantMock,
}));

const { liveCliToDelegateTo } = await import("../lib/live-cli.js");

let root = "";

/** A checkout with a CLI entry and the file a running CLI executes from. */
function makeCheckout(dir: string): string {
  mkdirSync(join(dir, "cli", "src", "lib"), { recursive: true });
  writeFileSync(join(dir, "cli", "src", "index.ts"), "");
  const self = join(dir, "cli", "src", "lib", "live-cli.ts");
  writeFileSync(self, "");
  return self;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vellum-live-cli-test-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

afterAll(() => {
  mock.module("../lib/assistant-config", () => realAssistantConfig);
});

function liveOn(runtimeInstallDir: string): void {
  resolveAssistantMock.mockReturnValue({
    assistantId: "local-assistant",
    runtimeUrl: "http://127.0.0.1:7830",
    cloud: "local",
    resources: {
      instanceDir: join(root, "instance"),
      daemonPort: 7821,
      gatewayPort: 7830,
      qdrantPort: 6333,
      cesPort: 7822,
      runtimeInstallDir,
    },
  } as AssistantEntry);
}

describe("liveCliToDelegateTo", () => {
  test("a git clone that is the live version runs itself", () => {
    const clone = join(root, "projects", "vellum-assistant");
    const self = makeCheckout(clone);
    liveOn(clone);

    expect(liveCliToDelegateTo(self)).toBeUndefined();
  });

  test("another clone beside the live one hands off to it", () => {
    const clone = join(root, "projects", "vellum-assistant");
    makeCheckout(clone);
    const other = makeCheckout(join(root, "projects", "other-clone"));
    liveOn(clone);

    expect(liveCliToDelegateTo(other)).toBe(
      join(clone, "cli", "src", "index.ts"),
    );
  });

  test("a CLI in the runtimes folder runs itself", () => {
    const runtimes = join(root, "instance", ".vellum", "runtime");
    const live = join(runtimes, "1.1.0");
    makeCheckout(live);
    const previous = makeCheckout(join(runtimes, "1.0.0"));
    liveOn(live);

    expect(liveCliToDelegateTo(previous)).toBeUndefined();
  });
});

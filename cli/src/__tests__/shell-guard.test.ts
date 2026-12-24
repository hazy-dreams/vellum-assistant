import { spawn } from "node:child_process";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { LocalInstanceResources } from "../lib/assistant-config.js";
import { startCes, startGateway, startLocalDaemon } from "../lib/local.js";
import { stopProcess } from "../lib/process.js";

const REFUSAL = "The assistant's shell can't start or stop an assistant";

beforeEach(() => {
  process.env.VELLUM_SHELL_GUARD = "1";
});

afterEach(() => {
  delete process.env.VELLUM_SHELL_GUARD;
});

describe("inside the assistant's guarded shell", () => {
  test("stopping a process is refused before it is signalled", async () => {
    const child = spawn("sleep", ["30"]);
    try {
      await expect(stopProcess(child.pid!, "assistant")).rejects.toThrow(
        REFUSAL,
      );
      expect(child.signalCode).toBeNull();

      delete process.env.VELLUM_SHELL_GUARD;
      expect(await stopProcess(child.pid!, "assistant")).toBe(true);
    } finally {
      child.kill("SIGKILL");
    }
  });

  test("starting any part of an assistant is refused", async () => {
    const resources = {} as LocalInstanceResources;
    await expect(startLocalDaemon(false, resources)).rejects.toThrow(REFUSAL);
    await expect(startGateway(false, resources)).rejects.toThrow(REFUSAL);
    await expect(startCes(false, resources)).rejects.toThrow(REFUSAL);
  });
});

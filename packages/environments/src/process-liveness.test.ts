import { spawnSync } from "node:child_process";
import { describe, expect, spyOn, test } from "bun:test";

import { isPidAlive } from "./process-liveness.js";

describe("isPidAlive", () => {
  test("is true for a process we may not signal", () => {
    // Thrown here because a test run as root may signal every process.
    const kill = spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
    });
    try {
      expect(isPidAlive(1)).toBe(true);
    } finally {
      kill.mockRestore();
    }
  });

  test("is false once a process is gone, and for something that isn't a PID", () => {
    expect(isPidAlive(process.pid)).toBe(true);
    expect(isPidAlive(spawnSync("true").pid)).toBe(false);
    expect(isPidAlive(Number("starting"))).toBe(false);
    expect(isPidAlive(0)).toBe(false);
    expect(isPidAlive(-process.pid)).toBe(false);
  });
});

import { spawnSync } from "node:child_process";
import { describe, expect, test } from "bun:test";

import { isPidAlive } from "./process-liveness";

describe("isPidAlive", () => {
  test("is true for a process we may not signal", () => {
    // Process 1 belongs to root on every POSIX system.
    expect(() => process.kill(1, 0)).toThrow("EPERM");
    expect(isPidAlive(1)).toBe(true);
  });

  test("is false once a process is gone, and for something that isn't a PID", () => {
    expect(isPidAlive(process.pid)).toBe(true);
    expect(isPidAlive(spawnSync("true").pid)).toBe(false);
    expect(isPidAlive(Number("starting"))).toBe(false);
  });
});

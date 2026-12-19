import { describe, expect, test } from "bun:test";

import { claudeSdkIsolationOptions } from "./launch.js";

describe("claudeSdkIsolationOptions", () => {
  test("leaves Claude's compaction settings alone without a budget", () => {
    const { settings } = claudeSdkIsolationOptions();
    expect(settings).toEqual({
      disableAllHooks: true,
      autoMemoryEnabled: false,
      cleanupPeriodDays: 36_500,
    });
  });

  test.each([
    [300_000, 300_000],
    [123_456.7, 123_456],
    [50_000, 100_000],
    [2_000_000, 1_000_000],
  ])(
    "compacts at the conversation's budget (%d -> %d), within the range Claude accepts",
    (budget, window) => {
      expect(claudeSdkIsolationOptions(budget).settings).toMatchObject({
        autoCompactEnabled: true,
        autoCompactWindow: window,
      });
    },
  );
});

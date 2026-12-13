import { describe, expect, mock, test } from "bun:test";

const FEED = "https://example.com/releases/latest/download/";
const globals = globalThis as Record<string, unknown>;
globals.__VELLUM_UPDATE_FEED_URL__ = FEED;
globals.__VELLUM_ENVIRONMENT__ = "production";

const updater = { name: "electron-updater autoUpdater" };
const configure = mock((_config: Record<string, unknown>) => {});
const install = mock(() => {});
const check = mock(() => {});
mock.module("electron-updater", () => ({ autoUpdater: updater }));
mock.module("@vellumai/electron-desktop/auto-update", () => ({
  configureAutoUpdate: configure,
  installAutoUpdate: install,
  checkForUpdates: check,
}));
mock.module("./ipc", () => ({ handle: () => {} }));
mock.module("./logger", () => ({
  default: { info: () => {}, warn: () => {}, error: () => {} },
}));

const client = await import("./auto-update.client");

describe("desktop self-update with a build-time feed", () => {
  test("configures the shared updater with the baked feed", () => {
    expect(client.updatesEnabled).toBe(true);
    expect(configure).toHaveBeenCalledTimes(1);
    const config = configure.mock.calls[0]![0];
    expect(config.feedUrl).toBe(FEED);
    expect(config.environment).toBe("production");
    expect(config.updater).toBe(updater);
  });

  test("install and check go to the shared updater", () => {
    client.installAutoUpdate();
    client.checkForUpdates();
    expect(install).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledTimes(1);
  });
});

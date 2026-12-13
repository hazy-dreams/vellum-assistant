import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  isMachOHeader,
  renderAppUpdateConfig,
  renderUpdateInfo,
  signingOrder,
} from "./release-artifacts";

const require = createRequire(import.meta.url);
const { parseUpdateInfo } =
  require("electron-updater/out/providers/Provider") as {
    parseUpdateInfo: (
      raw: string,
      file: string,
      url: URL,
    ) => {
      version: string;
      path: string;
      files: { url: string; sha512: string; size: number }[];
    };
  };

const { AppUpdater } = require("electron-updater/out/AppUpdater") as {
  AppUpdater: new (
    options: null,
    app: Record<string, unknown>,
  ) => {
    updateConfigPath: string;
    logger: unknown;
    getOrCreateDownloadHelper(): Promise<{ cacheDir: string }>;
  };
};

/** electron-updater's real download setup, with a stand-in for Electron's app. */
async function downloadCacheDir(configPath: string): Promise<string> {
  const updater = new AppUpdater(null, {
    version: "1.0.1",
    name: "Vellum",
    isPackaged: true,
    appUpdateConfigPath: configPath,
    userDataPath: tmpdir(),
    baseCachePath: "/cache",
    whenReady: () => Promise.resolve(),
    quit: () => {},
    relaunch: () => {},
    onQuit: () => {},
  });
  updater.logger = null;
  updater.updateConfigPath = configPath;
  return (await updater.getOrCreateDownloadHelper()).cacheDir;
}

describe("release artifacts", () => {
  test("recognizes Mach-O and universal headers only", () => {
    expect(isMachOHeader(Buffer.from([0xcf, 0xfa, 0xed, 0xfe]))).toBe(true);
    expect(isMachOHeader(Buffer.from([0xca, 0xfe, 0xba, 0xbe]))).toBe(true);
    expect(isMachOHeader(Buffer.from("#!/b"))).toBe(false);
    expect(isMachOHeader(Buffer.from([0xcf, 0xfa]))).toBe(false);
  });

  test("signs nested code before the bundle that contains it", () => {
    const order = signingOrder([
      "A.app/Contents/Frameworks/F.framework",
      "A.app/Contents/Frameworks/F.framework/Versions/A/F",
      "A.app/Contents/Frameworks/H.app",
      "A.app/Contents/Frameworks/H.app/Contents/MacOS/H",
    ]);
    expect(
      order.indexOf("A.app/Contents/Frameworks/H.app/Contents/MacOS/H"),
    ).toBeLessThan(order.indexOf("A.app/Contents/Frameworks/H.app"));
    expect(
      order.indexOf("A.app/Contents/Frameworks/F.framework/Versions/A/F"),
    ).toBeLessThan(order.indexOf("A.app/Contents/Frameworks/F.framework"));
  });

  test("writes the update info electron-updater's generic provider reads", () => {
    expect(
      renderUpdateInfo({
        version: "1.0.1",
        file: "Vellum-1.0.1-arm64-mac.zip",
        sha512: "abc=",
        size: 42,
        releaseDate: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe(
      [
        "version: 1.0.1",
        "files:",
        "  - url: Vellum-1.0.1-arm64-mac.zip",
        "    sha512: abc=",
        "    size: 42",
        "path: Vellum-1.0.1-arm64-mac.zip",
        "sha512: abc=",
        "releaseDate: '2026-01-01T00:00:00.000Z'",
        "",
      ].join("\n"),
    );
  });
  test("electron-updater parses the update info", () => {
    const parsed = parseUpdateInfo(
      renderUpdateInfo({
        version: "1.0.1",
        file: "Vellum-1.0.1-arm64-mac.zip",
        sha512: "abc=",
        size: 42,
        releaseDate: "2026-01-01T00:00:00.000Z",
      }),
      "production-mac.yml",
      new URL("https://example.com/feed/production-mac.yml"),
    );
    expect(parsed.version).toBe("1.0.1");
    expect(parsed.files).toEqual([
      { url: "Vellum-1.0.1-arm64-mac.zip", sha512: "abc=", size: 42 },
    ]);
  });
  test("electron-updater's download setup reads the generated app-update.yml", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "app-update-"));
    try {
      const config = path.join(dir, "app-update.yml");
      // Without the file, as pack's --dir build leaves it, downloads can't start.
      await expect(downloadCacheDir(config)).rejects.toThrow("ENOENT");
      writeFileSync(
        config,
        renderAppUpdateConfig({
          feedUrl: "https://example.com/releases/latest/download/",
          productName: "Vellum",
        }),
      );
      expect(await downloadCacheDir(config)).toBe("/cache/vellum-updater");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

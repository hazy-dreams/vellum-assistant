import { describe, expect, test } from "bun:test";
import { createRequire } from "node:module";

import {
  isMachOHeader,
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
});

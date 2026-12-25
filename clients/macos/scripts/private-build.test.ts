import { Glob } from "bun";
import { describe, expect, test } from "bun:test";

import { resolveUpdateFeedUrl } from "./private-build-config";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const root = path.resolve(import.meta.dir, "..");
const source = (relative: string) =>
  readFileSync(path.join(root, relative), "utf8");
const require = createRequire(import.meta.url);

describe("private source packaging", () => {
  test("private CLI target comes from a build definition, not a personal path", () => {
    const text = source("src/main/private-candidate.ts");
    expect(text).not.toMatch(/\/Users\/[^/]+\//);
    expect(text).toContain("__VELLUM_PRIVATE_CLI_ENTRY__");
  });
  test("build stamp uses Git rather than a historical label", () => {
    expect(source("electron.vite.config.ts")).not.toContain(
      'return "juno-claude-oct25"',
    );
  });
  test("pack cannot publish, launch, or seed a public CLI", () => {
    const text = source("scripts/pack.sh");
    expect(text).toContain("--publish never");
    expect(text).not.toContain("--publish always");
    expect(text).not.toMatch(/^\s*open\s/m);
    expect(text).not.toContain("generate-cli-lockfile.sh");
    // Unminified bundles carry path comments naming the builder's folders.
    expect(text).toContain("--minify-whitespace");
  });
  test("builder has no update feed or CLI seed and uses explicit ad-hoc signing", () => {
    const config = require("../electron-builder.config.cjs");
    expect(config.publish).toBeNull();
    expect(config.mac.identity).toBe("-");
    expect(config.mac.notarize).toBe(false);
    expect(
      config.extraResources.some(
        (r: { to: string }) => r.to === "cli-lockfile",
      ),
    ).toBe(false);
    expect(config.directories.output).toBe("dist-private");
  });
  test("app code never reaches the macOS Keychain", () => {
    const users = ["src", "../../packages/electron-desktop/src"]
      .flatMap((dir) => [...new Glob(`${dir}/**/*.ts`).scanSync(root)])
      .filter((file) => source(file).includes("safeStorage"));
    expect(users).toEqual([]);
  });
});

describe("private build inputs", () => {
  test("missing, relative and nonexistent private targets fail closed", async () => {
    const { resolvePrivateCliEntry } = await import("./private-build-config");
    for (const value of [
      undefined,
      "",
      "relative/cli.ts",
      "/private-fixture/missing.ts",
    ]) {
      expect(() => resolvePrivateCliEntry(value)).toThrow(
        "VELLUM_PRIVATE_CLI_ENTRY",
      );
    }
    expect(resolvePrivateCliEntry(import.meta.path)).toBe(import.meta.path);
  });
  test("a bundled build runs the CLI shipped in the app's resources", async () => {
    const { resolvePrivateCliEntry } = await import("./private-build-config");
    const { BUNDLED_CLI, privateCliEntryAt } =
      await import("../src/main/private-candidate");
    expect(resolvePrivateCliEntry(BUNDLED_CLI)).toBe(BUNDLED_CLI);
    expect(privateCliEntryAt(BUNDLED_CLI, "/App/Contents/Resources")).toBe(
      "/App/Contents/Resources/cli/vellum.js",
    );
    expect(privateCliEntryAt("/runtime/cli/src/index.ts", "/R")).toBe(
      "/runtime/cli/src/index.ts",
    );
  });
  test("only a bundled build packs the CLI into the app", () => {
    const configPath = require.resolve("../electron-builder.config.cjs");
    const load = (entry: string) => {
      const prior = process.env.VELLUM_PRIVATE_CLI_ENTRY;
      process.env.VELLUM_PRIVATE_CLI_ENTRY = entry;
      delete require.cache[configPath];
      try {
        return require(configPath).extraResources.filter(
          (r: { to: string }) => r.to === "cli",
        );
      } finally {
        if (prior === undefined) {
          delete process.env.VELLUM_PRIVATE_CLI_ENTRY;
        } else {
          process.env.VELLUM_PRIVATE_CLI_ENTRY = prior;
        }
        delete require.cache[configPath];
      }
    };
    expect(load("bundled")).toEqual([{ from: "resources/cli", to: "cli" }]);
    expect(load("/runtime/cli/src/index.ts")).toEqual([]);
  });
  test("pack rejects launch flags before building", async () => {
    const child = Bun.spawn(
      ["bash", path.join(root, "scripts/pack.sh"), "--open"],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(await child.exited).not.toBe(0);
    expect(await new Response(child.stderr).text()).toContain(
      "launch/publication are disabled",
    );
  });
  test("update feed is off by default and must be an https directory", () => {
    expect(resolveUpdateFeedUrl(undefined)).toBe("");
    expect(resolveUpdateFeedUrl("")).toBe("");
    const feed = "https://github.com/example/app/releases/latest/download/";
    expect(resolveUpdateFeedUrl(feed)).toBe(feed);
    for (const bad of [
      "http://example.com/feed/",
      "https://example.com/feed",
      "https://example.com/feed/?token=1",
      "https://example.com/feed/#x",
      "file:///tmp/feed/",
      "feed/",
    ]) {
      expect(() => resolveUpdateFeedUrl(bad)).toThrow("VELLUM_UPDATE_FEED_URL");
    }
  });
});

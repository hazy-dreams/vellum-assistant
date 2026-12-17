import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { LocalInstanceResources } from "../lib/assistant-config.js";
import { hasLocalRuntimeComponents } from "../lib/local.js";
import {
  currentSourceTree,
  installLocalRuntime,
  prunableLocalRuntimes,
  pruneLocalRuntimes,
  releaseInstallDir,
  toReleaseTag,
} from "../lib/local-runtime-releases.js";

const MALICIOUS_VERSIONS = [
  "npm:@attacker/evil@1.0.0",
  "https://evil.example/x.tgz",
  "git+https://evil.example/x.git",
  "../../../../tmp/evil",
  "1.2.3-..",
  "1.2.3-a..b",
];

let tempDir = "";

afterEach(() => {
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = "";
  }
});

function makeResources(): LocalInstanceResources {
  tempDir = mkdtempSync(join(tmpdir(), "vellum-runtime-releases-test-"));
  return { instanceDir: tempDir } as LocalInstanceResources;
}

describe("releaseInstallDir", () => {
  test("never builds into the live runtime's folder", () => {
    const resources = makeResources();
    const dir = join(tempDir, ".vellum", "runtime", "1.2.0");

    expect(releaseInstallDir(resources, "v1.2.0")).toBe(dir);
    resources.runtimeInstallDir = dir;
    expect(releaseInstallDir(resources, "v1.2.0")).toBe(`${dir}-reinstall`);
    resources.runtimeInstallDir = `${dir}-reinstall`;
    expect(releaseInstallDir(resources, "v1.2.0")).toBe(dir);
  });
});

describe("runtime layout", () => {
  test("a checkout with the three service folders is a runtime", () => {
    const repoRoot = join(import.meta.dir, "..", "..", "..");
    expect(hasLocalRuntimeComponents(repoRoot)).toBe(true);
    expect(currentSourceTree()).toBe(repoRoot);
  });

  test("a folder missing a service is not a runtime", () => {
    makeResources();
    for (const [dir, pkg, entry] of [
      ["assistant", "@vellumai/assistant", "index.ts"],
      ["gateway", "@vellumai/vellum-gateway", "index.ts"],
    ]) {
      mkdirSync(join(tempDir, dir, "src"), { recursive: true });
      writeFileSync(
        join(tempDir, dir, "package.json"),
        JSON.stringify({ name: pkg }),
      );
      writeFileSync(join(tempDir, dir, "src", entry), "");
    }
    expect(hasLocalRuntimeComponents(tempDir)).toBe(false);
  });
});

describe("toReleaseTag", () => {
  test("normalizes versions to the v-prefixed tag form", () => {
    expect(toReleaseTag("1.2.3")).toBe("v1.2.3");
    expect(toReleaseTag("v1.2.3")).toBe("v1.2.3");
    expect(toReleaseTag("V0.6.0-staging.5")).toBe("v0.6.0-staging.5");
  });

  test("rejects package specs, paths and the latest dist-tag", () => {
    for (const version of [...MALICIOUS_VERSIONS, "latest"]) {
      expect(() => toReleaseTag(version)).toThrow(
        `Invalid release version '${version}'`,
      );
    }
  });
});

describe("installLocalRuntime", () => {
  test("rejects untrusted versions before touching the filesystem", async () => {
    const resources = makeResources();
    for (const version of MALICIOUS_VERSIONS) {
      await expect(installLocalRuntime(resources, version)).rejects.toThrow(
        `Invalid release version '${version}'`,
      );
    }
    expect(existsSync(join(tempDir, ".vellum", "runtime"))).toBe(false);
  });
});

describe("pruneLocalRuntimes", () => {
  test("deletes every installed runtime except the kept ones", () => {
    const resources = makeResources();
    const root = join(tempDir, ".vellum", "runtime");
    for (const name of ["0.9.0", "1.0.0", "1.1.0", "1.1.0.partial"]) {
      mkdirSync(join(root, name), { recursive: true });
    }
    const keep = [join(root, "1.1.0"), join(root, "1.0.0"), undefined];

    expect(prunableLocalRuntimes(resources, keep).sort()).toEqual([
      join(root, "0.9.0"),
      join(root, "1.1.0.partial"),
    ]);
    pruneLocalRuntimes(resources, keep);

    expect(existsSync(join(root, "0.9.0"))).toBe(false);
    expect(existsSync(join(root, "1.1.0.partial"))).toBe(false);
    expect(existsSync(join(root, "1.0.0"))).toBe(true);
    expect(existsSync(join(root, "1.1.0"))).toBe(true);
  });

  test("does nothing when no runtime is installed", () => {
    const resources = makeResources();
    expect(pruneLocalRuntimes(resources, [])).toEqual([]);
  });
});

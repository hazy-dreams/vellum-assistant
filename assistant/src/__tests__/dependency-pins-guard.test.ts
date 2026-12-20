import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

/** Package manifests pin exact versions, including edits made by hand. */

const REPO_ROOT = join(import.meta.dir, "../../..");
const EXACT = /^(?:npm:(?:@[^/]+\/)?[^@]+@)?\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/;
const LOCAL = /^(?:file|workspace|link):/;

describe("dependency pins guard", () => {
  test("ranges and tags are rejected", () => {
    for (const bad of ["^1.2.3", "~1.2.3", ">=1.0.0", "latest", "*", "1.x"]) {
      expect(EXACT.test(bad)).toBe(false);
    }
    expect(EXACT.test("1.2.3-beta.1")).toBe(true);
  });

  test("every dependency is an exact version", () => {
    const manifests = execFileSync("git", ["ls-files", "*package.json"], {
      cwd: REPO_ROOT,
      encoding: "utf-8",
    })
      .split("\n")
      .filter((path) => path && existsSync(join(REPO_ROOT, path)));
    expect(manifests.length).toBeGreaterThan(0);

    const loose: string[] = [];
    for (const path of manifests) {
      const manifest = JSON.parse(readFileSync(join(REPO_ROOT, path), "utf-8"));
      for (const field of [
        "dependencies",
        "devDependencies",
        "optionalDependencies",
      ]) {
        for (const [name, version] of Object.entries<string>(
          manifest[field] ?? {},
        )) {
          if (!EXACT.test(version) && !LOCAL.test(version)) {
            loose.push(`${path}: ${name}@${version}`);
          }
        }
      }
    }
    expect(loose).toEqual([]);
  });
});

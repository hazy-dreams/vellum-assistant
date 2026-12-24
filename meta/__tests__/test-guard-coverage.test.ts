import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { expect, test } from "bun:test";

const repo = resolve(import.meta.dir, "..", "..");
const guard = join(repo, "scripts", "testbox", "guard.ts");

const packages = Bun.spawnSync(["git", "ls-files", "*package.json"], {
  cwd: repo,
})
  .stdout.toString()
  .trim()
  .split("\n")
  .filter((path) => {
    const { scripts } = JSON.parse(readFileSync(join(repo, path), "utf8"));
    return Boolean(scripts?.test);
  })
  .map(dirname);

test("finds the packages with tests", () => {
  expect(packages).toContain("assistant");
  expect(packages.length).toBeGreaterThan(20);
});

test.each([".", ...packages])(
  "%s refuses to run tests next to an assistant",
  (dir) => {
    const bunfig = join(repo, dir, "bunfig.toml");
    const config = existsSync(bunfig)
      ? Bun.TOML.parse(readFileSync(bunfig, "utf8"))
      : {};
    const path = relative(join(repo, dir), guard);
    // First, so nothing else runs before the refusal.
    expect(config).toHaveProperty(
      ["test", "preload", 0],
      path.startsWith(".") ? path : `./${path}`,
    );
  },
);

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";

import { findLocalAssistant, realHome } from "./local-assistant";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "local-assistant-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function write(path: string, content: unknown): string {
  const full = join(home, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(
    full,
    typeof content === "string" ? content : JSON.stringify(content),
  );
  return full;
}

test("finds the real home folder when HOME points elsewhere", () => {
  const { stdout } = Bun.spawnSync(
    [
      process.execPath,
      "-e",
      'import { realHome } from "./local-assistant"; console.log(realHome());',
    ],
    { cwd: import.meta.dir, env: { ...process.env, HOME: home } },
  );

  expect(stdout.toString().trim()).toBe(realHome());
  expect(realHome()).not.toBe(home);
});

test("a machine with no lockfile has no assistant", () => {
  expect(findLocalAssistant(home, {})).toBeNull();
});

test.each([
  ".vellum.lock.json",
  ".vellum.lockfile.json",
  ".config/vellum-dev/lockfile.json",
  "AppData/Roaming/vellum/lockfile.json",
])("finds a local assistant in %s", (path) => {
  const full = write(path, { assistants: [{ cloud: "local" }] });

  expect(findLocalAssistant(home, {})).toBe(full);
});

test.each([
  ["VELLUM_LOCKFILE_DIR", "custom", "custom/.vellum.lock.json"],
  ["VELLUM_LOCKFILE_DIR", "custom", "custom/lockfile.json"],
  ["XDG_CONFIG_HOME", "xdg", "xdg/vellum-dev/lockfile.json"],
  ["APPDATA", "roaming", "roaming/vellum/lockfile.json"],
])("finds a local assistant through %s", (name, dir, path) => {
  const full = write(path, { assistants: [{ cloud: "local" }] });

  expect(findLocalAssistant(home, { [name]: join(home, dir) })).toBe(full);
});

test("assumes an assistant when a config folder can't be listed", () => {
  const file = write("not-a-folder", "");

  expect(findLocalAssistant(home, { XDG_CONFIG_HOME: file })).toBe(file);
});

test("still finds the lockfile when a config folder can't be listed", () => {
  const file = write("not-a-folder", "");
  const lockfile = write(".vellum.lock.json", {
    assistants: [{ cloud: "local" }],
  });

  expect(findLocalAssistant(home, { XDG_CONFIG_HOME: file })).toBe(lockfile);
});

test("finds a local assistant listed after a remote one", () => {
  const path = write(".vellum.lock.json", {
    assistants: [{ cloud: "vellum" }, { cloud: "docker" }],
  });

  expect(findLocalAssistant(home, {})).toBe(path);
});

test("ignores assistants that live elsewhere, and an empty list", () => {
  write(".vellum.lock.json", {
    assistants: [{ cloud: "vellum" }, { cloud: "paired" }],
  });
  write(".config/vellum-dev/lockfile.json", { assistants: [] });

  expect(findLocalAssistant(home, {})).toBeNull();
});

test.each([
  ["no kind recorded", { assistants: [{}] }],
  ["broken JSON", "{"],
  ["an unexpected shape", {}],
  ["an empty entry", { assistants: [null] }],
])("assumes an assistant when the lockfile has %s", (_name, content) => {
  const path = write(".vellum.lock.json", content);

  expect(findLocalAssistant(home, {})).toBe(path);
});

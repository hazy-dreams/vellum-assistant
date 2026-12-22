import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { CodexAppServer } from "./app-server.js";
import { codexHome } from "./launch.js";

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "codex-app-server-"));
  mkdirSync(codexHome(), { recursive: true });
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe("CodexAppServer.start", () => {
  test("ends the process when Codex refuses to start a session", async () => {
    const script = join(directory, "codex.ts");
    writeFileSync(
      script,
      `for await (const line of console) {
        const { id } = JSON.parse(line);
        console.log(JSON.stringify({ id, error: { code: 1, message: "too old" } }));
      }
      setInterval(() => {}, 1000);`,
    );
    const notified: string[] = [];
    await expect(
      CodexAppServer.start({
        executable: process.execPath,
        args: ["run", script],
        relayToken: "token",
        onNotification: (method) => notified.push(method),
      }),
    ).rejects.toThrow("too old");
    expect(notified).toEqual(["exited"]);
  });
});

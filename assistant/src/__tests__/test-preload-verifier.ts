/**
 * Test preload verifier — runs immediately after test-preload.ts.
 *
 * Bun already exits with code 1 when a preload throws, has an unresolvable
 * import, or doesn't exist on disk (verified empirically). This file is
 * the explicit check for the remaining failure mode: the main preload
 * ran successfully but didn't actually isolate live state (e.g. a
 * future refactor of test-preload.ts introduces a logic bug that no-ops
 * the env override).
 *
 * Without this verifier, that failure mode would silently let tests
 * resolve `VELLUM_WORKSPACE_DIR` to the real `/workspace`, or
 * `CES_BOOTSTRAP_SOCKET_DIR` to the running credential service, and
 * potentially destroy live data.
 *
 * Order matters: bunfig.toml lists this AFTER test-preload.ts so the
 * main preload's env writes are observable here.
 *
 * No source-module imports — only node stdlib (matches the same rule
 * test-preload.ts enforces).
 *
 * Positive assertion: both variables MUST resolve under `os.tmpdir()`. This
 * mirrors exactly what test-preload.ts does
 * (`mkdtempSync(join(tmpdir(), "vellum-test-"))`), so any other value
 * indicates the preload either didn't run or didn't take effect. The IPC
 * socket overrides MUST be unset, so sockets resolve from the workspace.
 */

import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { sep } from "node:path";

function fail(reason: string): never {
  throw new Error(
    [
      `Test preload verifier failed: ${reason}.`,
      "",
      "test-preload.ts ran but did not isolate live state. Common",
      "causes:",
      "  - a logic bug in test-preload.ts (env override removed/reordered)",
      "  - a preload phase threw silently and the verifier still picked up",
      "    partial state",
    ].join("\n"),
  );
}

function canonicalize(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

const tmpRoot = canonicalize(tmpdir());

for (const name of ["VELLUM_WORKSPACE_DIR", "CES_BOOTSTRAP_SOCKET_DIR"]) {
  const dir = process.env[name]?.trim();
  if (!dir) {
    fail(`${name} is not set after main preload`);
  }

  const resolved = canonicalize(dir);
  if (resolved !== tmpRoot && !resolved.startsWith(tmpRoot + sep)) {
    fail(`${name} resolves to ${resolved}, which is not under ${tmpRoot}`);
  }
}

for (const name of ["GATEWAY_IPC_SOCKET_DIR", "ASSISTANT_IPC_SOCKET_DIR"]) {
  if (process.env[name]?.trim()) {
    fail(`${name} is still set after main preload`);
  }
}

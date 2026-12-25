import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";

import { unlockBackup } from "@vellumai/environments/backup-lock";
import { z } from "zod";

import type { FetchInit } from "../fetch.js";

let root: string;
let localDir: string;
let cliDir: string;
let forwarded: { url: string; body: unknown; timeout: unknown } | null = null;
const originalDataHome = process.env.XDG_DATA_HOME;
const deps = { assistantRuntimeBaseUrl: "http://127.0.0.1:7821" };

const ListSchema = z.object({
  local: z.object({ snapshots: z.array(z.object({ filename: z.string() })) }),
  cli: z.object({
    directory: z.string(),
    snapshots: z.array(
      z.object({
        filename: z.string(),
        kind: z.string(),
        created_at: z.string(),
        size_bytes: z.number(),
      }),
    ),
  }),
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "backup-routes-"));
  localDir = join(root, "local");
  process.env.XDG_DATA_HOME = join(root, "data");
  cliDir = join(root, "data", "vellum", "backups");
  mkdirSync(localDir, { recursive: true });
  mkdirSync(cliDir, { recursive: true });
  forwarded = null;

  mock.module("../config-file-utils.js", () => ({
    readConfigFileOrEmpty: () => ({
      backup: {
        retention: 2,
        offsite: { enabled: false },
        localDirectory: localDir,
      },
    }),
  }));
  mock.module("../auth/token-exchange.js", () => ({
    mintServiceToken: () => "test-service-token",
  }));
  mock.module("../fetch.js", () => ({
    fetchImpl: async (input: string | URL | Request, init?: FetchInit) => {
      const request = new Request(input, init);
      const text = await request.text();
      forwarded = {
        url: request.url,
        body: text && JSON.parse(text),
        timeout: init?.timeout,
      };
      return new Response("bundle");
    },
  }));
});

afterEach(() => {
  mock.restore();
  if (originalDataHome === undefined) {
    delete process.env.XDG_DATA_HOME;
  } else {
    process.env.XDG_DATA_HOME = originalDataHome;
  }
  for (const name of readdirSync(localDir)) {
    unlockBackup(join(localDir, name));
  }
  rmSync(root, { recursive: true, force: true });
});

test("lists this assistant's CLI backups, newest first, and nobody else's", async () => {
  for (const name of [
    "alpha-pre-upgrade-2026-12-24T04-05-07-972Z.vbundle",
    "alpha-2026-12-25T04-05-07-972Z.vbundle",
    "beta-pre-upgrade-2026-12-24T04-05-07-972Z.vbundle",
    "alpha-prod-pre-upgrade-2026-12-24T04-05-07-972Z.vbundle",
    "notes.txt",
  ]) {
    writeFileSync(join(cliDir, name), "12345");
  }
  const { createListBackupsHandler } =
    await import("../backup/backup-routes.js");

  const response = await createListBackupsHandler(deps)(
    new Request("http://gateway/v1/assistants/alpha/backups"),
    "alpha",
  );

  const { cli } = ListSchema.parse(await response.json());
  expect(cli.directory).toBe(cliDir);
  expect(cli.snapshots).toMatchObject([
    {
      filename: "alpha-2026-12-25T04-05-07-972Z.vbundle",
      kind: "manual",
      created_at: "2026-12-25T04:05:07.972Z",
      size_bytes: 5,
    },
    {
      filename: "alpha-pre-upgrade-2026-12-24T04-05-07-972Z.vbundle",
      kind: "pre-upgrade",
    },
  ]);
});

test("a new backup locks what it keeps and still deletes the oldest", async () => {
  const oldest = join(localDir, "backup-20260101-000000-000.vbundle");
  const older = join(localDir, "backup-20260102-000000-000.vbundle");
  writeFileSync(oldest, "a");
  writeFileSync(older, "b");
  const { createBackupSnapshotHandler } =
    await import("../backup/backup-routes.js");

  const response = await createBackupSnapshotHandler(deps)(
    new Request("http://gateway/v1/backups/create", { method: "POST" }),
  );

  expect(response.status).toBe(200);
  expect(existsSync(oldest)).toBe(false);
  expect(existsSync(older)).toBe(true);
  expect(readdirSync(localDir)).toHaveLength(2);
  if (process.platform === "darwin") {
    expect(() => rmSync(older)).toThrow(/EPERM/);
  }
});

test("restore is forwarded to the daemon with its path", async () => {
  const { createRestoreBackupHandler } =
    await import("../backup/backup-routes.js");

  const response = await createRestoreBackupHandler(deps)(
    new Request("http://gateway/v1/assistants/alpha/backups/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "/backups/one.vbundle" }),
    }),
  );

  expect(response.status).toBe(200);
  expect(forwarded).toEqual({
    url: "http://127.0.0.1:7821/v1/backups/restore",
    body: { path: "/backups/one.vbundle" },
    timeout: false,
  });
});

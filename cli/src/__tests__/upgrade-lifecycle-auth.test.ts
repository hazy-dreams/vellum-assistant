/**
 * The upgrade lifecycle calls hit token-protected gateway routes, so an
 * expired stored guardian token has to be refreshed first.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { saveGuardianToken } from "../lib/guardian-token.js";
import { checkHealth } from "../lib/health-check.js";
import {
  broadcastUpgradeEvent,
  commitWorkspaceViaGateway,
  rollbackMigrations,
} from "../lib/upgrade-lifecycle.js";

const ASSISTANT_ID = "alpha";
const HOUR_MS = 60 * 60 * 1000;
const fromNow = (ms: number) => new Date(Date.now() + ms).toISOString();

let tempHome: string;
let server: ReturnType<typeof Bun.serve>;
let accepted: string[];
const savedEnv = {
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  VELLUM_ENVIRONMENT: process.env.VELLUM_ENVIRONMENT,
};

beforeEach(() => {
  tempHome = mkdtempSync(join(tmpdir(), "upgrade-lifecycle-auth-"));
  process.env.XDG_CONFIG_HOME = tempHome;
  delete process.env.VELLUM_ENVIRONMENT;
  accepted = [];
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/v1/guardian/refresh") {
        return Response.json({
          accessToken: "fresh",
          accessTokenExpiresAt: fromNow(HOUR_MS),
        });
      }
      if (req.headers.get("authorization") !== "Bearer fresh") {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      accepted.push(pathname);
      return Response.json({ rolledBack: { db: [], workspace: [] } });
    },
  });
  saveGuardianToken(ASSISTANT_ID, {
    guardianPrincipalId: "principal",
    accessToken: "expired",
    accessTokenExpiresAt: fromNow(-HOUR_MS),
    refreshToken: "refresh",
    refreshTokenExpiresAt: fromNow(HOUR_MS),
    refreshAfter: fromNow(-HOUR_MS),
    isNew: false,
    deviceId: "device",
    leasedAt: fromNow(-HOUR_MS),
  });
});

afterEach(() => {
  server.stop(true);
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
  rmSync(tempHome, { recursive: true, force: true });
});

describe("upgrade lifecycle calls with an expired stored token", () => {
  const url = () => `http://127.0.0.1:${server.port}`;

  test("broadcast is accepted", async () => {
    await broadcastUpgradeEvent(url(), ASSISTANT_ID, { type: "starting" });
    expect(accepted).toEqual(["/v1/admin/upgrade-broadcast"]);
  });

  test("workspace commit is accepted", async () => {
    await commitWorkspaceViaGateway(url(), ASSISTANT_ID, "message");
    expect(accepted).toEqual(["/v1/admin/workspace-commit"]);
  });

  test("migration rollback is accepted", async () => {
    await rollbackMigrations(url(), ASSISTANT_ID, 1);
    expect(accepted).toEqual(["/v1/admin/rollback-migrations"]);
  });

  test("a health check without a usable token says why it was refused", async () => {
    const health = await checkHealth(url());
    expect(health.status).toBe("error (401)");
    expect(health.detail).toContain("guardian token");
  });
});

/**
 * A caller that reaches the gateway over 127.0.0.1 needs a valid token like
 * any other. A web page in the user's browser and a remote request relayed by
 * a same-host tunnel both have a loopback TCP peer, so these requests go over
 * a real loopback socket rather than a stubbed peer address.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import "./test-preload.js";

import { CURRENT_POLICY_EPOCH } from "../auth/policy.js";
import { initSigningKey, mintToken } from "../auth/token-service.js";
import type { ScopeProfile } from "../auth/types.js";
import { AuthRateLimiter } from "../auth-rate-limiter.js";
import { createRouter } from "../http/router.js";

const handler = () => Response.json({ ok: true });
const router = createRouter(
  [
    { path: "/edge", auth: "edge", handler },
    {
      path: "/edge-scoped",
      auth: "edge-scoped",
      scope: "settings.write",
      handler,
    },
    { path: "/edge-guardian", auth: "edge-guardian", handler },
  ],
  { authRateLimiter: new AuthRateLimiter() },
);

let server: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  initSigningKey(Buffer.from("test-signing-key-at-least-32-bytes-long"));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req, srv) =>
      (await router(req, new URL(req.url), () => "127.0.0.1", srv)) ??
      new Response(null, { status: 404 }),
  });
});

afterAll(() => server.stop(true));

const LOCAL_CALLERS: Array<[string, Record<string, string>]> = [
  ["no token", {}],
  ["malformed Authorization", { authorization: "Basic abc" }],
  ["invalid token", { authorization: "Bearer not-a-token" }],
  ["a web page in the browser", { origin: "https://example.com" }],
  [
    "a same-host tunnel",
    { host: "example.com", "x-forwarded-for": "203.0.113.9" },
  ],
];

function authorizedPost(path: string, scope_profile: ScopeProfile) {
  const token = mintToken({
    aud: "vellum-gateway",
    sub: "svc:gateway:self",
    scope_profile,
    policy_epoch: CURRENT_POLICY_EPOCH,
    ttlSeconds: 60,
  });
  return fetch(new URL(path, server.url), {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
}

describe("loopback callers must authenticate", () => {
  for (const path of ["/edge", "/edge-scoped", "/edge-guardian"]) {
    for (const [caller, headers] of LOCAL_CALLERS) {
      test(`${path} refuses ${caller}`, async () => {
        const res = await fetch(new URL(path, server.url), {
          method: "POST",
          headers,
        });
        expect(res.status).toBe(401);
      });
    }
  }

  test("a valid token is accepted", async () => {
    const edge = await authorizedPost("/edge", "gateway_service_v1");
    const scoped = await authorizedPost("/edge-scoped", "gateway_service_v1");
    expect([edge.status, scoped.status]).toEqual([200, 200]);
  });

  test("a valid token without the scope is refused", async () => {
    const res = await authorizedPost("/edge-scoped", "gateway_ingress_v1");
    expect(res.status).toBe(403);
  });

  test("a valid token that is not the guardian's is refused", async () => {
    const res = await authorizedPost("/edge-guardian", "gateway_service_v1");
    expect(res.status).toBe(403);
  });
});

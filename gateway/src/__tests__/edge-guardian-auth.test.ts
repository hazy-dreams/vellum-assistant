/**
 * Tests for the `requireEdgeGuardianAuth` middleware: the edge JWT is
 * validated, then its actor principal is matched against the bound vellum
 * guardian.
 */

import { beforeEach, describe, expect, mock, test } from "bun:test";

import "./test-preload.js";

// --- Mocks (set BEFORE importing the module under test) -------------------

let mockFindVellumGuardian = mock(
  async (): Promise<{ principalId: string } | null> => null,
);
mock.module("../auth/guardian-bootstrap.js", () => ({
  findVellumGuardian: () => mockFindVellumGuardian(),
}));

let mockValidateEdgeToken = mock(
  (
    _token: string,
  ):
    | { ok: true; claims: { sub: string; scope_profile: string } }
    | { ok: false; reason: string } => ({
    ok: false,
    reason: "noop",
  }),
);
mock.module("../auth/token-exchange.js", () => ({
  validateEdgeToken: (token: string) => mockValidateEdgeToken(token),
}));

const { AuthRateLimiter } = await import("../auth-rate-limiter.js");
const { createAuthMiddleware } = await import("../http/middleware/auth.js");

const GUARDIAN_PRINCIPAL = "actor-guardian-xyz";

function makeMiddleware() {
  const rl = new AuthRateLimiter();
  return createAuthMiddleware(rl, () => "1.2.3.4");
}

function makeReq(headers: Record<string, string> = {}): Request {
  return new Request("http://gateway.local/v1/contact-channels/abc/verify", {
    method: "POST",
    headers,
  });
}

beforeEach(() => {
  mockFindVellumGuardian = mock(async () => null);
  mockValidateEdgeToken = mock(() => ({ ok: false, reason: "noop" }));
});

describe("requireEdgeGuardianAuth", () => {
  test("returns 401 when Authorization header is absent", async () => {
    const { requireEdgeGuardianAuth } = makeMiddleware();
    const res = await requireEdgeGuardianAuth(makeReq());
    expect(res?.status).toBe(401);
    expect(mockValidateEdgeToken).not.toHaveBeenCalled();
    expect(mockFindVellumGuardian).not.toHaveBeenCalled();
  });

  test("returns 401 on an invalid bearer token", async () => {
    mockValidateEdgeToken = mock(() => ({ ok: false, reason: "expired" }));
    const { requireEdgeGuardianAuth } = makeMiddleware();
    const res = await requireEdgeGuardianAuth(
      makeReq({ authorization: "Bearer bad-jwt" }),
    );
    expect(res?.status).toBe(401);
    expect(mockFindVellumGuardian).not.toHaveBeenCalled();
  });

  test("returns 503 when findVellumGuardian throws (transient assistant DB outage)", async () => {
    mockValidateEdgeToken = mock(() => ({
      ok: true,
      claims: {
        sub: `actor:test-assistant:${GUARDIAN_PRINCIPAL}`,
        scope_profile: "actor_client_v1",
      },
    }));
    mockFindVellumGuardian = mock(async () => {
      throw new Error("assistant DB IPC failed");
    });
    const { requireEdgeGuardianAuth } = makeMiddleware();
    const res = await requireEdgeGuardianAuth(
      makeReq({ authorization: "Bearer fake-jwt" }),
    );
    expect(res?.status).toBe(503);
  });

  test("returns 403 for a non-actor principal", async () => {
    mockValidateEdgeToken = mock(() => ({
      ok: true,
      claims: {
        sub: "user:test-user",
        scope_profile: "actor_client_v1",
      },
    }));
    const { requireEdgeGuardianAuth } = makeMiddleware();
    const res = await requireEdgeGuardianAuth(
      makeReq({ authorization: "Bearer fake-jwt" }),
    );
    expect(res?.status).toBe(403);
    expect(mockFindVellumGuardian).not.toHaveBeenCalled();
  });

  test("returns 403 when actor principal does not match the bound guardian", async () => {
    mockValidateEdgeToken = mock(() => ({
      ok: true,
      claims: {
        sub: `actor:test-assistant:some-other-actor`,
        scope_profile: "actor_client_v1",
      },
    }));
    mockFindVellumGuardian = mock(async () => ({
      principalId: GUARDIAN_PRINCIPAL,
    }));
    const { requireEdgeGuardianAuth } = makeMiddleware();
    const res = await requireEdgeGuardianAuth(
      makeReq({ authorization: "Bearer fake-jwt" }),
    );
    expect(res?.status).toBe(403);
  });

  test("returns null (auth ok) when actor principal matches the bound guardian", async () => {
    mockValidateEdgeToken = mock(() => ({
      ok: true,
      claims: {
        sub: `actor:test-assistant:${GUARDIAN_PRINCIPAL}`,
        scope_profile: "actor_client_v1",
      },
    }));
    mockFindVellumGuardian = mock(async () => ({
      principalId: GUARDIAN_PRINCIPAL,
    }));
    const { requireEdgeGuardianAuth } = makeMiddleware();
    const res = await requireEdgeGuardianAuth(
      makeReq({ authorization: "Bearer fake-jwt" }),
    );
    expect(res).toBeNull();
  });
});

import { admitActorToken } from "../../auth/actor-token-revocation.js";
import { findVellumGuardian } from "../../auth/guardian-bootstrap.js";
import {
  isNarrowScopeProfile,
  resolveScopeProfile,
} from "../../auth/scopes.js";
import { parseSub } from "../../auth/subject.js";
import { validateEdgeToken } from "../../auth/token-exchange.js";
import type { Scope, TokenClaims } from "../../auth/types.js";
import type { AuthRateLimiter } from "../../auth-rate-limiter.js";
import { getLogger } from "../../logger.js";

const log = getLogger("auth");

type GetClientIp = () => string;

/**
 * Build edge-auth guard functions that share a rate limiter and IP resolver.
 *
 * The guards never consider where a request came from. A loopback peer is not
 * proof of a trusted caller: a web page in the user's browser and a remote
 * request relayed by a same-host tunnel both connect over 127.0.0.1.
 *
 *   - `requireEdgeAuth` — validates a JWT bearer token (aud=vellum-gateway).
 *   - `requireEdgeAuthWithScope` — same, plus a scope-profile check on the
 *     decoded JWT.
 *   - `requireEdgeGuardianAuth` — same, plus the authenticated principal must
 *     match the bound guardian.
 *
 * All three refuse a single-route grant (see `isSingleRouteGrant`): such a
 * grant is handed to code outside this install's trust boundary.
 */
export function createAuthMiddleware(
  authRateLimiter: AuthRateLimiter,
  getClientIp: GetClientIp,
) {
  /**
   * Validate a JWT bearer token (aud=vellum-gateway) for client-facing routes.
   */
  async function requireEdgeAuth(req: Request): Promise<Response | null> {
    const hasAuthHeader = hasAuthorizationHeader(req);
    const token = extractBearerToken(req);
    if (token) {
      return validateEdgeBearer(req, token);
    }
    if (hasAuthHeader) {
      return rejectMalformedAuthorization(req, "Edge auth");
    }
    return rejectMissingAuthorization(req, "Edge auth");
  }

  /**
   * Validate a JWT bearer token and check that its scope profile includes the
   * required scope.
   */
  async function requireEdgeAuthWithScope(
    req: Request,
    scope: Scope,
  ): Promise<Response | null> {
    const hasAuthHeader = hasAuthorizationHeader(req);
    const token = extractBearerToken(req);
    if (token) {
      return validateScopedEdgeBearer(req, token, scope);
    }
    if (hasAuthHeader) {
      return rejectMalformedAuthorization(req, "Scoped edge auth", { scope });
    }
    return rejectMissingAuthorization(req, "Scoped edge auth", { scope });
  }

  function validateEdgeBearer(req: Request, token: string): Response | null {
    const result = validateEdgeToken(token);
    if (!result.ok) {
      authRateLimiter.recordFailure(getClientIp());
      log.warn(
        { path: new URL(req.url).pathname, reason: result.reason },
        "Edge auth rejected: token validation failed",
      );
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    const contained = rejectSingleRouteGrant(req, result.claims, "Edge auth");
    if (contained) return contained;
    return rejectIfActorTokenRevoked(req, token, result.claims);
  }

  function validateScopedEdgeBearer(
    req: Request,
    token: string,
    scope: Scope,
  ): Response | null {
    const result = validateEdgeToken(token);
    if (!result.ok) {
      authRateLimiter.recordFailure(getClientIp());
      log.warn(
        { path: new URL(req.url).pathname, scope, reason: result.reason },
        "Scoped edge auth rejected: token validation failed",
      );
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    const contained = rejectSingleRouteGrant(
      req,
      result.claims,
      "Scoped edge auth",
      { scope },
    );
    if (contained) return contained;
    const revoked = rejectIfActorTokenRevoked(req, token, result.claims);
    if (revoked) return revoked;
    const scopes = resolveScopeProfile(result.claims.scope_profile);
    if (!scopes.has(scope)) {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }
    return null;
  }

  function rejectMissingAuthorization(
    req: Request,
    label: string,
    extra?: Record<string, unknown>,
  ): Response | null {
    authRateLimiter.recordFailure(getClientIp());
    log.warn(
      { path: new URL(req.url).pathname, ...extra },
      `${label} rejected: missing Authorization header`,
    );
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  function rejectMalformedAuthorization(
    req: Request,
    label: string,
    extra?: Record<string, unknown>,
  ): Response | null {
    authRateLimiter.recordFailure(getClientIp());
    log.warn(
      { path: new URL(req.url).pathname, ...extra },
      `${label} rejected: malformed Authorization header`,
    );
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  /**
   * Refuse a grant minted for one route. Edge auth speaks for its caller on
   * every route it guards, which such a grant may not do, so the refusal is
   * unconditional.
   */
  function rejectSingleRouteGrant(
    req: Request,
    claims: TokenClaims,
    label: string,
    extra?: Record<string, unknown>,
  ): Response | null {
    if (!isSingleRouteGrant(claims)) return null;
    authRateLimiter.recordFailure(getClientIp());
    log.warn(
      {
        path: new URL(req.url).pathname,
        scopeProfile: claims.scope_profile,
        ...extra,
      },
      `${label} rejected: grant is scoped to a single route`,
    );
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  /**
   * Run a validated edge token through actor-token admission: revoked records
   * get a 401, everything else continues (null) with the presenting device's
   * last-used activity stamped. Fail-open for non-actor and unrecorded tokens
   * (see admitActorToken).
   *
   * Admission runs here, before the scope and guardian-match checks that
   * callers apply afterwards, so "last used" means "presented a valid,
   * unrevoked credential" rather than "made a request we served". That is
   * deliberate: a device refused for insufficient scope is still demonstrably
   * active, and a guardian-mismatched device never appears in /v1/devices
   * anyway (it scopes to the local guardian principal).
   */
  function rejectIfActorTokenRevoked(
    req: Request,
    token: string,
    claims: TokenClaims,
  ): Response | null {
    if (!admitActorToken(token, claims)) {
      authRateLimiter.recordFailure(getClientIp());
      log.warn(
        { path: new URL(req.url).pathname },
        "Edge auth rejected: actor token revoked",
      );
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    return null;
  }

  /**
   * Validate a JWT bearer token, require an actor principal, and assert it
   * matches the bound vellum guardian.
   */
  async function requireEdgeGuardianAuth(
    req: Request,
  ): Promise<Response | null> {
    const token = extractBearerToken(req);
    if (!token) {
      authRateLimiter.recordFailure(getClientIp());
      log.warn(
        { path: new URL(req.url).pathname },
        "Guardian edge auth rejected: missing or malformed Authorization header",
      );
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    const result = validateEdgeToken(token);
    if (!result.ok) {
      authRateLimiter.recordFailure(getClientIp());
      log.warn(
        { path: new URL(req.url).pathname, reason: result.reason },
        "Guardian edge auth rejected: token validation failed",
      );
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    const contained = rejectSingleRouteGrant(
      req,
      result.claims,
      "Guardian edge auth",
    );
    if (contained) return contained;
    const revoked = rejectIfActorTokenRevoked(req, token, result.claims);
    if (revoked) return revoked;
    const parsed = parseSub(result.claims.sub);
    if (
      !parsed.ok ||
      parsed.principalType !== "actor" ||
      !parsed.actorPrincipalId
    ) {
      log.warn(
        { path: new URL(req.url).pathname },
        "Guardian edge auth rejected: caller is not an actor principal",
      );
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }
    let guardian: { principalId: string } | null;
    try {
      guardian = await findVellumGuardian();
    } catch (err) {
      log.error(
        { path: new URL(req.url).pathname, err },
        "Guardian edge auth: findVellumGuardian failed",
      );
      return Response.json({ error: "Service Unavailable" }, { status: 503 });
    }
    if (!guardian || guardian.principalId !== parsed.actorPrincipalId) {
      log.warn(
        { path: new URL(req.url).pathname },
        "Guardian edge auth rejected: caller is not the bound guardian",
      );
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }
    return null;
  }

  return {
    requireEdgeAuth,
    requireEdgeAuthWithScope,
    requireEdgeGuardianAuth,
  };
}

/**
 * Wrap a handler so that responses with specific status codes automatically
 * record an auth failure. Defaults to tracking 401 responses.
 *
 * Eliminates the repeated `if (res.status === 401) { ... }` boilerplate.
 */
export function wrapWithAuthFailureTracking(
  handler: (req: Request) => Promise<Response> | Response,
  authRateLimiter: AuthRateLimiter,
  getClientIp: GetClientIp,
  failureStatuses: readonly number[] = [401],
): (req: Request) => Promise<Response> {
  return async (req: Request): Promise<Response> => {
    const res = await handler(req);
    if (failureStatuses.includes(res.status)) {
      authRateLimiter.recordFailure(getClientIp());
    }
    return res;
  };
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

/** Conversation component of an OAuth passthrough grant's subject. */
const OAUTH_PROXY_SUBJECT_PREFIX = "oauth-proxy.";

/**
 * True when the claims name a grant minted for a single route rather than an
 * edge credential. A narrow scope profile is the gate, since edge auth speaks
 * for its caller on every route it guards; the subject shape is a second
 * signal, catching a proxy grant that carries some other profile.
 */
function isSingleRouteGrant(claims: TokenClaims): boolean {
  if (isNarrowScopeProfile(claims.scope_profile)) return true;
  const parsed = parseSub(claims.sub);
  return (
    parsed.ok &&
    parsed.principalType === "local" &&
    (parsed.conversationId ?? "").startsWith(OAUTH_PROXY_SUBJECT_PREFIX)
  );
}

/** Extract the raw token from a Bearer Authorization header, or null. */
function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.get("authorization");
  if (!authHeader || !authHeader.toLowerCase().startsWith("bearer ")) {
    return null;
  }
  return authHeader.slice(7);
}

function hasAuthorizationHeader(req: Request): boolean {
  return Boolean(req.headers.get("authorization")?.trim());
}

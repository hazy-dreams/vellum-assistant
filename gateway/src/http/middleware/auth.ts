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
import { readStoredPlatformUserId } from "../../platform-user-id.js";

const log = getLogger("auth");

type GetClientIp = () => string;

// ---------------------------------------------------------------------------
// Platform-managed auth bypass — DISABLE_HTTP_AUTH + IS_PLATFORM
// ---------------------------------------------------------------------------
//
// Both flags must be set together to disable JWT validation. DISABLE_HTTP_AUTH
// alone is insufficient — it closes the accidental misconfig case where the
// flag gets set on a non-platform deployment (e.g. a leaked dev env var on a
// public host). When the bypass IS active, the platform vembda sidecar is
// expected to forward `X-Vellum-User-Id`; the gateway cross-checks that
// against the bound platform user id. This means reaching the gateway
// sidecar's port directly (without going through vembda) still requires
// knowing the bound user id. The platform header alone is not a free-pass.

/** True when DISABLE_HTTP_AUTH=true. */
export function isHttpAuthDisabled(): boolean {
  return process.env.DISABLE_HTTP_AUTH?.trim().toLowerCase() === "true";
}

/** True when IS_PLATFORM is set (vembda-managed deployment). */
function isPlatformManaged(): boolean {
  const v = process.env.IS_PLATFORM?.trim();
  return v === "1" || v?.toLowerCase() === "true";
}

/**
 * True when the platform-managed auth bypass is in effect — both flags set.
 * Either alone leaves JWT validation in place.
 */
function isPlatformAuthBypassActive(): boolean {
  return isHttpAuthDisabled() && isPlatformManaged();
}

/**
 * Log auth bypass state at gateway startup. Call once after the logger is
 * initialized.
 */
export function logAuthBypassState(): void {
  if (!isHttpAuthDisabled()) {
    return;
  }
  if (isPlatformManaged()) {
    log.info(
      "DISABLE_HTTP_AUTH + IS_PLATFORM both set: JWT validation bypassed; " +
        "X-Vellum-User-Id is cross-checked against the bound platform user id",
    );
  } else {
    log.warn(
      "DISABLE_HTTP_AUTH is set but IS_PLATFORM is NOT — bypass is INACTIVE. " +
        "JWT validation runs as normal. Set IS_PLATFORM=true to opt into the " +
        "platform-managed auth model.",
    );
  }
}

/**
 * Build edge-auth guard functions that share a rate limiter and IP resolver.
 *
 * The guards never consider where a request came from. A loopback peer is not
 * proof of a trusted caller: a web page in the user's browser and a remote
 * request relayed by a same-host tunnel both connect over 127.0.0.1.
 *
 *   - `requireEdgeAuth` — validates a JWT bearer token (aud=vellum-gateway)
 *     OR (when bypass is active) cross-checks X-Vellum-User-Id against the
 *     bound platform user id.
 *   - `requireEdgeAuthWithScope` — same, plus a scope-profile check on the
 *     decoded JWT. Under the platform bypass, scope is enforced upstream by
 *     vembda; the gateway only verifies the cross-checked user id.
 *   - `requireEdgeGuardianAuth` — same pattern, additionally requires the
 *     authenticated principal to match the bound guardian.
 *
 * All three refuse a single-route grant (see `isSingleRouteGrant`): such a
 * grant is handed to code outside this install's trust boundary.
 */
export function createAuthMiddleware(
  authRateLimiter: AuthRateLimiter,
  getClientIp: GetClientIp,
) {
  /**
   * Cross-check `X-Vellum-User-Id` against the bound platform user id.
   * Used by all three guards under the platform-managed bypass. Returns
   * null on success, or a 4xx/5xx Response.
   */
  async function requirePlatformUserHeader(
    req: Request,
  ): Promise<Response | null> {
    const headerUserId = req.headers.get("x-vellum-user-id");
    if (!headerUserId) {
      log.warn(
        { path: new URL(req.url).pathname },
        "Edge auth rejected: missing X-Vellum-User-Id (platform bypass active)",
      );
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    let storedUserId: string | undefined;
    let unreachable = false;
    try {
      const result = await readStoredPlatformUserId();
      storedUserId = result.userId;
      unreachable = result.unreachable;
    } catch (err) {
      log.error(
        { path: new URL(req.url).pathname, err },
        "Edge auth: platform user id lookup failed",
      );
      return Response.json({ error: "Service Unavailable" }, { status: 503 });
    }
    if (unreachable) {
      log.warn(
        { path: new URL(req.url).pathname },
        "Edge auth: platform identity prerequisites unreachable",
      );
      return Response.json({ error: "Service Unavailable" }, { status: 503 });
    }
    if (!storedUserId) {
      log.warn(
        { path: new URL(req.url).pathname },
        "Edge auth rejected: no platform user id bound on this assistant",
      );
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }
    if (storedUserId !== headerUserId) {
      log.warn(
        { path: new URL(req.url).pathname },
        "Edge auth rejected: X-Vellum-User-Id does not match bound platform user id",
      );
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }
    return null;
  }

  /**
   * Validate a JWT bearer token (aud=vellum-gateway) for client-facing routes.
   */
  async function requireEdgeAuth(req: Request): Promise<Response | null> {
    if (isPlatformAuthBypassActive()) {
      return requirePlatformUserHeader(req);
    }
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
   * required scope. Under the platform bypass, scope is enforced upstream by
   * vembda — the gateway only confirms the user id.
   */
  async function requireEdgeAuthWithScope(
    req: Request,
    scope: Scope,
  ): Promise<Response | null> {
    if (isPlatformAuthBypassActive()) {
      return requirePlatformUserHeader(req);
    }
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

  /**
   * Assert that the caller is the assistant's bound vellum guardian.
   *
   * Two auth modes:
   *
   *   1. Platform-managed (DISABLE_HTTP_AUTH + IS_PLATFORM): caller's identity
   *      is asserted via X-Vellum-User-Id cross-checked against the bound
   *      platform user id.
   *   2. Default: validate the edge JWT, require an actor principal, assert it
   *      matches the bound guardian's principal id.
   */
  async function requireEdgeGuardianAuth(
    req: Request,
  ): Promise<Response | null> {
    if (isPlatformAuthBypassActive()) {
      return requirePlatformUserHeader(req);
    }
    return requireEdgeGuardianAuthByActorPrincipal(req);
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
   * Default path — validate JWT, require actor principal, assert it matches
   * the bound vellum guardian.
   */
  async function requireEdgeGuardianAuthByActorPrincipal(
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

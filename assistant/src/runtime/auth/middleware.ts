/**
 * JWT bearer auth middleware for the runtime HTTP server.
 *
 * Extracts `Authorization: Bearer <token>`, verifies the JWT, and
 * builds an AuthContext from the claims.
 *
 * Accepts two JWT audiences:
 *   - `vellum-daemon` — primary audience, used by the gateway's runtime
 *     proxy after token exchange.
 *   - `vellum-gateway` — fallback audience, used by direct local clients
 *     (e.g., the macOS app's SettingsStore) that hold a guardian-issued
 *     JWT but call daemon endpoints directly without routing through the
 *     gateway's runtime proxy. Both daemon and gateway share the same
 *     HMAC signing key (~/.vellum/protected/actor-token-signing-key),
 *     so the signature is valid regardless of audience.
 *
 * Replaces both the legacy bearer shared-secret check and the
 * actor-token HMAC middleware with a single JWT verification path.
 */

import { getLogger } from "../../util/logger.js";
import { extractBearerToken } from "../middleware/auth.js";
import { buildAuthContext } from "./context.js";
import { verifyToken } from "./token-service.js";
import type { AuthContext } from "./types.js";

const log = getLogger("auth-middleware");

// ---------------------------------------------------------------------------
// Result type
// ---------------------------------------------------------------------------

export type AuthenticateResult =
  | { ok: true; context: AuthContext }
  | { ok: false; response: Response };

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Authenticate an incoming HTTP request via JWT bearer token.
 *
 * Returns an AuthContext on success, or an error Response on failure.
 * The caller should return the error Response directly to the client.
 */
export function authenticateRequest(req: Request): AuthenticateResult {
  const rawToken = extractBearerToken(req);
  if (!rawToken) {
    log.warn(
      { reason: "missing_token", path: new URL(req.url).pathname },
      "Auth denied: missing Authorization header",
    );
    return {
      ok: false,
      response: Response.json(
        {
          error: {
            code: "UNAUTHORIZED",
            message: "Missing Authorization header",
          },
        },
        { status: 401 },
      ),
    };
  }

  const path = new URL(req.url).pathname;

  // Verify the JWT — prefer vellum-daemon audience (gateway-proxied requests
  // and daemon-minted tokens), but also accept vellum-gateway audience for
  // direct local clients (macOS SettingsStore) that hold a guardian-issued JWT
  // and call daemon endpoints without routing through the gateway runtime proxy.
  let verifyResult = verifyToken(rawToken, "vellum-daemon");
  if (
    !verifyResult.ok &&
    verifyResult.reason?.startsWith("audience_mismatch")
  ) {
    verifyResult = verifyToken(rawToken, "vellum-gateway");
    // Normalize gateway-audience claims to daemon context so that
    // buildAuthContext applies the same assistantId normalization
    // (aud=vellum-daemon → assistantId='self') that gateway-exchanged
    // tokens receive. Without this rewrite, the external assistant ID
    // from the guardian-issued JWT would leak into daemon-internal
    // scoping (storage keys, routing), violating the invariant
    // documented in context.ts:30-33.
    if (verifyResult.ok) {
      verifyResult = {
        ok: true,
        claims: { ...verifyResult.claims, aud: "vellum-daemon" },
      };
    }
  }
  if (!verifyResult.ok) {
    // Stale policy epoch gets a specific error code so clients can refresh
    if (verifyResult.reason === "stale_policy_epoch") {
      log.warn(
        { reason: "stale_policy_epoch", path },
        "Auth denied: stale policy epoch",
      );
      return {
        ok: false,
        response: Response.json(
          {
            error: {
              code: "refresh_required",
              message: "Token policy epoch is stale; refresh required",
            },
          },
          { status: 401 },
        ),
      };
    }

    log.warn(
      { reason: verifyResult.reason, path },
      "Auth denied: JWT verification failed",
    );
    return {
      ok: false,
      response: Response.json(
        {
          error: {
            code: "UNAUTHORIZED",
            message: `Invalid token: ${verifyResult.reason}`,
          },
        },
        { status: 401 },
      ),
    };
  }

  // Build normalized AuthContext from verified claims
  const contextResult = buildAuthContext(verifyResult.claims);
  if (!contextResult.ok) {
    log.warn(
      { reason: contextResult.reason, path, sub: verifyResult.claims.sub },
      "Auth denied: invalid JWT claims",
    );
    return {
      ok: false,
      response: Response.json(
        {
          error: {
            code: "UNAUTHORIZED",
            message: `Invalid token claims: ${contextResult.reason}`,
          },
        },
        { status: 401 },
      ),
    };
  }

  return { ok: true, context: contextResult.context };
}

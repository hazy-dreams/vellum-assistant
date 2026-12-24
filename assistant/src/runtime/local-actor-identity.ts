/**
 * Deterministic local actor identity for local connections.
 *
 * Local connections come from the native app via local HTTP sessions.
 * No actor token is sent over the connection; instead, the daemon assigns a
 * deterministic local actor identity server-side by looking up the vellum
 * channel guardian binding — the same gateway-owned binding
 * `resolveLocalPrincipalTrustContext` maps trust from.
 */

import {
  getGuardianDelivery,
  getGuardianDeliveryFresh,
  guardianForChannel,
  peekCachedGuardianDelivery,
} from "../contacts/guardian-delivery-reader.js";
import { getLogger } from "../util/logger.js";
import { DAEMON_INTERNAL_ASSISTANT_ID } from "./assistant-scope.js";
import { CURRENT_POLICY_EPOCH } from "./auth/policy.js";
import { resolveScopeProfile } from "./auth/scopes.js";
import type { AuthContext } from "./auth/types.js";

const log = getLogger("local-actor-identity");

/**
 * Build a synthetic AuthContext for a local session.
 *
 * Local connections are pre-authenticated via the daemon's file-system
 * permission model. This produces the same AuthContext shape that HTTP
 * routes receive from JWT verification, keeping downstream code
 * transport-agnostic.
 */
export function buildLocalAuthContext(conversationId: string): AuthContext {
  return {
    subject: `local:self:${conversationId}`,
    principalType: "local",
    assistantId: DAEMON_INTERNAL_ASSISTANT_ID,
    conversationId,
    scopeProfile: "local_v1",
    scopes: resolveScopeProfile("local_v1"),
    policyEpoch: CURRENT_POLICY_EPOCH,
  };
}

/**
 * Resolve the local vellum guardian's principalId from the gateway.
 *
 * The gateway owns guardian binding; this reads it through the cached
 * `getGuardianDelivery` reader (PR-3 TTL + single-flight) so hot paths don't
 * storm the IPC.
 *
 * Returns `undefined` when no vellum guardian binding exists (e.g. fresh
 * install before bootstrap, or the gateway is unreachable). Callers should
 * treat that case as "not yet available" and proceed without a principalId.
 *
 * `forceRefresh` bypasses the reader's TTL cache. A successful read that finds
 * no binding is itself cached, and gateway-side binding writes do not
 * invalidate the daemon's cache, so a caller that polls for a binding it
 * expects to appear (a watch session's actor lookup) must force the read or it
 * re-reads the same empty answer until the TTL lapses.
 */
export async function findLocalGuardianPrincipalId(options?: {
  forceRefresh?: boolean;
}): Promise<string | undefined> {
  const list = options?.forceRefresh
    ? await getGuardianDeliveryFresh({ channelTypes: ["vellum"] })
    : await getGuardianDelivery({ channelTypes: ["vellum"] });
  if (!list) {
    return undefined;
  }
  return guardianForChannel(list, "vellum")?.principalId ?? undefined;
}

/**
 * Resolve a decidable guardian principal for guardian-request
 * creation: the channel binding's principal when present, else the vellum
 * anchor principal (the adopt/repair path for guardian rows that carry no
 * principal). A falsy binding principal (`null` or `""`) is unresolved by
 * contract — decisionable requests must never be created with an empty
 * principal, so callers fail closed on `undefined`.
 */
export async function resolveDecidableGuardianPrincipalId(
  bindingPrincipalId: string | null,
): Promise<string | undefined> {
  return bindingPrincipalId || (await findLocalGuardianPrincipalId());
}

/**
 * Eagerly warm the gateway guardian-delivery cache for the vellum channel.
 *
 * The CLI IPC server resolves a direct caller's actor principal synchronously
 * via {@link findLocalGuardianPrincipalIdFromStore}, which reads only the
 * IO-free cache snapshot. On a cold cache (before any async
 * `getGuardianDelivery` has run) it returns undefined, so the first CLI calls
 * would carry no actor principal.
 *
 * Called during daemon startup (after the gateway IPC is reachable) so the
 * cache is populated before callers arrive. Best-effort: a cold gateway
 * leaves the cache empty (failures aren't cached), and the async hot paths
 * warm it on their next read.
 */
export async function warmLocalGuardianPrincipalCache(): Promise<void> {
  await findLocalGuardianPrincipalId();
}

/**
 * Synchronous read of the vellum guardian's principalId for paths that cannot
 * await {@link findLocalGuardianPrincipalId} — namely the CLI IPC server's
 * header injection.
 *
 * Reads the same gateway-owned binding as the async path via a sync, IO-free
 * snapshot of the guardian-delivery cache. Returns `undefined` on a cold or
 * expired cache (there is no fallback fetch).
 */
export function findLocalGuardianPrincipalIdFromStore(): string | undefined {
  const cached = peekCachedGuardianDelivery({ channelTypes: ["vellum"] });
  if (!cached) {
    return undefined;
  }
  return guardianForChannel(cached, "vellum")?.principalId ?? undefined;
}

/**
 * Build an AuthContext for a local connection.
 *
 * Produces the same AuthContext shape that HTTP routes receive from JWT
 * verification, using the `local_v1` scope profile. The `actorPrincipalId`
 * is populated from the vellum guardian binding when available, enabling
 * downstream code to resolve guardian context using the same
 * `authContext.actorPrincipalId` path as HTTP sessions.
 */
export async function resolveLocalAuthContext(
  conversationId: string,
): Promise<AuthContext> {
  const authContext = buildLocalAuthContext(conversationId);

  const guardianPrincipalId = await findLocalGuardianPrincipalId();
  if (guardianPrincipalId) {
    return { ...authContext, actorPrincipalId: guardianPrincipalId };
  }

  log.warn(
    "No vellum guardian binding found — gateway may not have started yet; returning without actorPrincipalId",
  );
  return authContext;
}

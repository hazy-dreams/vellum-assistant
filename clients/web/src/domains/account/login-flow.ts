import { resolveNavigation } from "@/lib/navigation/navigation-resolver";
import { buildNavigationState } from "@/lib/navigation/build-state";
import { routes } from "@/utils/routes";

export const PROVIDER_ID = "workos";
export const PROVIDER_CALLBACK_URL = routes.account.providerCallback;
export type AuthCallbackIntent = "login" | "signup";

const AUTH_INTENT_QUERY_PARAM = "authIntent";

export function buildProviderCallbackUrl(
  returnTo: string | null,
  options: { authIntent?: AuthCallbackIntent } = {},
): string {
  const params = new URLSearchParams();
  if (returnTo) {
    params.set("returnTo", returnTo);
  }
  if (options.authIntent) {
    params.set(AUTH_INTENT_QUERY_PARAM, options.authIntent);
  }
  const qs = params.toString();
  if (!qs) {
    return PROVIDER_CALLBACK_URL;
  }
  return `${PROVIDER_CALLBACK_URL}?${qs}`;
}

export function readAuthCallbackIntent(
  searchParams: URLSearchParams,
): AuthCallbackIntent {
  return searchParams.get(AUTH_INTENT_QUERY_PARAM) === "signup"
    ? "signup"
    : "login";
}

export function requiresFullPageNavigation(destination: string): boolean {
  return (
    destination.startsWith("http") ||
    destination.startsWith("/accounts/") ||
    destination.startsWith("/v1/") ||
    destination.startsWith("/_allauth/") ||
    // The bring-your-agent import funnel is a marketing page served by the
    // platform Next.js app, not this SPA — client-side navigation would miss.
    destination.startsWith("/import")
  );
}

/**
 * Does landing on `destination` need a live platform session, or is a local
 * gateway identity enough?
 *
 * Two families need one: anything the platform serves rather than this SPA
 * (the Django account routes, the API, the marketing import funnel and any
 * vellum.ai URL), and `/account`, which reports a signed-in state for an
 * account that is not there on a gateway-only identity. Everything else is
 * daemon-served and works on a local session.
 */
export function requiresPlatformSession(destination: string): boolean {
  if (requiresFullPageNavigation(destination)) {
    return true;
  }
  const path = destination.split(/[?#]/)[0] ?? destination;
  return (
    path === routes.account.root || path.startsWith(`${routes.account.root}/`)
  );
}

export function resolvePostLoginDestination(
  returnTo: string | null,
  fallback: string,
): {
  destination: string;
  requiresFullPageNavigation: boolean;
} {
  return resolvePostAuthDestination({
    returnTo,
    fallback,
    authIntent: "login",
  });
}

export function resolvePostAuthDestination({
  returnTo,
  fallback,
  authIntent,
}: {
  returnTo: string | null;
  fallback: string;
  authIntent: AuthCallbackIntent;
}): {
  destination: string;
  requiresFullPageNavigation: boolean;
} {
  const decision = resolveNavigation(buildNavigationState(), {
    kind: "post-auth",
    authIntent,
    returnTo,
    fallback,
  });
  const destination = decision.action === "redirect" ? decision.to : fallback;
  return {
    destination,
    requiresFullPageNavigation: requiresFullPageNavigation(destination),
  };
}

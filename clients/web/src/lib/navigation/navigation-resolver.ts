import type { PlatformSessionStatus } from "@/stores/session-status";
import { sanitizeReturnTo } from "@/domains/account/return-to";
import { isNewAssistantFunnel } from "@/domains/onboarding/onboarding-destination";
import { routes } from "@/utils/routes";

// ---------------------------------------------------------------------------
// State — every variable that can influence a routing decision
// ---------------------------------------------------------------------------

export interface NavigationState {
  isLocalClient: boolean;
  isPlatformDisabled: boolean;
  isRemoteGateway: boolean;
  remoteGatewayPublicPathPrefix: string;
  isGatewayAuth: boolean;
  hasAssistants: boolean;
  sessionSettled: boolean;
  isAuthenticated: boolean;
  platformSession: PlatformSessionStatus;
  tosAccepted: boolean;
  privacyConsent: boolean;
  analyticsConsentCurrent: boolean;
  diagnosticsConsentCurrent: boolean;
  /**
   * Whether the consent flags above reflect a completed session sync (or an
   * explicit acceptance). They boot `false`, so acting on them before
   * hydration would misread an established user as un-onboarded.
   */
  consentHydrated: boolean;
  /**
   * Whether `consentHydrated` above was forced by the auth middleware after its
   * hydration wait timed out. The consent flags then still read their boot
   * `false`, so a gate that treats them as a settled "not consented" would
   * evict a consented user. Absent on every other caller — only the middleware
   * can know its own wait ran out.
   */
  consentHydrationTimedOut?: boolean;
  /** Whether the resolved assistants list reflects at least one authoritative load. */
  assistantsHydrated: boolean;
  /**
   * Whether the user owns ANY assistant past first-run onboarding, i.e. is a
   * returning user. The right question for post-auth and the onboarding
   * intercept, where the assistant they will land in is not yet known.
   */
  userHasOnboardedAssistant: boolean;
  /**
   * Whether the SELECTED assistant is past first-run onboarding. False when
   * nothing is selected. The right question for the privacy funnel, which is
   * always about one assistant.
   */
  selectedAssistantOnboarded: boolean;
}

// ---------------------------------------------------------------------------
// Query — what the caller wants to know
// ---------------------------------------------------------------------------

export type NavigationQuery =
  | { kind: "route-guard"; pathname: string }
  | { kind: "onboarding-intercept"; intendedDestination: string }
  | { kind: "hatch-gate" }
  | {
      kind: "post-auth";
      authIntent: "login" | "signup";
      returnTo: string | null;
      fallback: string;
    }
  | { kind: "post-retire" };

// ---------------------------------------------------------------------------
// Decision — what the caller should do
// ---------------------------------------------------------------------------

export type NavigationDecision =
  | { action: "allow" }
  | { action: "redirect"; to: string }
  /**
   * State the decision depends on has not settled yet.
   *
   * `waitFor` names the signal when it is one the caller has to block on
   * beyond the session itself, so a caller that can await it (the auth
   * middleware) awaits exactly that signal instead of guessing from the
   * surrounding state — guessing wrong re-resolves on unchanged state and
   * spins.
   */
  | { action: "wait"; waitFor?: "platform-session" };

// ---------------------------------------------------------------------------
// Shared predicates & helpers
// ---------------------------------------------------------------------------

function hasCompletedOnboarding(state: NavigationState): boolean {
  return state.tosAccepted && state.privacyConsent;
}

/**
 * Onboarding is complete AND every consent toggle is for the current version.
 * A stale toggle means the user must re-review the terms even though they
 * already finished onboarding.
 */
function consentIsCurrent(state: NavigationState): boolean {
  return (
    hasCompletedOnboarding(state) &&
    state.analyticsConsentCurrent &&
    state.diagnosticsConsentCurrent
  );
}

const ONBOARDING_PREFIX = `${routes.assistant}/onboarding`;

const LOCAL_ONLY_ONBOARDING_PATHS: Set<string> = new Set([
  routes.onboarding.hosting,
  routes.onboarding.apiKey,
]);

const LOCAL_ONLY_STANDALONE_PATHS: Set<string> = new Set([routes.welcome]);

function isOnboardingPath(pathname: string): boolean {
  return (
    pathname.startsWith(`${ONBOARDING_PREFIX}/`) ||
    pathname === ONBOARDING_PREFIX
  );
}

function onboardingEntrypoint(isLocalClient: boolean): string {
  return isLocalClient ? routes.welcome : routes.onboarding.privacy;
}

/**
 * The onboarding entries that provision an assistant: the research onboarding
 * and the foreground hatching screen. Both are consent-gated.
 */
const PROVISIONING_FUNNEL_PATHS: Set<string> = new Set([
  routes.onboarding.hatching,
  routes.onboarding.research,
]);

function extractPathname(destination: string): string {
  if (
    destination.startsWith("http://") ||
    destination.startsWith("https://") ||
    destination.startsWith("//")
  ) {
    try {
      return new URL(destination, "http://placeholder.invalid").pathname;
    } catch {
      return destination;
    }
  }
  return destination;
}

// ---------------------------------------------------------------------------
// Login return-to
// ---------------------------------------------------------------------------

export function resolveLoginReturnTo(
  state: NavigationState,
  fromPath: string,
): string {
  if (fromPath === routes.welcome) {
    return state.hasAssistants
      ? routes.selectAssistant
      : routes.onboarding.hosting;
  }
  if (fromPath === routes.selectAssistant) {
    return `${fromPath}?fromLogin=1`;
  }
  return fromPath;
}

// ---------------------------------------------------------------------------
// Core resolver
// ---------------------------------------------------------------------------

export function resolveNavigation(
  state: NavigationState,
  query: NavigationQuery,
): NavigationDecision {
  switch (query.kind) {
    case "route-guard":
      return resolveRouteGuard(state, query.pathname);
    case "onboarding-intercept":
      return resolveOnboardingIntercept(state, query.intendedDestination);
    case "hatch-gate":
      return resolveHatchGate(state);
    case "post-auth":
      return resolvePostAuth(
        state,
        query.authIntent,
        query.returnTo,
        query.fallback,
      );
    case "post-retire":
      return resolvePostRetire(state);
  }
}

// ---------------------------------------------------------------------------
// Route guard — pipeline of steps
// ---------------------------------------------------------------------------
//
// Each step returns a NavigationDecision to short-circuit, or null to
// pass through to the next step. The pipeline terminates with "allow".
//
// Conceptual layers:
//   1. Readiness          — is the session ready?
//   2. Bypass             — gateway auth skips everything else
//   3. Identity           — is the user authenticated?
//   4. Mode boundary      — is this path valid for the user's mode?
//   5. Setup exemptions   — onboarding/consent paths are always reachable
//   6. Assistant required  — user needs at least one assistant
//   7. Consent required   — platform users must accept TOS

type RouteGuardStep = (
  state: NavigationState,
  path: string,
  pathnameWithSearch: string,
) => NavigationDecision | null;

const ROUTE_GUARD_PIPELINE: RouteGuardStep[] = [
  waitForSession,
  allowGatewayAuth,
  requireRemoteGatewayPairing,
  requireAuth,
  enforceModeBoundary,
  allowSetupRoutes,
  requireAssistant,
  requireConsent,
];

function resolveRouteGuard(
  state: NavigationState,
  pathnameWithSearch: string,
): NavigationDecision {
  const qIdx = pathnameWithSearch.indexOf("?");
  const path =
    qIdx >= 0 ? pathnameWithSearch.slice(0, qIdx) : pathnameWithSearch;

  for (const step of ROUTE_GUARD_PIPELINE) {
    const decision = step(state, path, pathnameWithSearch);
    if (decision) {
      return decision;
    }
  }
  return { action: "allow" };
}

function waitForSession(state: NavigationState): NavigationDecision | null {
  return state.sessionSettled ? null : { action: "wait" };
}

/** A gateway session answers for itself, so it skips the rest of the pipeline. */
function allowGatewayAuth(state: NavigationState): NavigationDecision | null {
  return state.isGatewayAuth ? { action: "allow" } : null;
}

function stripRemoteGatewayPublicPathPrefix(
  state: NavigationState,
  pathnameWithSearch: string,
): string {
  const prefix = state.remoteGatewayPublicPathPrefix;
  if (!state.isRemoteGateway || !prefix) {
    return pathnameWithSearch;
  }
  if (pathnameWithSearch === prefix) {
    return routes.assistant;
  }
  if (pathnameWithSearch.startsWith(`${prefix}/`)) {
    return pathnameWithSearch.slice(prefix.length);
  }
  return pathnameWithSearch;
}

function requireRemoteGatewayPairing(
  state: NavigationState,
  _path: string,
  pathnameWithSearch: string,
): NavigationDecision | null {
  if (!state.isRemoteGateway || state.isAuthenticated) {
    return null;
  }

  const returnTo = stripRemoteGatewayPublicPathPrefix(
    state,
    pathnameWithSearch,
  );
  return {
    action: "redirect",
    to: `${routes.remotePair}?returnTo=${encodeURIComponent(returnTo)}`,
  };
}

/**
 * The local-mode chooser, decided the same way for an unauthenticated visit
 * (`requireAuth`) and an authenticated one (`enforceModeBoundary`): an empty
 * lockfile has nothing to choose from, so the visit funnels to hosting.
 *
 * Deciding either way is what keeps the local chooser short-circuiting ahead of
 * the assistant and consent gates: it is itself an onboarding surface,
 * reachable before there is a platform session to gate on.
 */
function localChooserDecision(state: NavigationState): NavigationDecision {
  if (!state.hasAssistants) {
    return { action: "redirect", to: routes.onboarding.hosting };
  }
  return { action: "allow" };
}

function requireAuth(
  state: NavigationState,
  path: string,
  pathnameWithSearch: string,
): NavigationDecision | null {
  if (state.isAuthenticated) {
    return null;
  }

  if (
    state.isLocalClient &&
    (isOnboardingPath(path) ||
      LOCAL_ONLY_STANDALONE_PATHS.has(path) ||
      path === routes.selectAssistant)
  ) {
    if (path === routes.selectAssistant) {
      return localChooserDecision(state);
    }
    return { action: "allow" };
  }
  if (state.isLocalClient && !state.hasAssistants) {
    return { action: "redirect", to: routes.welcome };
  }
  if (state.isLocalClient) {
    return { action: "redirect", to: routes.selectAssistant };
  }
  return {
    action: "redirect",
    to: `${routes.account.login}?returnTo=${encodeURIComponent(pathnameWithSearch)}`,
  };
}

function enforceModeBoundary(
  state: NavigationState,
  path: string,
): NavigationDecision | null {
  // The chooser is reachable in every mode: local clients keep their
  // lockfile-driven picker, and the platform build hosts the hub chooser. The
  // non-local case falls through rather than allowing, so `requireConsent`
  // below still binds on this route; `requireAssistant` exempts it on purpose
  if (path === routes.selectAssistant) {
    return state.isLocalClient ? localChooserDecision(state) : null;
  }

  if (LOCAL_ONLY_STANDALONE_PATHS.has(path)) {
    if (!state.isLocalClient) {
      return { action: "redirect", to: routes.assistant };
    }
    return { action: "allow" };
  }

  if (LOCAL_ONLY_ONBOARDING_PATHS.has(path) && !state.isLocalClient) {
    return { action: "redirect", to: routes.assistant };
  }

  return null;
}

function allowSetupRoutes(
  state: NavigationState,
  path: string,
  pathnameWithSearch: string,
): NavigationDecision | null {
  if (path === routes.reviewTerms) {
    return { action: "allow" };
  }

  if (!isOnboardingPath(path)) {
    return null;
  }

  // The selected assistant is past first run, so this privacy visit is a
  // replay rather than its onboarding. Research stays reachable on demand;
  // only the automatic privacy entry is bounced.
  //
  // The marker is the walk's INTENT: provisioning a new assistant is first-run
  // for that assistant no matter how established the selected one is.
  if (
    path === routes.onboarding.privacy &&
    state.selectedAssistantOnboarded &&
    !isNewAssistantFunnel(searchParamsOf(pathnameWithSearch))
  ) {
    return { action: "redirect", to: routes.assistant };
  }

  return enforceFunnelConsent(state, path);
}

/**
 * Consent for the two provisioning funnel entries, which `requireConsent` never
 * reaches — every onboarding path is allowed before it runs. It decides every
 * onboarding path outright: anything that is not a funnel entry is plainly
 * allowed.
 *
 * The hatching entry is reached from in-app navigation, so it decides on the
 * flags in hand and leaves stale-toggle review to the screen's own
 * `hatch-gate`. The research entry can be a cold deep link, so it also waits
 * for the flags to hydrate.
 */
function enforceFunnelConsent(
  state: NavigationState,
  path: string,
): NavigationDecision {
  if (!PROVISIONING_FUNNEL_PATHS.has(path)) {
    return { action: "allow" };
  }

  if (path === routes.onboarding.research) {
    // The consent flags are still at their boot defaults on a cold deep link,
    // and bouncing on them would send an already-consented user to privacy.
    // Local mode is excluded for the same reason as in `requireConsent`: its
    // consent either hydrates synchronously during session init or never does,
    // so waiting would hang navigation.
    if (!state.isLocalClient && !state.consentHydrated) {
      return { action: "wait" };
    }
    // A hydration that never landed leaves those boot defaults behind a forced
    // `consentHydrated`, so the gates below would read a consented user as
    // un-onboarded and restart their funnel. Fail open to the entry's
    // unconditional contract instead; a hydrated read still gates.
    if (state.consentHydrationTimedOut) {
      return { action: "allow" };
    }
  }

  if (!hasCompletedOnboarding(state)) {
    return {
      action: "redirect",
      to: onboardingEntrypoint(state.isLocalClient),
    };
  }

  return { action: "allow" };
}

function requireAssistant(
  state: NavigationState,
  path: string,
  pathnameWithSearch: string,
): NavigationDecision | null {
  if (state.hasAssistants) {
    return null;
  }

  // The hub chooser is the one screen that answers the empty state for an
  // account whose assistants are all self-hosted: remembered origins are
  // client-local, so they never reach `hasAssistants`, and a `?register=`
  // handoff arriving from a self-hosted origin would be lost on the funnel
  // bounce before the chooser could record it. `requireConsent` still runs.
  if (path === routes.selectAssistant) {
    return null;
  }

  if (state.isLocalClient) {
    if (state.platformSession === "unknown") {
      return { action: "wait", waitFor: "platform-session" };
    }
    if (state.platformSession === "present") {
      return { action: "redirect", to: routes.onboarding.hosting };
    }
    return { action: "redirect", to: routes.welcome };
  }

  // Platform boot populates the assistants list and the consent flags
  // asynchronously; both boot empty/false. Deciding before they hydrate would
  // read an established user as brand-new and funnel them into onboarding.
  // (Local mode is excluded above — its list is lockfile-driven.)
  if (!state.assistantsHydrated || !state.consentHydrated) {
    return { action: "wait" };
  }

  if (!hasCompletedOnboarding(state)) {
    return { action: "redirect", to: routes.onboarding.privacy };
  }
  // A stale toggle must be re-reviewed before provisioning an assistant.
  if (!consentIsCurrent(state)) {
    const returnTo = encodeURIComponent(pathnameWithSearch);
    return {
      action: "redirect",
      to: `${routes.reviewTerms}?returnTo=${returnTo}`,
    };
  }
  // A consented user with no assistant goes to the standard hatching screen.
  return { action: "redirect", to: routes.onboarding.hatching };
}

function requireConsent(
  state: NavigationState,
  _path: string,
  pathnameWithSearch: string,
): NavigationDecision | null {
  // Consent is a platform-account concern: only enforce it when there is a
  // live platform session to consent against. A disabled platform or an
  // absent/unknown session has no server consent record to gate on. Note this
  // is NOT gated on isLocalClient — a local-mode client with a platform session
  // still re-reviews stale terms.
  if (
    state.isPlatformDisabled ||
    state.platformSession !== "present" ||
    consentIsCurrent(state)
  ) {
    return null;
  }

  // The flags boot false and hydrate asynchronously — a redirect decided
  // before hydration would bounce a fully consented user to review-terms.
  // Local mode decides immediately: its platform-session paths that enforce
  // consent hydrate synchronously during session init, and the gateway-probe
  // path never hydrates, so waiting there would hang navigation.
  if (!state.consentHydrated && !state.isLocalClient) {
    return { action: "wait" };
  }

  const returnTo = encodeURIComponent(pathnameWithSearch);
  return {
    action: "redirect",
    to: `${routes.reviewTerms}?returnTo=${returnTo}`,
  };
}

// ---------------------------------------------------------------------------
// onboarding-intercept
// ---------------------------------------------------------------------------

function resolveOnboardingIntercept(
  state: NavigationState,
  intendedDestination: string,
): NavigationDecision {
  if (state.isLocalClient && state.hasAssistants) {
    return { action: "allow" };
  }
  if (hasCompletedOnboarding(state) || state.userHasOnboardedAssistant) {
    return { action: "allow" };
  }

  const path = extractPathname(intendedDestination);
  if (!path.startsWith(routes.assistant)) {
    return { action: "allow" };
  }
  if (path.startsWith(`${routes.assistant}/onboarding`)) {
    return { action: "allow" };
  }
  if (path === routes.reviewTerms) {
    return { action: "allow" };
  }

  return {
    action: "redirect",
    to: onboardingEntrypoint(state.isLocalClient),
  };
}

// ---------------------------------------------------------------------------
// hatch-gate
// ---------------------------------------------------------------------------

function resolveHatchGate(state: NavigationState): NavigationDecision {
  if (!state.sessionSettled) {
    return { action: "wait" };
  }
  if (!state.isAuthenticated && !state.isLocalClient) {
    return { action: "redirect", to: routes.account.login };
  }
  if (!hasCompletedOnboarding(state)) {
    return {
      action: "redirect",
      to: onboardingEntrypoint(state.isLocalClient),
    };
  }
  // A stale toggle must be re-reviewed before hatching, even via direct navigation.
  if (!state.isLocalClient && !consentIsCurrent(state)) {
    return { action: "redirect", to: routes.reviewTerms };
  }
  return { action: "allow" };
}

// ---------------------------------------------------------------------------
// post-auth
// ---------------------------------------------------------------------------

// The bring-your-agent import funnel (marketing /import page) replaces
// onboarding entirely: the imported agent's data IS the setup. A signup that
// started there must land back on /import; the funnel offers an explicit
// "skip import" path into onboarding instead. Other signup entry points
// (including plugin-attributed signups) keep the onboarding redirect.
const IMPORT_FUNNEL_PATH = "/import";

function isImportFunnelDestination(destination: string): boolean {
  return (
    destination === IMPORT_FUNNEL_PATH ||
    destination.startsWith(`${IMPORT_FUNNEL_PATH}?`) ||
    destination.startsWith(`${IMPORT_FUNNEL_PATH}/`)
  );
}

/** The query of a `pathname?search` string the guard was handed. */
function searchParamsOf(pathnameWithSearch: string): URLSearchParams {
  const qIdx = pathnameWithSearch.indexOf("?");
  return new URLSearchParams(
    qIdx >= 0 ? pathnameWithSearch.slice(qIdx + 1) : "",
  );
}

function isOnboardingResearchPath(destination: string): boolean {
  const path = extractPathname(destination);
  const qIdx = path.indexOf("?");
  const pathname = qIdx < 0 ? path : path.slice(0, qIdx);
  return (
    pathname === routes.onboarding.privacy ||
    pathname === routes.onboarding.research
  );
}

function resolvePostAuth(
  state: NavigationState,
  authIntent: "login" | "signup",
  returnTo: string | null,
  fallback: string,
): NavigationDecision {
  const destination = sanitizeReturnTo(returnTo, fallback);
  // The import funnel replaces onboarding: a signup that started on /import
  // lands back there instead of the consent screen.
  if (authIntent === "signup" && isImportFunnelDestination(destination)) {
    return { action: "redirect", to: destination };
  }

  // A returning user skips first-run privacy and research. A walk that is
  // provisioning a new assistant is real work rather than a re-run, so it
  // survives.
  if (state.userHasOnboardedAssistant) {
    const isReplay =
      isOnboardingResearchPath(destination) &&
      !isNewAssistantFunnel(searchParamsOf(destination));
    return { action: "redirect", to: isReplay ? fallback : destination };
  }

  return {
    action: "redirect",
    to: authIntent === "signup" ? routes.onboarding.privacy : destination,
  };
}

// ---------------------------------------------------------------------------
// post-retire
// ---------------------------------------------------------------------------

function resolvePostRetire(state: NavigationState): NavigationDecision {
  if (state.hasAssistants) {
    // Platform users land on /assistant post-retire; the chooser is an
    // explicit destination there, not the retire landing.
    return {
      action: "redirect",
      to: state.isLocalClient ? routes.selectAssistant : routes.assistant,
    };
  }
  if (!state.isLocalClient) {
    return { action: "redirect", to: routes.onboarding.privacy };
  }
  if (state.platformSession === "present") {
    return { action: "redirect", to: routes.onboarding.hosting };
  }
  return { action: "redirect", to: routes.welcome };
}

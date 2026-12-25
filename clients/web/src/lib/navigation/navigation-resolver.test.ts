import { describe, test, expect } from "bun:test";

import { NEW_ASSISTANT_PARAM } from "@/domains/onboarding/onboarding-destination";

import {
  resolveNavigation,
  resolveLoginReturnTo,
  type NavigationState,
  type NavigationDecision,
} from "./navigation-resolver";

const base: NavigationState = {
  isLocalClient: false,
  isPlatformDisabled: false,
  isRemoteGateway: false,
  remoteGatewayPublicPathPrefix: "",
  isGatewayAuth: false,
  hasAssistants: true,
  sessionSettled: true,
  isAuthenticated: true,
  platformSession: "present",
  tosAccepted: true,
  privacyConsent: true,
  analyticsConsentCurrent: true,
  diagnosticsConsentCurrent: true,
  // Hydrated by default so the cases below describe settled-state behavior;
  // the hydration-gating cases override these explicitly.
  consentHydrated: true,
  assistantsHydrated: true,
  userHasOnboardedAssistant: false,
  selectedAssistantOnboarded: false,
};

function s(overrides: Partial<NavigationState>): NavigationState {
  return { ...base, ...overrides };
}

const CHOOSER = "/assistant/select-assistant";
/** A platform account with nothing resolved: the chooser's empty state. */
const NO_ASSISTANTS: Partial<NavigationState> = {
  isLocalClient: false,
  hasAssistants: false,
};

const ALLOW: NavigationDecision = { action: "allow" };
const WAIT: NavigationDecision = { action: "wait" };
// The auth middleware awaits the probe only for a wait that names it, so the
// tag is part of the contract, not a label.
const WAIT_FOR_PLATFORM_SESSION: NavigationDecision = {
  action: "wait",
  waitFor: "platform-session",
};

describe("resolveNavigation", () => {
  // -----------------------------------------------------------------------
  // route-guard
  // -----------------------------------------------------------------------
  describe("route-guard", () => {
    const guard = (state: NavigationState, pathname = "/assistant") =>
      resolveNavigation(state, { kind: "route-guard", pathname });

    test("waits when session not settled", () => {
      expect(guard(s({ sessionSettled: false }))).toEqual(WAIT);
    });

    test("allows gateway auth regardless of auth status", () => {
      expect(guard(s({ isGatewayAuth: true, isAuthenticated: false }))).toEqual(
        ALLOW,
      );
    });

    // -- unauthenticated --------------------------------------------------

    test("redirects unauthenticated platform user to login", () => {
      expect(guard(s({ isAuthenticated: false }))).toEqual({
        action: "redirect",
        to: "/account/login?returnTo=%2Fassistant",
      });
    });

    test("preserves query string in returnTo", () => {
      const result = guard(
        s({ isAuthenticated: false }),
        "/assistant/identity?tab=1",
      );
      expect(result).toEqual({
        action: "redirect",
        to: "/account/login?returnTo=%2Fassistant%2Fidentity%3Ftab%3D1",
      });
    });

    test("redirects unauthenticated remote-gateway browsers to pairing", () => {
      const result = guard(
        s({
          isAuthenticated: false,
          isLocalClient: true,
          isRemoteGateway: true,
          hasAssistants: true,
        }),
        "/assistant/conversations/self?tab=latest",
      );

      expect(result).toEqual({
        action: "redirect",
        to: "/assistant/pair?returnTo=%2Fassistant%2Fconversations%2Fself%3Ftab%3Dlatest",
      });
    });

    test("strips remote-gateway public prefix from pairing returnTo", () => {
      const result = guard(
        s({
          isAuthenticated: false,
          isLocalClient: true,
          isRemoteGateway: true,
          remoteGatewayPublicPathPrefix: "/assistant-123",
          hasAssistants: true,
        }),
        "/assistant-123/assistant/conversations/self?tab=latest",
      );

      expect(result).toEqual({
        action: "redirect",
        to: "/assistant/pair?returnTo=%2Fassistant%2Fconversations%2Fself%3Ftab%3Dlatest",
      });
    });

    test("allows unauthenticated local-mode user on onboarding route", () => {
      expect(
        guard(
          s({
            isAuthenticated: false,
            isLocalClient: true,
            hasAssistants: false,
          }),
          "/assistant/welcome",
        ),
      ).toEqual(ALLOW);
    });

    test("allows unauthenticated local-mode user on select-assistant screen", () => {
      expect(
        guard(
          s({
            isAuthenticated: false,
            isLocalClient: true,
            hasAssistants: true,
          }),
          "/assistant/select-assistant",
        ),
      ).toEqual(ALLOW);
    });

    test("redirects unauthenticated local-mode user from select-assistant to hosting when no assistants", () => {
      expect(
        guard(
          s({
            isAuthenticated: false,
            isLocalClient: true,
            hasAssistants: false,
          }),
          "/assistant/select-assistant",
        ),
      ).toEqual({ action: "redirect", to: "/assistant/onboarding/hosting" });
    });

    test("redirects unauthenticated local-mode fresh user to welcome", () => {
      expect(
        guard(
          s({
            isAuthenticated: false,
            isLocalClient: true,
            hasAssistants: false,
          }),
        ),
      ).toEqual({ action: "redirect", to: "/assistant/welcome" });
    });

    test("redirects unauthenticated local-mode returning user (has assistants) to select-assistant", () => {
      expect(
        guard(
          s({
            isAuthenticated: false,
            isLocalClient: true,
            hasAssistants: true,
          }),
        ),
      ).toEqual({ action: "redirect", to: "/assistant/select-assistant" });
    });

    // -- authenticated, onboarding routes ---------------------------------

    test("allows authenticated user on onboarding route regardless of assistant count", () => {
      expect(guard(s({}), "/assistant/onboarding/privacy")).toEqual(ALLOW);
      expect(
        guard(s({ hasAssistants: false }), "/assistant/onboarding/privacy"),
      ).toEqual(ALLOW);
    });

    test("bounces first-run privacy when the selected assistant is onboarded", () => {
      expect(
        guard(
          s({ selectedAssistantOnboarded: true }),
          "/assistant/onboarding/privacy",
        ),
      ).toEqual({ action: "redirect", to: "/assistant" });
      expect(
        guard(
          s({ selectedAssistantOnboarded: true, hasAssistants: false }),
          "/assistant/onboarding/privacy?replay=1",
        ),
      ).toEqual({ action: "redirect", to: "/assistant" });
    });

    test("lets a new-assistant walk through privacy despite an onboarded selection", () => {
      expect(
        guard(
          s({ selectedAssistantOnboarded: true }),
          `/assistant/onboarding/privacy?hosting=local&${NEW_ASSISTANT_PARAM}=1`,
        ),
      ).toEqual(ALLOW);
      expect(
        guard(
          s({ selectedAssistantOnboarded: true }),
          `/assistant/onboarding/privacy?${NEW_ASSISTANT_PARAM}=1`,
        ),
      ).toEqual(ALLOW);
    });

    // The loop the exemption above exists for.
    test("without the marker the bounce lands a local client back on the chooser", () => {
      const state = s({
        isLocalClient: true,
        isAuthenticated: false,
        selectedAssistantOnboarded: true,
        hasAssistants: true,
      });
      expect(
        guard(
          { ...state, isAuthenticated: true },
          "/assistant/onboarding/privacy?hosting=local",
        ),
      ).toEqual({ action: "redirect", to: "/assistant" });
      expect(guard(state, "/assistant")).toEqual({
        action: "redirect",
        to: "/assistant/select-assistant",
      });
    });

    test("keeps research reachable on demand for an onboarded selection", () => {
      expect(
        guard(
          s({ selectedAssistantOnboarded: true }),
          "/assistant/onboarding/research",
        ),
      ).toEqual(ALLOW);
    });

    test("allows authenticated user on review-terms route", () => {
      expect(guard(s({}), "/assistant/review-terms")).toEqual(ALLOW);
    });

    test("query strings do not break onboarding path matching", () => {
      expect(
        guard(
          s({ hasAssistants: false }),
          "/assistant/onboarding/privacy?replay=1",
        ),
      ).toEqual(ALLOW);
      expect(
        guard(
          s({ hasAssistants: false, tosAccepted: true, privacyConsent: true }),
          "/assistant/onboarding/hatching?hosting=local",
        ),
      ).toEqual(ALLOW);
    });

    test("redirects authenticated user from select-assistant to hosting when no assistants", () => {
      expect(
        guard(
          s({ isLocalClient: true, hasAssistants: false }),
          "/assistant/select-assistant",
        ),
      ).toEqual({ action: "redirect", to: "/assistant/onboarding/hosting" });
    });

    test("redirects non-local user from local-only onboarding screen", () => {
      expect(guard(s({ isLocalClient: false }), "/assistant/welcome")).toEqual({
        action: "redirect",
        to: "/assistant",
      });
      expect(
        guard(s({ isLocalClient: false }), "/assistant/onboarding/hosting"),
      ).toEqual({ action: "redirect", to: "/assistant" });
      expect(
        guard(s({ isLocalClient: false }), "/assistant/onboarding/api-key"),
      ).toEqual({ action: "redirect", to: "/assistant" });
    });

    // The platform build hosts the hub chooser: the route admits a settled
    // authenticated user in every mode.
    test("allows a consented authenticated non-local user on select-assistant", () => {
      expect(guard(s({ isLocalClient: false }), CHOOSER)).toEqual(ALLOW);
    });

    // Opening the chooser to non-local clients does not lift the consent gate
    // that runs after the mode boundary: the route falls through to it like
    // every other platform surface.
    test("sends a stale-consent platform user off select-assistant to review-terms", () => {
      expect(
        guard(
          s({ isLocalClient: false, analyticsConsentCurrent: false }),
          CHOOSER,
        ),
      ).toEqual({
        action: "redirect",
        to: "/assistant/review-terms?returnTo=%2Fassistant%2Fselect-assistant",
      });
      expect(
        guard(
          s({
            isLocalClient: false,
            tosAccepted: false,
            privacyConsent: false,
          }),
          CHOOSER,
        ),
      ).toEqual({
        action: "redirect",
        to: "/assistant/review-terms?returnTo=%2Fassistant%2Fselect-assistant",
      });
    });

    // The chooser is exempt from the no-assistant funnel: an account whose
    // assistants are all self-hosted has none in `hasAssistants` (remembered
    // origins are client-local), and the funnel would also drop a `?register=`
    // handoff before the chooser could record it.
    test("keeps a zero-assistant platform user on select-assistant", () => {
      expect(guard(s(NO_ASSISTANTS), CHOOSER)).toEqual(ALLOW);
      // Nothing is held for the assistants list here: with no funnel to decide,
      // an unhydrated read has nothing to get wrong.
      expect(
        guard(s({ ...NO_ASSISTANTS, assistantsHydrated: false }), CHOOSER),
      ).toEqual(ALLOW);
    });

    // The exemption lifts the funnel only. Consent runs after it, so terms
    // still gate the chooser for a zero-assistant user.
    test("keeps consent binding on select-assistant with no assistants", () => {
      expect(
        guard(s({ ...NO_ASSISTANTS, analyticsConsentCurrent: false }), CHOOSER),
      ).toEqual({
        action: "redirect",
        to: "/assistant/review-terms?returnTo=%2Fassistant%2Fselect-assistant",
      });
      expect(
        guard(
          s({ ...NO_ASSISTANTS, tosAccepted: false, privacyConsent: false }),
          CHOOSER,
        ),
      ).toEqual({
        action: "redirect",
        to: "/assistant/review-terms?returnTo=%2Fassistant%2Fselect-assistant",
      });
      // Stale-looking flags that have not hydrated still wait rather than
      // bouncing a consented user off the chooser.
      expect(
        guard(
          s({
            ...NO_ASSISTANTS,
            analyticsConsentCurrent: false,
            consentHydrated: false,
          }),
          CHOOSER,
        ),
      ).toEqual(WAIT);
    });

    // The local chooser is an onboarding surface reachable before there is a
    // session to gate on, so it short-circuits ahead of the assistant and
    // consent gates that bind on the platform hub.
    test("keeps the local chooser open ahead of the consent gate", () => {
      expect(
        guard(
          s({
            isLocalClient: true,
            platformSession: "present",
            analyticsConsentCurrent: false,
          }),
          CHOOSER,
        ),
      ).toEqual(ALLOW);
    });

    test("sends an unauthenticated non-local select-assistant visit to login with returnTo", () => {
      expect(
        guard(s({ isLocalClient: false, isAuthenticated: false }), CHOOSER),
      ).toEqual({
        action: "redirect",
        to: "/account/login?returnTo=%2Fassistant%2Fselect-assistant",
      });
    });

    test("sends an unpaired remote-gateway chooser visit to pairing", () => {
      expect(
        guard(
          s({
            isLocalClient: true,
            isRemoteGateway: true,
            isAuthenticated: false,
          }),
          CHOOSER,
        ),
      ).toEqual({
        action: "redirect",
        to: "/assistant/pair?returnTo=%2Fassistant%2Fselect-assistant",
      });
    });

    test("allows a gateway-auth remote-gateway chooser visit", () => {
      expect(
        guard(
          s({
            isLocalClient: true,
            isRemoteGateway: true,
            isGatewayAuth: true,
          }),
          CHOOSER,
        ),
      ).toEqual(ALLOW);
    });

    test("allows non-local user on onboarding screens regardless of assistant count", () => {
      expect(
        guard(s({ isLocalClient: false }), "/assistant/onboarding/privacy"),
      ).toEqual(ALLOW);
      expect(
        guard(s({ isLocalClient: false }), "/assistant/onboarding/hatching"),
      ).toEqual(ALLOW);
      expect(
        guard(
          s({ isLocalClient: false, hasAssistants: false }),
          "/assistant/onboarding/privacy",
        ),
      ).toEqual(ALLOW);
    });

    test("redirects user from hatching to privacy when consent missing", () => {
      expect(
        guard(
          s({ tosAccepted: false, privacyConsent: false }),
          "/assistant/onboarding/hatching",
        ),
      ).toEqual({ action: "redirect", to: "/assistant/onboarding/privacy" });
    });

    test("allows user on hatching when consent present", () => {
      expect(
        guard(
          s({ tosAccepted: true, privacyConsent: true }),
          "/assistant/onboarding/hatching",
        ),
      ).toEqual(ALLOW);
    });

    test("redirects user from hatching to privacy with partial consent", () => {
      expect(
        guard(
          s({ tosAccepted: true, privacyConsent: false }),
          "/assistant/onboarding/hatching",
        ),
      ).toEqual({ action: "redirect", to: "/assistant/onboarding/privacy" });
    });

    test("redirects from hatching without consent to privacy when no assistants", () => {
      expect(
        guard(
          s({
            hasAssistants: false,
            tosAccepted: false,
            privacyConsent: false,
          }),
          "/assistant/onboarding/hatching",
        ),
      ).toEqual({ action: "redirect", to: "/assistant/onboarding/privacy" });
    });

    test("redirects from hatching without consent in local mode", () => {
      expect(
        guard(
          s({ isLocalClient: true, tosAccepted: false, privacyConsent: false }),
          "/assistant/onboarding/hatching",
        ),
      ).toEqual({ action: "redirect", to: "/assistant/welcome" });
    });

    test("allows hatching with consent when no assistants", () => {
      expect(
        guard(
          s({ hasAssistants: false, tosAccepted: true, privacyConsent: true }),
          "/assistant/onboarding/hatching",
        ),
      ).toEqual(ALLOW);
    });

    // -- authenticated, local mode, no assistants -------------------------

    test("waits for platform probe in local mode with no assistants", () => {
      expect(
        guard(
          s({
            isLocalClient: true,
            hasAssistants: false,
            platformSession: "unknown",
          }),
        ),
      ).toEqual(WAIT_FOR_PLATFORM_SESSION);
    });

    test("redirects to hosting when local mode + platform session present", () => {
      expect(
        guard(
          s({
            isLocalClient: true,
            hasAssistants: false,
            platformSession: "present",
          }),
        ),
      ).toEqual({ action: "redirect", to: "/assistant/onboarding/hosting" });
    });

    test("redirects to welcome when local mode + no platform session", () => {
      expect(
        guard(
          s({
            isLocalClient: true,
            hasAssistants: false,
            platformSession: "absent",
          }),
        ),
      ).toEqual({ action: "redirect", to: "/assistant/welcome" });
    });

    test("allows local mode with assistants", () => {
      expect(guard(s({ isLocalClient: true, hasAssistants: true }))).toEqual(
        ALLOW,
      );
    });

    // -- authenticated, platform mode, not onboarded ----------------------

    test("redirects platform-mode user without consent to review-terms with returnTo", () => {
      expect(
        guard(
          s({
            isLocalClient: false,
            tosAccepted: false,
            privacyConsent: false,
          }),
        ),
      ).toEqual({
        action: "redirect",
        to: "/assistant/review-terms?returnTo=%2Fassistant",
      });
    });

    test("redirects platform-mode user with partial consent to review-terms with returnTo", () => {
      expect(
        guard(
          s({ isLocalClient: false, tosAccepted: true, privacyConsent: false }),
        ),
      ).toEqual({
        action: "redirect",
        to: "/assistant/review-terms?returnTo=%2Fassistant",
      });
    });

    test("redirects platform-mode user without consent and no assistants to privacy, not hatching", () => {
      expect(
        guard(
          s({
            isLocalClient: false,
            tosAccepted: false,
            privacyConsent: false,
            hasAssistants: false,
          }),
        ),
      ).toEqual({ action: "redirect", to: "/assistant/onboarding/privacy" });
    });

    // -- hydration gating ---------------------------------------------------

    test("waits (not privacy) for a platform user when the assistants list has not hydrated", () => {
      // Boot race: assistants and consent both start empty/false. Deciding
      // here would dump an established user into the onboarding funnel.
      expect(
        guard(
          s({
            hasAssistants: false,
            tosAccepted: false,
            privacyConsent: false,
            analyticsConsentCurrent: false,
            diagnosticsConsentCurrent: false,
            assistantsHydrated: false,
            consentHydrated: false,
          }),
        ),
      ).toEqual(WAIT);
    });

    test("waits for a platform user when assistants hydrated but consent has not", () => {
      expect(
        guard(
          s({
            hasAssistants: false,
            tosAccepted: false,
            privacyConsent: false,
            assistantsHydrated: true,
            consentHydrated: false,
          }),
        ),
      ).toEqual(WAIT);
    });

    test("redirects to privacy once both hydrated and consent is genuinely false", () => {
      expect(
        guard(
          s({
            hasAssistants: false,
            tosAccepted: false,
            privacyConsent: false,
            assistantsHydrated: true,
            consentHydrated: true,
          }),
        ),
      ).toEqual({ action: "redirect", to: "/assistant/onboarding/privacy" });
    });

    test("waits (not review-terms) when consent looks stale but has not hydrated", () => {
      expect(
        guard(
          s({
            hasAssistants: true,
            analyticsConsentCurrent: false,
            consentHydrated: false,
          }),
        ),
      ).toEqual(WAIT);
    });

    test("redirects to review-terms once hydrated consent is genuinely stale", () => {
      expect(
        guard(
          s({
            hasAssistants: true,
            analyticsConsentCurrent: false,
            consentHydrated: true,
          }),
        ),
      ).toEqual({
        action: "redirect",
        to: "/assistant/review-terms?returnTo=%2Fassistant",
      });
    });

    test("local mode ignores hydration flags (lockfile-driven list, sync consent)", () => {
      // The no-assistants fork keys off the platform probe, not hydration...
      expect(
        guard(
          s({
            isLocalClient: true,
            hasAssistants: false,
            platformSession: "absent",
            assistantsHydrated: false,
            consentHydrated: false,
          }),
        ),
      ).toEqual({ action: "redirect", to: "/assistant/welcome" });
      // ...and stale-consent enforcement decides immediately: the local paths
      // that enforce consent hydrate synchronously during session init.
      expect(
        guard(
          s({
            isLocalClient: true,
            hasAssistants: true,
            platformSession: "present",
            tosAccepted: false,
            privacyConsent: false,
            consentHydrated: false,
          }),
        ),
      ).toEqual({
        action: "redirect",
        to: "/assistant/review-terms?returnTo=%2Fassistant",
      });
    });

    // -- stale consent toggles --------------------------------------------

    test("redirects platform user with current tos/ai but stale analytics toggle to review-terms", () => {
      expect(
        guard(s({ isLocalClient: false, analyticsConsentCurrent: false })),
      ).toEqual({
        action: "redirect",
        to: "/assistant/review-terms?returnTo=%2Fassistant",
      });
    });

    test("redirects platform user with stale diagnostics toggle to review-terms", () => {
      expect(
        guard(s({ isLocalClient: false, diagnosticsConsentCurrent: false })),
      ).toEqual({
        action: "redirect",
        to: "/assistant/review-terms?returnTo=%2Fassistant",
      });
    });

    test("allows platform user when all four consent flags are current", () => {
      expect(
        guard(
          s({
            isLocalClient: false,
            tosAccepted: true,
            privacyConsent: true,
            analyticsConsentCurrent: true,
            diagnosticsConsentCurrent: true,
          }),
        ),
      ).toEqual(ALLOW);
    });

    test("redirects local-mode user with a platform session and stale consent to review-terms", () => {
      // Consent is gated on the platform session, NOT isLocalClient: a local-mode
      // client logged into the platform still re-reviews stale terms.
      expect(
        guard(
          s({
            isLocalClient: true,
            hasAssistants: true,
            platformSession: "present",
            tosAccepted: false,
            privacyConsent: false,
          }),
        ),
      ).toEqual({
        action: "redirect",
        to: "/assistant/review-terms?returnTo=%2Fassistant",
      });
    });

    test("does not enforce consent when the platform session is absent", () => {
      expect(
        guard(
          s({
            hasAssistants: true,
            platformSession: "absent",
            tosAccepted: false,
            privacyConsent: false,
            analyticsConsentCurrent: false,
            diagnosticsConsentCurrent: false,
          }),
        ),
      ).toEqual(ALLOW);
    });

    test("does not enforce consent when the platform is disabled", () => {
      expect(
        guard(
          s({
            isPlatformDisabled: true,
            hasAssistants: true,
            platformSession: "present",
            tosAccepted: false,
            privacyConsent: false,
          }),
        ),
      ).toEqual(ALLOW);
    });

    // -- normal authenticated access --------------------------------------

    test("allows authenticated user on normal route", () => {
      expect(guard(s({}))).toEqual(ALLOW);
    });

    test("redirects authenticated platform user without assistants to hatching", () => {
      expect(guard(s({ hasAssistants: false }))).toEqual({
        action: "redirect",
        to: "/assistant/onboarding/hatching",
      });
    });

    test("redirects platform user with consent but no assistants to hatching from deep path", () => {
      expect(guard(s({ hasAssistants: false }), "/assistant/identity")).toEqual(
        {
          action: "redirect",
          to: "/assistant/onboarding/hatching",
        },
      );
    });

    test("redirects a consented no-assistant platform user to hatching", () => {
      expect(guard(s({ hasAssistants: false }))).toEqual({
        action: "redirect",
        to: "/assistant/onboarding/hatching",
      });
    });

    test("redirects consented platform user with stale analytics toggle and no assistant to review-terms, not hatching", () => {
      expect(
        guard(s({ hasAssistants: false, analyticsConsentCurrent: false })),
      ).toEqual({
        action: "redirect",
        to: "/assistant/review-terms?returnTo=%2Fassistant",
      });
    });

    test("redirects consented platform user with stale diagnostics toggle and no assistant to review-terms", () => {
      expect(
        guard(
          s({ hasAssistants: false, diagnosticsConsentCurrent: false }),
          "/assistant/identity",
        ),
      ).toEqual({
        action: "redirect",
        to: "/assistant/review-terms?returnTo=%2Fassistant%2Fidentity",
      });
    });

    const UNCONSENTED = { tosAccepted: false, privacyConsent: false } as const;
    const RESEARCH = "/assistant/onboarding/research";
    const HATCHING = "/assistant/onboarding/hatching";

    // Both funnel entries provision an assistant, so an unconsented user does
    // not reach either by navigating there directly.
    test("bounces an unconsented funnel visit to the entrypoint", () => {
      for (const url of [
        RESEARCH,
        `${RESEARCH}?hosting=vellum-cloud`,
        HATCHING,
        `${HATCHING}?hosting=vellum-cloud`,
      ]) {
        expect(guard(s(UNCONSENTED), url)).toEqual({
          action: "redirect",
          to: "/assistant/onboarding/privacy",
        });
        expect(guard(s({ isLocalClient: true, ...UNCONSENTED }), url)).toEqual({
          action: "redirect",
          to: "/assistant/welcome",
        });
      }
    });

    test("allows a consented user on the research route", () => {
      expect(guard(s({}), RESEARCH)).toEqual(ALLOW);
      expect(guard(s({ hasAssistants: false }), RESEARCH)).toEqual(ALLOW);
    });

    // Stale toggles are re-reviewed at the hatch, not on the way into the
    // funnel.
    test("keeps the onboarding exemption for a stale-consent research visit", () => {
      for (const stale of [
        { analyticsConsentCurrent: false },
        { diagnosticsConsentCurrent: false },
      ]) {
        expect(guard(s({ hasAssistants: false, ...stale }), RESEARCH)).toEqual(
          ALLOW,
        );
      }
    });

    // A cold deep link reaches the research route before the consent flags
    // hydrate, and they boot false: deciding there would bounce an established
    // user to privacy, and a `redirect` gives the auth middleware nothing to
    // wait on.
    test("waits on the research route until consent hydrates", () => {
      expect(
        guard(
          s({ hasAssistants: false, ...UNCONSENTED, consentHydrated: false }),
          RESEARCH,
        ),
      ).toEqual(WAIT);
      // Same wait for an already-consented user whose flags have not been
      // confirmed yet: hydration is read before the flags either way.
      expect(guard(s({ consentHydrated: false }), RESEARCH)).toEqual(WAIT);
    });

    // The wait is research-only: the foreground hatching entry is reached from
    // in-app navigation, never a cold deep link, and it bounces immediately.
    test("the hatching bounce does not wait on consent hydration", () => {
      expect(
        guard(s({ ...UNCONSENTED, consentHydrated: false }), HATCHING),
      ).toEqual({ action: "redirect", to: "/assistant/onboarding/privacy" });
    });

    // The auth middleware forces `consentHydrated` once its wait runs out, so
    // the flags underneath are still their boot `false`. Bouncing on them
    // evicts an already-consented user mid-funnel, so the research entry falls
    // back to unconditional admission.
    test("admits the research route when consent hydration timed out", () => {
      expect(
        guard(
          s({
            hasAssistants: false,
            ...UNCONSENTED,
            consentHydrated: true,
            consentHydrationTimedOut: true,
          }),
          RESEARCH,
        ),
      ).toEqual(ALLOW);
    });

    // The hatching entry never waits on hydration, so it never sees the forced
    // flag either: its bounce is unchanged by the fail-open.
    test("the hatching bounce is unaffected by a consent hydration timeout", () => {
      expect(
        guard(
          s({
            ...UNCONSENTED,
            consentHydrated: true,
            consentHydrationTimedOut: true,
          }),
          HATCHING,
        ),
      ).toEqual({ action: "redirect", to: "/assistant/onboarding/privacy" });
    });

    // Local mode is excluded from hydration waits everywhere in the pipeline
    // (its consent hydrates during session init or not at all), so its research
    // bounce decides immediately.
    test("a local-mode research bounce decides without waiting on hydration", () => {
      expect(
        guard(
          s({ isLocalClient: true, ...UNCONSENTED, consentHydrated: false }),
          RESEARCH,
        ),
      ).toEqual({ action: "redirect", to: "/assistant/welcome" });
    });

    // The local adopt flow reaches both entries on a gateway session, which
    // short-circuits the pipeline before any consent step runs.
    test("keeps the gateway-auth bypass on a funnel entry", () => {
      for (const url of [RESEARCH, HATCHING]) {
        expect(
          guard(
            s({ isGatewayAuth: true, isLocalClient: true, ...UNCONSENTED }),
            url,
          ),
        ).toEqual(ALLOW);
      }
    });

    test("redirects brand-new platform user with no assistant to privacy, unaffected by stale-toggle gate", () => {
      expect(
        guard(
          s({
            hasAssistants: false,
            tosAccepted: false,
            privacyConsent: false,
            analyticsConsentCurrent: false,
            diagnosticsConsentCurrent: false,
          }),
        ),
      ).toEqual({ action: "redirect", to: "/assistant/onboarding/privacy" });
    });
  });

  // -----------------------------------------------------------------------
  // onboarding-intercept
  // -----------------------------------------------------------------------
  describe("onboarding-intercept", () => {
    const intercept = (state: NavigationState, dest: string) =>
      resolveNavigation(state, {
        kind: "onboarding-intercept",
        intendedDestination: dest,
      });

    test("allows local mode with assistants", () => {
      expect(
        intercept(
          s({ isLocalClient: true, hasAssistants: true }),
          "/assistant",
        ),
      ).toEqual(ALLOW);
    });

    test("allows when tos and consent accepted", () => {
      expect(
        intercept(s({ tosAccepted: true, privacyConsent: true }), "/assistant"),
      ).toEqual(ALLOW);
    });

    test("allows a returning user even without local consent flags", () => {
      expect(
        intercept(
          s({
            userHasOnboardedAssistant: true,
            tosAccepted: false,
            privacyConsent: false,
          }),
          "/assistant",
        ),
      ).toEqual(ALLOW);
    });

    test("stale toggles do not change onboarding-intercept (hasCompletedOnboarding only)", () => {
      expect(
        intercept(
          s({
            analyticsConsentCurrent: false,
            diagnosticsConsentCurrent: false,
          }),
          "/assistant",
        ),
      ).toEqual(ALLOW);
    });

    test("allows destination outside /assistant", () => {
      expect(
        intercept(
          s({ tosAccepted: false, privacyConsent: false }),
          "/account/login",
        ),
      ).toEqual(ALLOW);
    });

    test("allows destination in /assistant/onboarding", () => {
      expect(
        intercept(
          s({ tosAccepted: false, privacyConsent: false }),
          "/assistant/onboarding/privacy",
        ),
      ).toEqual(ALLOW);
    });

    test("redirects to welcome in local mode", () => {
      expect(
        intercept(
          s({
            isLocalClient: true,
            hasAssistants: false,
            tosAccepted: false,
            privacyConsent: false,
          }),
          "/assistant",
        ),
      ).toEqual({ action: "redirect", to: "/assistant/welcome" });
    });

    test("redirects to privacy in platform mode", () => {
      expect(
        intercept(
          s({ tosAccepted: false, privacyConsent: false }),
          "/assistant",
        ),
      ).toEqual({
        action: "redirect",
        to: "/assistant/onboarding/privacy",
      });
    });

    test("handles absolute URL destinations", () => {
      expect(
        intercept(
          s({ tosAccepted: false, privacyConsent: false }),
          "https://assistant.vellum.ai/assistant",
        ),
      ).toEqual({ action: "redirect", to: "/assistant/onboarding/privacy" });
    });

    test("handles protocol-relative URL destinations", () => {
      expect(
        intercept(
          s({ tosAccepted: false, privacyConsent: false }),
          "//assistant.vellum.ai/assistant",
        ),
      ).toEqual({ action: "redirect", to: "/assistant/onboarding/privacy" });
    });

    test("allows absolute URL outside /assistant", () => {
      expect(
        intercept(
          s({ tosAccepted: false, privacyConsent: false }),
          "https://vellum.ai/account",
        ),
      ).toEqual(ALLOW);
    });
  });

  // -----------------------------------------------------------------------
  // hatch-gate
  // -----------------------------------------------------------------------
  describe("hatch-gate", () => {
    const hatch = (state: NavigationState) =>
      resolveNavigation(state, { kind: "hatch-gate" });

    test("waits when session not settled", () => {
      expect(hatch(s({ sessionSettled: false }))).toEqual(WAIT);
    });

    test("redirects unauthenticated platform-mode user to login", () => {
      expect(
        hatch(s({ isAuthenticated: false, isLocalClient: false })),
      ).toEqual({
        action: "redirect",
        to: "/account/login",
      });
    });

    test("redirects unauthenticated local-mode user without consent to welcome", () => {
      expect(
        hatch(
          s({
            isAuthenticated: false,
            isLocalClient: true,
            tosAccepted: false,
            privacyConsent: false,
          }),
        ),
      ).toEqual({
        action: "redirect",
        to: "/assistant/welcome",
      });
    });

    test("redirects when missing consent", () => {
      expect(hatch(s({ tosAccepted: false, privacyConsent: false }))).toEqual({
        action: "redirect",
        to: "/assistant/onboarding/privacy",
      });
    });

    test("redirects when missing ai data consent only", () => {
      expect(hatch(s({ tosAccepted: true, privacyConsent: false }))).toEqual({
        action: "redirect",
        to: "/assistant/onboarding/privacy",
      });
    });

    test("redirects to welcome in local mode when missing consent", () => {
      expect(
        hatch(
          s({ isLocalClient: true, tosAccepted: false, privacyConsent: false }),
        ),
      ).toEqual({ action: "redirect", to: "/assistant/welcome" });
    });

    test("allows with full consent", () => {
      expect(hatch(s({ tosAccepted: true, privacyConsent: true }))).toEqual(
        ALLOW,
      );
    });

    test("redirects platform user with stale analytics toggle to review-terms", () => {
      expect(hatch(s({ analyticsConsentCurrent: false }))).toEqual({
        action: "redirect",
        to: "/assistant/review-terms",
      });
    });

    test("redirects platform user with stale diagnostics toggle to review-terms", () => {
      expect(hatch(s({ diagnosticsConsentCurrent: false }))).toEqual({
        action: "redirect",
        to: "/assistant/review-terms",
      });
    });

    test("does not gate local-mode user on stale toggles", () => {
      expect(
        hatch(
          s({
            isLocalClient: true,
            analyticsConsentCurrent: false,
            diagnosticsConsentCurrent: false,
          }),
        ),
      ).toEqual(ALLOW);
    });
  });

  // -----------------------------------------------------------------------
  // post-retire
  // -----------------------------------------------------------------------
  describe("post-retire", () => {
    const postRetire = (state: NavigationState) =>
      resolveNavigation(state, { kind: "post-retire" });

    test("redirects to select-assistant in local mode when other assistants remain", () => {
      expect(
        postRetire(s({ hasAssistants: true, isLocalClient: true })),
      ).toEqual({
        action: "redirect",
        to: "/assistant/select-assistant",
      });
    });

    test("redirects to /assistant in platform mode when other assistants remain", () => {
      expect(
        postRetire(s({ hasAssistants: true, isLocalClient: false })),
      ).toEqual({
        action: "redirect",
        to: "/assistant",
      });
    });

    test("redirects to privacy in platform mode when no assistants remain", () => {
      expect(
        postRetire(s({ hasAssistants: false, isLocalClient: false })),
      ).toEqual({
        action: "redirect",
        to: "/assistant/onboarding/privacy",
      });
    });

    test("redirects to hosting in local mode when platform session present", () => {
      expect(
        postRetire(
          s({
            hasAssistants: false,
            isLocalClient: true,
            platformSession: "present",
          }),
        ),
      ).toEqual({
        action: "redirect",
        to: "/assistant/onboarding/hosting",
      });
    });

    test("redirects to welcome in local mode when no platform session", () => {
      expect(
        postRetire(
          s({
            hasAssistants: false,
            isLocalClient: true,
            platformSession: "absent",
          }),
        ),
      ).toEqual({
        action: "redirect",
        to: "/assistant/welcome",
      });
    });
  });

  // -----------------------------------------------------------------------
  // post-auth
  // -----------------------------------------------------------------------
  describe("post-auth", () => {
    const postAuth = (
      authIntent: "login" | "signup",
      returnTo: string | null,
      fallback = "/assistant",
    ) =>
      resolveNavigation(base, {
        kind: "post-auth",
        authIntent,
        returnTo,
        fallback,
      });

    test("signup goes to privacy for non-import returnTo", () => {
      expect(postAuth("signup", "/some-return")).toEqual({
        action: "redirect",
        to: "/assistant/onboarding/privacy",
      });
    });

    test("signup goes to privacy without returnTo", () => {
      expect(postAuth("signup", null)).toEqual({
        action: "redirect",
        to: "/assistant/onboarding/privacy",
      });
    });

    test("signup honors an import-funnel returnTo, query preserved", () => {
      expect(
        postAuth("signup", "/import?utm_source=hermes&import=hermes"),
      ).toEqual({
        action: "redirect",
        to: "/import?utm_source=hermes&import=hermes",
      });
      expect(postAuth("signup", "/import")).toEqual({
        action: "redirect",
        to: "/import",
      });
    });

    test("signup does not treat import-prefixed pages as the funnel", () => {
      expect(postAuth("signup", "/importantly-not-the-funnel")).toEqual({
        action: "redirect",
        to: "/assistant/onboarding/privacy",
      });
    });

    test("login uses returnTo", () => {
      expect(postAuth("login", "/assistant/identity")).toEqual({
        action: "redirect",
        to: "/assistant/identity",
      });
    });

    test("login falls back when returnTo is null", () => {
      expect(postAuth("login", null)).toEqual({
        action: "redirect",
        to: "/assistant",
      });
    });

    test("login falls back when returnTo is empty", () => {
      expect(postAuth("login", "")).toEqual({
        action: "redirect",
        to: "/assistant",
      });
    });

    test("signup skips privacy when the assistant is already onboarded", () => {
      expect(
        resolveNavigation(s({ userHasOnboardedAssistant: true }), {
          kind: "post-auth",
          authIntent: "signup",
          returnTo: "/assistant/identity",
          fallback: "/assistant",
        }),
      ).toEqual({ action: "redirect", to: "/assistant/identity" });
    });

    test("login skips a privacy or research returnTo when already onboarded", () => {
      expect(
        resolveNavigation(s({ userHasOnboardedAssistant: true }), {
          kind: "post-auth",
          authIntent: "login",
          returnTo: "/assistant/onboarding/privacy",
          fallback: "/assistant",
        }),
      ).toEqual({ action: "redirect", to: "/assistant" });
      expect(
        resolveNavigation(s({ userHasOnboardedAssistant: true }), {
          kind: "post-auth",
          authIntent: "login",
          returnTo: "/assistant/onboarding/research?hosting=vellum-cloud",
          fallback: "/assistant",
        }),
      ).toEqual({ action: "redirect", to: "/assistant" });
    });

    test("login keeps a new-assistant returnTo when already onboarded", () => {
      const returnTo = `/assistant/onboarding/privacy?${NEW_ASSISTANT_PARAM}=1`;
      expect(
        resolveNavigation(s({ userHasOnboardedAssistant: true }), {
          kind: "post-auth",
          authIntent: "login",
          returnTo,
          fallback: "/assistant",
        }),
      ).toEqual({ action: "redirect", to: returnTo });
    });

    test("signup still goes to privacy for a freshly hatched assistant", () => {
      expect(
        resolveNavigation(
          s({ userHasOnboardedAssistant: false, hasAssistants: true }),
          {
            kind: "post-auth",
            authIntent: "signup",
            returnTo: "/assistant/identity",
            fallback: "/assistant",
          },
        ),
      ).toEqual({
        action: "redirect",
        to: "/assistant/onboarding/privacy",
      });
    });
  });

  // -----------------------------------------------------------------------
  // resolveLoginReturnTo
  // -----------------------------------------------------------------------
  describe("resolveLoginReturnTo", () => {
    test("returns select-assistant from welcome when assistants exist", () => {
      expect(
        resolveLoginReturnTo(s({ hasAssistants: true }), "/assistant/welcome"),
      ).toBe("/assistant/select-assistant");
    });

    test("returns hosting from welcome when no assistants", () => {
      expect(
        resolveLoginReturnTo(
          s({ hasAssistants: false }),
          "/assistant/onboarding/hosting",
        ),
      ).toBe("/assistant/onboarding/hosting");
    });

    test("appends fromLogin param when logging in from select-assistant", () => {
      expect(resolveLoginReturnTo(s({}), "/assistant/select-assistant")).toBe(
        "/assistant/select-assistant?fromLogin=1",
      );
    });

    test("returns the same path for other non-welcome pages", () => {
      expect(resolveLoginReturnTo(s({}), "/assistant/onboarding/hosting")).toBe(
        "/assistant/onboarding/hosting",
      );
    });
  });
});

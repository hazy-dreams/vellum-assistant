import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  buildProviderCallbackUrl,
  readAuthCallbackIntent,
  requiresFullPageNavigation,
  requiresPlatformSession,
  resolvePostAuthDestination,
} from "@/domains/account/login-flow";
import { useResolvedAssistantsStore } from "@/stores/resolved-assistants-store";
import { routes } from "@/utils/routes";

describe("login flow routing", () => {
  beforeEach(() => {
    useResolvedAssistantsStore.setState({ assistants: [] });
  });
  afterEach(() => {
    useResolvedAssistantsStore.setState({ assistants: [] });
  });

  test("marks signup provider callbacks with an auth intent", () => {
    expect(
      buildProviderCallbackUrl(routes.assistant, { authIntent: "signup" }),
    ).toBe(
      `${routes.account.providerCallback}?returnTo=%2Fassistant&authIntent=signup`,
    );
  });

  test("reads signup callback intent", () => {
    expect(
      readAuthCallbackIntent(new URLSearchParams("authIntent=signup")),
    ).toBe("signup");
    expect(readAuthCallbackIntent(new URLSearchParams())).toBe("login");
  });

  test("routes completed signups into onboarding instead of chat", () => {
    expect(
      resolvePostAuthDestination({
        returnTo: routes.assistant,
        fallback: routes.assistant,
        authIntent: "signup",
      }),
    ).toEqual({
      destination: routes.onboarding.privacy,
      requiresFullPageNavigation: false,
    });
  });

  test("keeps normal login returnTo behavior", () => {
    expect(
      resolvePostAuthDestination({
        returnTo: routes.identity,
        fallback: routes.assistant,
        authIntent: "login",
      }),
    ).toEqual({
      destination: routes.identity,
      requiresFullPageNavigation: false,
    });
  });

  test("skips privacy and research when the assistant is already onboarded", () => {
    useResolvedAssistantsStore.setState({
      assistants: [
        {
          id: "asst-1",
          hatchedAt: new Date(
            Date.now() - 8 * 24 * 60 * 60 * 1000,
          ).toISOString(),
          isLocal: false,
          isPlatformHosted: true,
          isPaired: false,
        },
      ],
    });

    expect(
      resolvePostAuthDestination({
        returnTo: routes.assistant,
        fallback: routes.assistant,
        authIntent: "signup",
      }),
    ).toEqual({
      destination: routes.assistant,
      requiresFullPageNavigation: false,
    });
    expect(
      resolvePostAuthDestination({
        returnTo: routes.onboarding.research,
        fallback: routes.assistant,
        authIntent: "login",
      }),
    ).toEqual({
      destination: routes.assistant,
      requiresFullPageNavigation: false,
    });
  });

  test("resolves CLI login callback returnTo with full-page navigation", () => {
    const cliCallback = "/accounts/cli/callback?port=54321&state=abc123";
    expect(
      resolvePostAuthDestination({
        returnTo: cliCallback,
        fallback: routes.assistant,
        authIntent: "login",
      }),
    ).toEqual({
      destination: cliCallback,
      requiresFullPageNavigation: true,
    });
  });

  test("requiresFullPageNavigation for /accounts/ paths", () => {
    expect(
      requiresFullPageNavigation("/accounts/cli/callback?port=12345&state=xyz"),
    ).toBe(true);
    expect(
      requiresFullPageNavigation(
        "/accounts/native/callback?scheme=vellum&state=abc",
      ),
    ).toBe(true);
    expect(requiresFullPageNavigation("/v1/some-api")).toBe(true);
    expect(requiresFullPageNavigation("https://www.vellum.ai/assistant")).toBe(
      true,
    );
    expect(requiresFullPageNavigation("/assistant")).toBe(false);
    expect(requiresFullPageNavigation("/onboarding/privacy")).toBe(false);
  });

  test("requiresFullPageNavigation for the marketing import funnel", () => {
    // /import is served by the platform Next.js app, not this SPA.
    expect(requiresFullPageNavigation("/import")).toBe(true);
    expect(requiresFullPageNavigation("/import?utm_source=hermes")).toBe(true);
  });
});

describe("requiresPlatformSession", () => {
  test.each([
    [routes.account.root],
    ["/import?foo=1"],
    ["/accounts/cli/callback?port=1"],
    ["https://app.vellum.ai/x"],
  ])("%s needs a platform session", (destination) => {
    expect(requiresPlatformSession(destination)).toBe(true);
  });

  test.each([
    [routes.assistant],
    [routes.settings.general],
    ["/assistant/conversations/abc"],
    // Usage reads from the local daemon.
    [routes.settings.usage],
    [routes.onboarding.hatching],
    [`${routes.onboarding.hatching}?hosting=vellum-cloud`],
  ])("%s works on a local gateway identity", (destination) => {
    expect(requiresPlatformSession(destination)).toBe(false);
  });

  test("matches sub-paths, not siblings that merely share a prefix", () => {
    expect(requiresPlatformSession(`${routes.account.root}/login`)).toBe(true);
    expect(requiresPlatformSession("/accountant")).toBe(false);
  });
});

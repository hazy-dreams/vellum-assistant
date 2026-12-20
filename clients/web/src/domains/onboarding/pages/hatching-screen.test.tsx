/**
 * Behavioral tests for the onboarding hatching screen: local setup, and a free
 * managed hatch.
 *
 * The screen keeps module-level hatch guards, so every test drives the flow to a
 * genuine completion (which releases them) to stay isolated. Self-contained
 * mocks, so run this file solo (`mock.module` leaks across a shared `bun test`
 * run).
 */

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import type { ReactNode } from "react";

const RESIZE_LABEL = "Setting up your machine…";

// --- Mutable per-test state, reset in beforeEach ------------------------------

const navigateMock = mock((_to: string, _opts?: unknown) => {});
let searchParams = new URLSearchParams();

let isLocalClientValue = false;

// Whether the no-id pre-flight getAssistant resolves an already-active
// assistant (the reload path).
let preflightActive = false;
// Whether the no-id pre-flight resolves the SELECTED LOCKFILE assistant, which
// is what `getAssistant()` answers with under gateway auth in a local-mode
// build: always `status: "active", is_local: true`.
let preflightGatewaySelectedLocal = false;

const GATEWAY_SELECTED_LOCAL_ID = "local-selected-1";

interface AssistantShape {
  id: string;
  status: string;
  machine_size: string | null;
  provisioned_storage_gib: number | null;
  is_local?: boolean;
}
let currentAssistant: AssistantShape;

// --- Mocks --------------------------------------------------------------------

const getAssistantMock = mock(async (id?: string) => {
  if (!id) {
    if (preflightGatewaySelectedLocal) {
      return {
        ok: true as const,
        status: 200,
        data: {
          id: GATEWAY_SELECTED_LOCAL_ID,
          status: "active",
          is_local: true,
          machine_size: null,
          provisioned_storage_gib: null,
        },
      };
    }
    if (preflightActive) {
      // Reload onto an already-active assistant.
      return { ok: true as const, status: 200, data: { ...currentAssistant } };
    }
    // Pre-flight with no id: no assistant exists yet (auto_hatch).
    return { ok: false as const, status: 404, error: {} };
  }
  return { ok: true as const, status: 200, data: { ...currentAssistant } };
});

const getAssistantHealthzMock = mock(async (_id: string) => ({
  ok: true as const,
  status: 200,
  data: {},
}));

const hatchAssistantMock = mock(async () => ({
  ok: true as const,
  status: 201,
  data: { id: "asst-1", status: "provisioning" },
}));

const ensureProvisionedMock = mock(async () => ({
  data: { state: "started", reason: null, targets: {} },
}));

const onboardingRetrieveMock = mock(async () => ({
  data: { max_machine_tier: null, selected_storage_gib: null },
}));

const subscriptionRetrieveMock = mock(async () => ({
  data: { plan_id: "base" },
}));

const operationalStatusReadMock = mock(async () => ({
  data: { state: "active", active_operation: null },
}));

const hatchLocalAssistantMock = mock(
  async (_species?: string, _remote?: string) => ({
    ok: true as const,
    assistantId: "local-1",
  }),
);

const saveLockfileAssistantMock = mock(
  async (_entry: {
    assistantId: string;
    cloud: string;
    name?: string;
    runtimeUrl?: string;
    hatchedAt?: string;
    organizationId?: string;
  }) => {},
);
const clearGatewayTokenMock = mock(() => {});
const setSelfHostedConnectionMock = mock((_connection: unknown) => {});

mock.module("react-router", () => ({
  useNavigate: () => navigateMock,
  useSearchParams: () => [searchParams],
}));

mock.module("@/lib/sentry/capture-error", () => ({
  captureError: () => {},
}));

mock.module("@sentry/react", () => ({
  captureMessage: () => {},
}));

const stableQueryClient = {};
mock.module("@tanstack/react-query", () => ({
  useQueryClient: () => stableQueryClient,
}));

mock.module("@/assistant/api", () => ({
  getAssistant: getAssistantMock,
  getAssistantHealthz: getAssistantHealthzMock,
  hatchAssistant: hatchAssistantMock,
}));

mock.module("@/generated/api/sdk.gen", () => ({
  assistantsOperationalStatusDetailRead: operationalStatusReadMock,
  organizationsBillingSubscriptionOnboardingEnsureProvisionedCreate:
    ensureProvisionedMock,
  organizationsBillingSubscriptionOnboardingRetrieve: onboardingRetrieveMock,
  organizationsBillingSubscriptionRetrieve: subscriptionRetrieveMock,
}));

mock.module("@/assistant/seed-hatch-avatar", () => ({
  seedHatchAvatar: async () => {},
}));

mock.module("@/assistant/lifecycle", () => ({
  isPlatformHostedDisabled: () => false,
  PLATFORM_HOSTED_DISABLED_MESSAGE: "disabled",
  shouldRecoverFromHatchFailure: () => true,
  resolveAssistantLifecycleState: (result: {
    ok?: boolean;
    status?: number;
    data?: { status?: string; is_local?: boolean };
  }) => {
    if (result?.ok && result.data?.status === "active") {
      // Mirrors the real projection: an active assistant flagged `is_local`
      // is self-hosted, never the managed `active` the hatch is waiting for.
      return result.data.is_local
        ? { kind: "self_hosted" }
        : { kind: "active" };
    }
    if (!result?.ok && result.status === 404) {
      return { kind: "auto_hatch" };
    }
    return { kind: "provisioning" };
  },
}));

mock.module("@/assistant/lifecycle-service", () => ({
  lifecycleService: {
    checkAssistant: async () => {},
  },
}));

mock.module("@/components/onboarding-layout", () => ({
  OnboardingLayout: ({ children }: { children: ReactNode }) => children,
}));

mock.module("@/domains/onboarding/prefs", () => ({
  readSelectedVersion: () => "",
  writeSelectedVersion: () => {},
}));

// Stands in for the real error class (the screen's `instanceof` check runs
// against this mocked module's export).
class MockProviderKeyRejectedError extends Error {
  constructor(
    readonly provider: string,
    readonly reason?: string,
  ) {
    super(reason ?? `${provider} rejected the API key`);
  }
}

const applyPendingProviderKeyMock = mock(async () => {});

mock.module("@/domains/onboarding/provider-key", () => ({
  applyPendingProviderKey: applyPendingProviderKeyMock,
  ProviderKeyRejectedError: MockProviderKeyRejectedError,
}));

mock.module("@/domains/onboarding/plugin-attribution", () => ({
  ATTRIBUTED_PLUGIN_PARAM: "attributed_plugin",
}));

mock.module("@/lib/local-mode", () => ({
  isLocalClient: () => isLocalClientValue,
  loadLockfile: async () => {},
  primeLocalGatewayConnection: async () => {},
  probeLocalGatewayReady: async () => true,
  // Stands in for the real helper (whose payload `local-mode.test.ts` pins) so
  // the lockfile entry the hatch writes stays visible to the assertions below.
  saveManagedLockfileAssistant: async (
    assistantId: string,
    name: string | undefined,
    organizationId: string | undefined,
  ): Promise<void> => {
    await saveLockfileAssistantMock({
      assistantId,
      name,
      cloud: "vellum",
      runtimeUrl: "https://runtime.example",
      hatchedAt: new Date().toISOString(),
      organizationId,
    });
  },
}));

mock.module("@/lib/auth/gateway-session", () => ({
  clearGatewayToken: clearGatewayTokenMock,
}));

mock.module("@/lib/self-hosted/connection", () => ({
  setSelfHostedConnection: setSelfHostedConnectionMock,
}));

mock.module("@/lib/navigation/navigation-resolver", () => ({
  POST_CHECKOUT_HATCH_PARAM: "post_checkout",
  resolveNavigation: () => ({ action: "proceed" }),
}));

mock.module("@/lib/navigation/build-state", () => ({
  buildNavigationState: () => ({}),
}));

mock.module("@/runtime/local-mode-host", () => ({
  hatchLocalAssistant: hatchLocalAssistantMock,
}));

mock.module("@/runtime/is-electron", () => ({
  isElectron: () => false,
}));

mock.module("@/assistant/selection", () => ({
  setSelectedAssistant: () => {},
}));

mock.module("@/stores/auth-store", () => ({
  useAuthStore: {
    use: {
      sessionStatus: () => "authenticated",
    },
    getState: () => ({
      connectLocalAssistant: async () => {},
    }),
  },
}));

mock.module("@/stores/organization-store", () => ({
  getActiveOrganizationIdForRequests: () => null,
}));

mock.module("@/stores/resolved-assistants-store", () => ({
  useResolvedAssistantsStore: {
    getState: () => ({ upsertFromApi: () => {} }),
  },
}));

mock.module("@/stores/session-status", () => ({
  isSessionSettled: () => true,
}));

mock.module("@/utils/api-errors", () => ({
  extractErrorMessage: (_error: unknown, _detail: unknown, fallback: string) =>
    fallback,
}));

mock.module("@/utils/avatar-bundled-components", () => ({
  BUNDLED_COMPONENTS: {},
}));

mock.module("@/utils/avatar-random", () => ({
  randomCharacterTraits: () => ({
    bodyShape: "a",
    eyeStyle: "b",
    color: "c",
  }),
}));

mock.module("@/utils/avatar-svg-compositor", () => ({
  composeSvg: () => "<svg></svg>",
}));

mock.module("@/utils/routes", () => ({
  routes: {
    assistant: "/assistant",
    onboarding: {
      research: "/onboarding/research",
      hosting: "/onboarding/hosting",
      privacy: "/onboarding/privacy",
      apiKey: "/onboarding/api-key",
    },
  },
}));

mock.module("@vellumai/design-library/components/button", () => ({
  Button: ({
    children,
    onClick,
  }: {
    children: ReactNode;
    onClick?: () => void;
  }) => <button onClick={onClick}>{children}</button>,
}));

mock.module("@vellumai/design-library/components/progress-bar", () => ({
  ProgressBar: () => <div data-testid="progress-bar" />,
}));

const { HatchingScreen } =
  await import("@/domains/onboarding/pages/hatching-screen");

// --- Suite --------------------------------------------------------------------

describe("HatchingScreen", () => {
  beforeEach(() => {
    navigateMock.mockClear();
    getAssistantMock.mockClear();
    getAssistantHealthzMock.mockClear();
    hatchAssistantMock.mockClear();
    ensureProvisionedMock.mockClear();
    onboardingRetrieveMock.mockClear();
    subscriptionRetrieveMock.mockClear();
    operationalStatusReadMock.mockClear();
    hatchLocalAssistantMock.mockClear();
    applyPendingProviderKeyMock.mockClear();
    applyPendingProviderKeyMock.mockImplementation(async () => {});
    saveLockfileAssistantMock.mockClear();
    clearGatewayTokenMock.mockClear();
    setSelfHostedConnectionMock.mockClear();
    searchParams = new URLSearchParams();
    isLocalClientValue = false;
    preflightActive = false;
    preflightGatewaySelectedLocal = false;
    currentAssistant = {
      id: "asst-1",
      status: "active",
      machine_size: "small",
      provisioned_storage_gib: 10,
    };
  });

  afterEach(() => {
    cleanup();
  });

  test("free org with null targets completes with no added wait", async () => {
    render(<HatchingScreen />);

    await waitFor(() => expect(navigateMock).toHaveBeenCalled(), {
      timeout: 5000,
    });
    expect(navigateMock).toHaveBeenCalledWith("/onboarding/research", {
      replace: true,
    });
    // Not a Pro subscription: the resize phase is never entered.
    expect(screen.queryByText(RESIZE_LABEL)).toBeNull();
  });

  test("skip_research hands off to chat instead of the research funnel", async () => {
    const env = import.meta.env as Record<string, string | undefined>;
    const previousEnv = env.VITE_SENTRY_ENVIRONMENT;
    env.VITE_SENTRY_ENVIRONMENT = "staging";
    searchParams = new URLSearchParams("skip_research=1");
    try {
      render(<HatchingScreen />);

      await waitFor(() => expect(navigateMock).toHaveBeenCalled(), {
        timeout: 5000,
      });
      expect(navigateMock).toHaveBeenCalledWith("/assistant?onboarding=1", {
        replace: true,
      });
    } finally {
      env.VITE_SENTRY_ENVIRONMENT = previousEnv;
    }
  });

  test("local hatches never provision", async () => {
    isLocalClientValue = true;
    searchParams = new URLSearchParams("hosting=docker");

    render(<HatchingScreen />);

    await waitFor(() => expect(navigateMock).toHaveBeenCalled(), {
      timeout: 5000,
    });
    expect(ensureProvisionedMock).not.toHaveBeenCalled();
    expect(onboardingRetrieveMock).not.toHaveBeenCalled();
    expect(subscriptionRetrieveMock).not.toHaveBeenCalled();
    expect(operationalStatusReadMock).not.toHaveBeenCalled();
  });

  test("a local-mode preflight-active reload completes without provisioning", async () => {
    // A local-mode session with no hosting param makes useLocalHatch false, so
    // a reload onto an already-active assistant flows through the platform
    // preflight path into finishActiveHatch. Without the managed marker the
    // provisioning wait short-circuits — no billing reads, no resize wait.
    isLocalClientValue = true;
    preflightActive = true;

    render(<HatchingScreen />);

    await waitFor(() => expect(navigateMock).toHaveBeenCalled(), {
      timeout: 5000,
    });
    expect(ensureProvisionedMock).not.toHaveBeenCalled();
    expect(subscriptionRetrieveMock).not.toHaveBeenCalled();
    expect(onboardingRetrieveMock).not.toHaveBeenCalled();
    expect(operationalStatusReadMock).not.toHaveBeenCalled();
  });

  test("a managed hatch never adopts or reclassifies the gateway-selected local assistant", async () => {
    // Under gateway auth `getAssistant()` answers from the selected lockfile
    // entry. That entry is self-hosted, so it is never mistaken for the
    // managed assistant being hatched: the hatch still runs, and the only
    // lockfile write names the managed id.
    isLocalClientValue = true;
    searchParams = new URLSearchParams("hosting=vellum-cloud");
    preflightGatewaySelectedLocal = true;

    render(<HatchingScreen />);

    await waitFor(() => expect(navigateMock).toHaveBeenCalled(), {
      timeout: 5000,
    });

    expect(hatchAssistantMock).toHaveBeenCalled();
    const savedIds = saveLockfileAssistantMock.mock.calls.map(
      ([entry]) => entry.assistantId,
    );
    expect(savedIds).not.toContain(GATEWAY_SELECTED_LOCAL_ID);
    expect(savedIds).toEqual(["asst-1"]);
    // The local gateway is dropped up front so the hatch, its polls and its
    // healthz probes address the platform.
    expect(clearGatewayTokenMock).toHaveBeenCalled();
    expect(setSelfHostedConnectionMock).toHaveBeenCalledWith(null);
  });

  test("a provider-rejected API key surfaces an Update API key path, and the corrected pass reuses the hatched assistant", async () => {
    isLocalClientValue = true;
    searchParams = new URLSearchParams("hosting=local");
    applyPendingProviderKeyMock.mockImplementation(async () => {
      throw new MockProviderKeyRejectedError(
        "anthropic",
        "API key is invalid or expired.",
      );
    });

    render(<HatchingScreen />);

    // The rejection surfaces as a correctable error, not a completed hatch.
    await waitFor(
      () =>
        expect(
          screen.getByText("Your API key didn't work"),
        ).toBeTruthy(),
      { timeout: 5000 },
    );
    expect(screen.getByText("API key is invalid or expired.", { exact: false }))
      .toBeTruthy();
    expect(navigateMock).not.toHaveBeenCalled();
    // A blind retry would re-apply nothing (the pending key was cleared), so
    // the primary action is the path back to the API-key screen instead.
    expect(screen.queryByText("Try again")).toBeNull();
    screen.getByText("Update API key").click();
    expect(navigateMock).toHaveBeenCalledWith(
      "/onboarding/api-key?hosting=local",
      { replace: true },
    );

    // Returning with a corrected key remounts the screen. The held module
    // guard must hand back the SAME hatched assistant: one hatch total.
    cleanup();
    navigateMock.mockClear();
    applyPendingProviderKeyMock.mockImplementation(async () => {});

    render(<HatchingScreen />);

    await waitFor(
      () =>
        expect(navigateMock).toHaveBeenCalledWith(
          expect.stringContaining("/onboarding/research"),
          { replace: true },
        ),
      { timeout: 5000 },
    );
    expect(hatchLocalAssistantMock).toHaveBeenCalledTimes(1);
  }, 15000);

  test("switching hosting modes after a rejected key hatches fresh for the new mode instead of reusing the old assistant", async () => {
    // First pass: a Local hatch whose key is rejected parks on the error
    // screen with the hatch guard held.
    isLocalClientValue = true;
    searchParams = new URLSearchParams("hosting=local");
    applyPendingProviderKeyMock.mockImplementation(async () => {
      throw new MockProviderKeyRejectedError(
        "anthropic",
        "API key is invalid or expired.",
      );
    });

    render(<HatchingScreen />);

    await waitFor(
      () =>
        expect(
          screen.getByText("Your API key didn't work"),
        ).toBeTruthy(),
      { timeout: 5000 },
    );
    expect(hatchLocalAssistantMock).toHaveBeenCalledTimes(1);
    expect(hatchLocalAssistantMock.mock.calls[0]?.[1]).toBeUndefined();

    // The user backs out to the hosting screen and picks Docker instead. The
    // held Local promise must not answer for the Docker choice.
    cleanup();
    navigateMock.mockClear();
    applyPendingProviderKeyMock.mockImplementation(async () => {});
    searchParams = new URLSearchParams("hosting=docker");

    render(<HatchingScreen />);

    await waitFor(
      () =>
        expect(navigateMock).toHaveBeenCalledWith(
          expect.stringContaining("/onboarding/research"),
          { replace: true },
        ),
      { timeout: 5000 },
    );
    expect(hatchLocalAssistantMock).toHaveBeenCalledTimes(2);
    expect(hatchLocalAssistantMock.mock.calls[1]?.[1]).toBe("docker");
  }, 15000);

  test("a local hatch keeps its gateway session", async () => {
    isLocalClientValue = true;
    searchParams = new URLSearchParams("hosting=docker");

    render(<HatchingScreen />);

    await waitFor(() => expect(navigateMock).toHaveBeenCalled(), {
      timeout: 5000,
    });
    // The local hatch's own handoff re-primes the connection; the managed
    // teardown must not have run ahead of it.
    expect(setSelfHostedConnectionMock).not.toHaveBeenCalled();
  });
});

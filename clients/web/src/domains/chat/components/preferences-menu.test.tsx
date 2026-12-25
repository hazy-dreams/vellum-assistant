/**
 * Tests for `PreferencesMenu`.
 *
 * Uses `renderToStaticMarkup` (SSR) so only the trigger and top-level
 * structure are exercisable — Radix Popover/BottomSheet content is not
 * rendered when `open={false}`. Interactive content tests (menu items,
 * admin visibility) would require a DOM environment with
 * React Testing Library.
 */

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";

import { SideMenu } from "@vellumai/design-library";

import { MIN_VERSION } from "@/lib/backwards-compat/use-supports-activation-progress";
import type { AuthUser } from "@/stores/auth-store";
import { useAssistantIdentityStore } from "@/stores/assistant-identity-store";
import { useClientFeatureFlagStore } from "@/stores/client-feature-flag-store";
import { useResolvedAssistantsStore } from "@/stores/resolved-assistants-store";
import {
  restoreStubbedModules,
  stubModule,
} from "@/utils/module-mock.test-helper";
import { routes } from "@/utils/routes";

const isTouchMobileRef = { value: false };

// Every module below is replaced through `stubModule`, which spreads the real
// one and registers the undo `afterAll` runs: `mock.module` is process-global
// in bun, so a partial shape erases a module's other exports for whatever file
// loads it next, and a replacement left standing outlives this file.
afterAll(restoreStubbedModules);

stubModule(
  "@/hooks/use-touch-mobile",
  await import("@/hooks/use-touch-mobile"),
  {
    useTouchMobile: () => isTouchMobileRef.value,
  },
);

stubModule(
  "@/hooks/use-platform-gate",
  await import("@/hooks/use-platform-gate"),
  {
    usePlatformGate: () => "full",
    useActiveAssistantIsPlatformHosted: () => true,
  },
);

// The activation progress read waits on the org header, whose hook reads more
// of the auth store than the stub below carries.
stubModule(
  "@/hooks/use-is-org-ready",
  await import("@/hooks/use-is-org-ready"),
  { useIsOrgReady: () => true },
);

const authRef: {
  isAuthenticated: boolean;
  user: AuthUser;
  logout: () => Promise<void>;
} = {
  isAuthenticated: true,
  user: {
    kind: "platform",
    id: "u1",
    email: "user@example.com",
    isStaff: false,
    username: null,
    firstName: "",
    lastName: "",
  },
  logout: async () => {},
};

const authStoreModule = await import("@/stores/auth-store");
// The menu reads two selectors and `getState()`; the rest of the zustand
// surface has no consumer here, so the stub asserts the store's type rather
// than reproducing it.
const authStoreStub = Object.assign(() => null, {
  use: {
    user: () => authRef.user,
    logout: () => authRef.logout,
  },
  getState: () => authRef,
}) as unknown as typeof authStoreModule.useAuthStore;
stubModule("@/stores/auth-store", authStoreModule, {
  useAuthStore: authStoreStub,
  useIsAuthenticated: () => authRef.isAuthenticated,
});

// The real client flag store: a plain zustand store with no transport of its
// own, and the only version that carries the string-flag surface the
// activation arm is read through. A stub here would also replace it for every
// test file sharing this process.
const assistantFeatureFlagStoreModule =
  await import("@/stores/assistant-feature-flag-store");
// Nothing the menu renders reads a flag off this store, so the stub answers
// with an empty surface and asserts the store's type.
const featureFlagStoreStub = Object.assign(() => null, {
  use: {},
  getState: () => ({}),
}) as unknown as typeof assistantFeatureFlagStoreModule.useAssistantFeatureFlagStore;
stubModule(
  "@/stores/assistant-feature-flag-store",
  assistantFeatureFlagStoreModule,
  { useAssistantFeatureFlagStore: featureFlagStoreStub },
);

/**
 * What the daemon's activation progress read answers with. `null` is the read
 * that has not landed, which is every test that does not care about it.
 */
const activationProgressRef: { data: unknown } = { data: undefined };

// Spread the real module so shared utilities that import other exports
// (e.g. `isCancelledError` via `captureError`) keep resolving; only the
// menu's one read, the activation progress, is overridden.
const reactQueryModule = await import("@tanstack/react-query");
stubModule("@tanstack/react-query", reactQueryModule, {
  // The menu reads `data`, `isLoading` and `isError` only, so the answer is
  // asserted against `useQuery`'s type rather than built out to its full
  // result shape.
  useQuery: (() => ({
    data: activationProgressRef.data,
    isLoading: false,
    isError: false,
  })) as unknown as typeof reactQueryModule.useQuery,
});

// Capture navigate() targets so the menu's destinations can be asserted
// without a live Router.
let navigateArgs: unknown[] = [];
stubModule("react-router", await import("react-router"), {
  useNavigate: () => (to: unknown) => {
    navigateArgs.push(to);
  },
});

// The menu owns when the chunk is warmed and when the dialog is mounted; the
// dialog's own lazy wiring is covered by `share-feedback-modal-lazy.test.tsx`.
const feedbackRef = { prefetches: 0 };
stubModule(
  "@/components/share-feedback-modal-lazy",
  await import("@/components/share-feedback-modal-lazy"),
  {
    ShareFeedbackModalLazy: ({ open }: { open: boolean }) =>
      open
        ? createElement("div", { "data-testid": "share-feedback-modal" })
        : createElement(Fragment),
    prefetchShareFeedbackModal: () => {
      feedbackRef.prefetches += 1;
    },
  },
);

// Records the paths the menu warms. Which chunks a path pulls in is
// `prefetch-route.test.ts`'s business; this suite owns only when the menu asks.
const prefetchedPaths: string[] = [];
stubModule("@/lib/prefetch-route", await import("@/lib/prefetch-route"), {
  prefetchRoute: (href?: string) => {
    prefetchedPaths.push(href ?? "");
  },
});

// The funnel emitter posts to the telemetry ingest, which has nowhere to go
// in a test process. What the menu owns is that opening the list emits the
// event at all, so the emitter is captured rather than run.
//
// `use-launch-activation-task.test.tsx` asserts on the same emitter, so this
// one has to be put back when the file is done with it.
const activationEvents: string[] = [];
stubModule(
  "@/utils/activation-telemetry",
  await import("@/utils/activation-telemetry"),
  {
    emitActivationEvent: (event: string) => {
      activationEvents.push(event);
    },
  },
);

const { PreferencesMenu } =
  await import("@/domains/chat/components/preferences-menu");

/** Opens the menu the way a touch user does, and returns the open surface. */
async function openMenu(): Promise<void> {
  isTouchMobileRef.value = true;
  render(<PreferencesMenu />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /Preferences/i }));
    await Promise.resolve();
  });
}

const ACTIVATION_ASSISTANT_ID = "asst-1";

function setActivationArm(arm: string): void {
  useClientFeatureFlagStore
    .getState()
    .setStringFlags({ experimentActivationChecklist20260910: arm }, null);
}

/** Puts the client on `arm` with a daemon new enough to serve the list. */
function enableActivationList(arm = "smb"): void {
  setActivationArm(arm);
  useResolvedAssistantsStore.setState({
    activeAssistantId: ACTIVATION_ASSISTANT_ID,
  });
  useAssistantIdentityStore
    .getState()
    .setIdentity("Vel", MIN_VERSION, ACTIVATION_ASSISTANT_ID);
}

beforeEach(() => {
  navigateArgs = [];
  activationEvents.length = 0;
  activationProgressRef.data = undefined;
  setActivationArm("off");
  useAssistantIdentityStore.getState().clearIdentity();
  useResolvedAssistantsStore.setState({ activeAssistantId: null });
  isTouchMobileRef.value = false;
  authRef.isAuthenticated = true;
  authRef.user = {
    kind: "platform",
    id: "u1",
    email: "user@example.com",
    isStaff: false,
    username: null,
    firstName: "",
    lastName: "",
  };
  feedbackRef.prefetches = 0;
  prefetchedPaths.length = 0;
});

afterEach(() => {
  cleanup();
});

describe("PreferencesMenu", () => {
  test("renders nothing when not logged in", () => {
    authRef.isAuthenticated = false;
    const html = renderToStaticMarkup(createElement(PreferencesMenu));
    expect(html).toBe("");
  });

  // A platform account with every identity field populated is the case most
  // able to leak one into the trigger, so it is the one asserted against.
  test("labels the trigger 'Preferences', never the account identity", () => {
    authRef.user = {
      kind: "platform",
      id: "u1",
      email: "user@example.com",
      isStaff: false,
      username: "jdoe",
      firstName: "Jane",
      lastName: "Doe",
    };
    const html = renderToStaticMarkup(createElement(PreferencesMenu));
    expect(html).toContain("Preferences");
    expect(html).not.toContain("Jane Doe");
    expect(html).not.toContain("jdoe");
    expect(html).not.toContain("user@example.com");
  });

  test("labels the trigger 'Preferences' for the local gateway user", () => {
    // Mirrors GATEWAY_LOCAL_USER: name fields are populated but identify no
    // real account, so they must not surface as a profile.
    authRef.user = {
      kind: "local",
      id: "gateway-local",
      email: null,
      isStaff: false,
      username: "local",
      firstName: "Local",
      lastName: "User",
    };
    const html = renderToStaticMarkup(createElement(PreferencesMenu));
    expect(html).toContain("Preferences");
    expect(html).not.toContain("Local User");
  });

  test("desktop renders trigger (Popover surface)", () => {
    isTouchMobileRef.value = false;
    const html = renderToStaticMarkup(createElement(PreferencesMenu));
    expect(html).toContain("Preferences");
  });

  test("mobile renders trigger (BottomSheet surface)", () => {
    isTouchMobileRef.value = true;
    const html = renderToStaticMarkup(createElement(PreferencesMenu));
    expect(html).toContain("Preferences");
  });

  /* The collapsed rail fits one tile and a pill is sized by its content, so a
     labelled trigger rendered there is clipped mid-word. The tile is not that
     pill with `display:none` on its label: it is a fixed square centring its
     glyph, the same affordance the pinned apps and section tiles reduce to.

     The collapsed `SideMenu` is the whole input: the trigger reads the rail's
     state from that context and takes no prop for it, so this renders the
     component the way the sidebar does and cannot pass a value the menu
     disagrees with. Outside a rail it is an ordinary row, so a bare render
     would assert nothing. */
  function collapsedRailMarkup(): string {
    return renderToStaticMarkup(
      <SideMenu ariaLabel="Assistant navigation" variant="rail" collapsed>
        <SideMenu.Footer>
          <PreferencesMenu />
        </SideMenu.Footer>
      </SideMenu>,
    );
  }

  /** Text a sighted user would read, with every tag and attribute stripped. */
  function visibleText(html: string): string {
    return html.replace(/<[^>]*>/g, "").trim();
  }

  test("collapsed rail drops the label and centers the glyph in a fixed tile", () => {
    const html = collapsedRailMarkup();

    // Fixed square, centered in the rail column, fully rounded - not a
    // content-width capsule that the rail then crops.
    expect(html).toContain("size-[var(--side-menu-tile-size)]");
    expect(html).toContain("mx-auto");
    // Nothing to clip: the label is not rendered at all.
    expect(visibleText(html)).toBe("");
    // …and the control is still named, for assistive tech and the tooltip.
    expect(html).toContain('aria-label="Preferences"');
  });

  test("collapsed trigger stays a keyboard-reachable menu control", () => {
    const html = collapsedRailMarkup();

    // A real tab stop that announces what it opens. The rail's own
    // `aria-current` is for destinations; this opens a menu over the rail.
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain('aria-current="page"');
    expect(html).not.toContain('tabindex="-1"');
  });

  test("expanded rail keeps the labeled pill", () => {
    const html = renderToStaticMarkup(
      <SideMenu ariaLabel="Assistant navigation" variant="rail">
        <SideMenu.Footer>
          <PreferencesMenu />
        </SideMenu.Footer>
      </SideMenu>,
    );

    // The label is visible text here, not just an accessible name, and the
    // trigger is the content-sized pill it shares with the pinned apps.
    expect(visibleText(html)).toContain("Preferences");
    expect(html).toContain("w-fit");
    expect(html).not.toContain("size-[var(--side-menu-tile-size)]");
  });

  test("opening the menu warms the feedback chunk, once", async () => {
    expect(feedbackRef.prefetches).toBe(0);

    await openMenu();
    expect(feedbackRef.prefetches).toBe(1);

    // The menu closes here, which re-renders the component. The chunk is
    // cached after the first fetch, so a second warm buys nothing.
    await act(async () => {
      fireEvent.click(screen.getByText("Settings"));
      await Promise.resolve();
    });
    expect(feedbackRef.prefetches).toBe(1);
  });

  test("opening the menu warms the Settings route, once", async () => {
    expect(prefetchedPaths).toEqual([]);

    // GIVEN the menu opens, which is the first moment Settings is a plausible
    // next tap
    await openMenu();

    // THEN its route is warmed, so the two chunks it needs are usually in
    // hand before the tap that navigates to it
    expect(prefetchedPaths).toEqual([routes.settings.root]);

    // AND closing the menu does not ask again
    await act(async () => {
      fireEvent.click(screen.getByText("Settings"));
      await Promise.resolve();
    });
    expect(prefetchedPaths).toEqual([routes.settings.root]);
  });
});

describe("PreferencesMenu Inspiration List", () => {
  test("stays hidden while the activation arm is off", async () => {
    await openMenu();

    expect(screen.queryByText("Inspiration List")).toBeNull();
  });

  test("stays hidden against a daemon with no activation routes", async () => {
    setActivationArm("smb");
    useResolvedAssistantsStore.setState({
      activeAssistantId: ACTIVATION_ASSISTANT_ID,
    });
    useAssistantIdentityStore
      .getState()
      .setIdentity("Vel", "0.11.0", ACTIVATION_ASSISTANT_ID);
    await openMenu();

    // The page reads a resource that daemon does not serve, so the entry
    // point to it goes too.
    expect(screen.queryByText("Inspiration List")).toBeNull();
  });

  test("opens the list, records the visit, and closes the menu", async () => {
    enableActivationList();
    await openMenu();

    await act(async () => {
      fireEvent.click(screen.getByText("Inspiration List"));
      await Promise.resolve();
    });

    expect(navigateArgs).toEqual([routes.activationList]);
    expect(activationEvents).toEqual(["activation_list_opened"]);
    expect(screen.queryByText("Settings")).toBeNull();
  });

  // A frozen id from a newer client that this bundle has no catalog for must
  // not enable an empty list; the entry point stays hidden.
  test("hides the entry point when the frozen list is unknown here", async () => {
    enableActivationList("parent");
    activationProgressRef.data = {
      version: 1,
      listId: "mystery-list",
      modalDismissedAt: null,
      allDoneShownAt: null,
      tasks: {},
    };
    await openMenu();

    expect(screen.queryByText("Inspiration List")).toBeNull();
    expect(activationEvents).toEqual([]);
  });

  // The daemon freezes a list on the first write and the arm can be
  // re-bucketed after that, so the entry point follows the freeze. Which list
  // the event is filed under is `use-activation-enabled.test.tsx`'s to prove;
  // the emitter resolves it, and the menu tells it nothing.
  test("keeps the entry point on a frozen list the arm no longer names", async () => {
    enableActivationList("parent");
    activationProgressRef.data = {
      version: 1,
      listId: "smb",
      modalDismissedAt: null,
      allDoneShownAt: null,
      tasks: {},
    };
    await openMenu();

    await act(async () => {
      fireEvent.click(screen.getByText("Inspiration List"));
      await Promise.resolve();
    });

    expect(activationEvents).toEqual(["activation_list_opened"]);
  });

  test("sits above Share Feedback, as Figma orders the menu", async () => {
    enableActivationList();
    await openMenu();

    const list = screen.getByText("Inspiration List");
    const feedback = screen.getByText("Share Feedback");
    expect(
      list.compareDocumentPosition(feedback) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

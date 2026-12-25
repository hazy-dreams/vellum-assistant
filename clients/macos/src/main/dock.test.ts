import { beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";

import type { z } from "zod";

// Keep pure policy tests independent of Electron window state.
mock.module("./main-window", () => ({
  current: () => null,
  onMainWindowVisibilityChange: () => undefined,
}));

// `./avatar` and `./ipc` transitively reach `electron`'s `ipcMain`; stub the
// two seams `./dock` actually uses so the module loads without a real Electron
// runtime. `avatarBitmap` is the single knob the Dock-icon tests turn.
//
// Capture what `installDock` registers so the IPC tests can assert the
// renderer→main publish channels use the fire-and-forget `on` path (not the
// awaitable `handle`/`invoke` path) and exercise the payload schemas directly.
// The sender-origin guard inside the real `on`/`handle` is covered by
// `ipc.test.ts`, so it's intentionally absent here.
type Registration = {
  channel: string;
  schema: z.ZodType<unknown[]>;
  fn: (args: unknown[]) => void;
};
const onRegistrations: Registration[] = [];
const handleRegistrations: Registration[] = [];
mock.module("./ipc", () => ({
  on: (
    channel: string,
    schema: z.ZodType<unknown[]>,
    fn: (args: unknown[]) => void,
  ) => {
    onRegistrations.push({ channel, schema, fn });
  },
  handle: (
    channel: string,
    schema: z.ZodType<unknown[]>,
    fn: (args: unknown[]) => void,
  ) => {
    handleRegistrations.push({ channel, schema, fn });
  },
}));
mock.module("@vellumai/electron-desktop/avatar", () => ({
  onAvatarChange: () => () => undefined,
}));

type Assistants = Array<Record<string, unknown>>;
let lockfileListener: (lockfile: { assistants: Assistants }) => void;
mock.module("./lockfile-watcher.client", () => ({
  onLockfileChange: (listener: typeof lockfileListener) => {
    lockfileListener = listener;
    return () => undefined;
  },
}));
mock.module("@vellumai/local-mode", () => ({
  resolveLockfilePaths: () => ["/fake/.vellum.lock.json"],
  getLockfileData: () => ({
    ok: true as const,
    data: { assistants: [], activeAssistant: null },
  }),
}));

const avatarBitmapMock = mock((_size: number): Buffer | null => null);
mock.module("@vellumai/electron-desktop/avatar-image", () => ({
  avatarBitmap: avatarBitmapMock,
}));

// A resources path so the Dock's bundle-icon restore loads via
// `createFromPath` (the production path) rather than the empty-image dev
// fallback. `resourcesPath` is only defined inside a packaged Electron app, so
// define it here before importing `./dock`.
Object.defineProperty(process, "resourcesPath", {
  value: "/fake/Resources",
  writable: true,
});

const setIconMock = mock((_icon: unknown) => undefined);
const setBadgeMock = mock((_label: string) => undefined);
const dockShowMock = mock(() => Promise.resolve());
const dockHideMock = mock(() => undefined);
const setActivationPolicyMock = mock((_policy: string) => undefined);
const appOnMock = mock((_event: string, _listener: () => void) => undefined);
const createFromBitmapMock = mock((_buf: Buffer, _opts: unknown) => ({
  __kind: "bitmap",
}));
const createEmptyMock = mock(() => ({ __kind: "empty", isEmpty: () => true }));
// Stable reference for the resolved bundle icon so tests can assert identity.
const bundleImage = { __kind: "bundle", isEmpty: () => false };
const createFromPathMock = mock((_p: string) => bundleImage);
mock.module("electron", () => ({
  app: {
    dock: {
      setIcon: setIconMock,
      setBadge: setBadgeMock,
      show: dockShowMock,
      hide: dockHideMock,
    },
    setActivationPolicy: setActivationPolicyMock,
    on: appOnMock,
  },
  nativeImage: {
    createFromBitmap: createFromBitmapMock,
    createEmpty: createEmptyMock,
    createFromPath: createFromPathMock,
  },
}));

const {
  computePolicy,
  formatBadge,
  buildDockIcon,
  applyDockIcon,
  installDock,
  __resetForTesting,
} = await import("./dock");

// A 418×418 BGRA buffer the size `buildDockIcon` requests, so masking and
// compositing run over a real-sized canvas.
const DOCK_ICON_PX = 418;
const fakeAvatar = (): Buffer =>
  Buffer.alloc(DOCK_ICON_PX * DOCK_ICON_PX * 4, 255);

beforeEach(() => {
  __resetForTesting();
  avatarBitmapMock.mockReset();
  avatarBitmapMock.mockReturnValue(null);
  setIconMock.mockClear();
  createFromBitmapMock.mockClear();
  createEmptyMock.mockClear();
  createFromPathMock.mockClear();
  createFromPathMock.mockReturnValue(bundleImage);
});

describe("formatBadge", () => {
  test("returns empty string for zero", () => {
    expect(formatBadge(0)).toBe("");
  });

  test("returns empty string for negatives", () => {
    expect(formatBadge(-1)).toBe("");
    expect(formatBadge(-99)).toBe("");
  });

  test("returns empty string for NaN and ±Infinity", () => {
    expect(formatBadge(Number.NaN)).toBe("");
    expect(formatBadge(Number.POSITIVE_INFINITY)).toBe("");
    expect(formatBadge(Number.NEGATIVE_INFINITY)).toBe("");
  });

  test("passes through 1..99", () => {
    expect(formatBadge(1)).toBe("1");
    expect(formatBadge(42)).toBe("42");
    expect(formatBadge(99)).toBe("99");
  });

  test('truncates anything beyond 99 to "99+"', () => {
    expect(formatBadge(100)).toBe("99+");
    expect(formatBadge(1_000_000)).toBe("99+");
  });

  test("floors fractional counts in the 1..99 range", () => {
    expect(formatBadge(2.9)).toBe("2");
    expect(formatBadge(98.7)).toBe("98");
  });

  test('anything strictly greater than 99 truncates to "99+" before flooring', () => {
    // 99.0001 fails the `count > 99` check and bypasses `Math.floor`,
    // landing on `"99+"`. This is intentional — Swift Vellum caps at 99
    // and matching its cap avoids visual jitter at the boundary.
    expect(formatBadge(99.0001)).toBe("99+");
    expect(formatBadge(99.9)).toBe("99+");
  });
});

describe("computePolicy", () => {
  test("regular while the main window is visible (signed out, gate off)", () => {
    expect(computePolicy(true, false, false)).toBe("regular");
  });

  test("regular while signed in even when the main window is hidden", () => {
    expect(computePolicy(false, true, false)).toBe("regular");
    expect(computePolicy(false, true, true)).toBe("regular");
  });

  test("regular when signed out + main hidden AND accessory gate off", () => {
    expect(computePolicy(false, false, false)).toBe("regular");
  });

  test("accessory only when signed out + main hidden + gate on", () => {
    expect(computePolicy(false, false, true)).toBe("accessory");
  });

  test("main-window visibility overrides every other signal", () => {
    expect(computePolicy(true, false, true)).toBe("regular");
    expect(computePolicy(true, true, true)).toBe("regular");
  });
});

describe("buildDockIcon", () => {
  test("returns null when no avatar is cached, leaving the bundle icon in place", () => {
    avatarBitmapMock.mockReturnValue(null);
    expect(buildDockIcon()).toBeNull();
    expect(createFromBitmapMock).not.toHaveBeenCalled();
  });

  test("masks and composites the avatar into a 512px canvas when one exists", () => {
    avatarBitmapMock.mockReturnValue(fakeAvatar());
    const icon = buildDockIcon();

    expect(icon).not.toBeNull();
    expect(createFromBitmapMock).toHaveBeenCalledTimes(1);
    expect(avatarBitmapMock).toHaveBeenCalledWith(DOCK_ICON_PX);
    // The composited canvas is the padded 512px square, not the 418px artwork.
    const [, opts] = createFromBitmapMock.mock.calls[0]!;
    expect(opts).toEqual({ width: 512, height: 512 });
  });
});

describe("applyDockIcon", () => {
  test("sets the masked avatar icon when one is available", () => {
    avatarBitmapMock.mockReturnValue(fakeAvatar());
    applyDockIcon();
    expect(setIconMock).toHaveBeenCalledTimes(1);
    expect(setIconMock).toHaveBeenCalledWith({ __kind: "bitmap" });
  });

  test("never touches the Dock icon before an avatar is ever set", () => {
    avatarBitmapMock.mockReturnValue(null);
    applyDockIcon();
    expect(setIconMock).not.toHaveBeenCalled();
  });

  test("restores the bundled app icon once a previously-set avatar is cleared", () => {
    avatarBitmapMock.mockReturnValue(fakeAvatar());
    applyDockIcon();
    setIconMock.mockClear();

    // Avatar cleared after one was applied → re-apply the bundled app icon
    // (not an empty image, which would blank the Dock tile).
    avatarBitmapMock.mockReturnValue(null);
    applyDockIcon();
    expect(createFromPathMock).toHaveBeenCalledTimes(1);
    expect(setIconMock).toHaveBeenCalledWith(bundleImage);
    expect(createEmptyMock).not.toHaveBeenCalled();

    // A second clear is a no-op: the bundled icon is already in place.
    setIconMock.mockClear();
    applyDockIcon();
    expect(setIconMock).not.toHaveBeenCalled();
  });

  test("leaves the Dock icon in place on clear when the bundle icon can't be resolved (dev)", () => {
    // `bun run dev` runs against Electron's default icon with no bundled
    // `.icns` at the resources path — `createFromPath` returns an empty image.
    createFromPathMock.mockReturnValue({
      __kind: "empty",
      isEmpty: () => true,
    });

    avatarBitmapMock.mockReturnValue(fakeAvatar());
    applyDockIcon();
    setIconMock.mockClear();

    avatarBitmapMock.mockReturnValue(null);
    applyDockIcon();
    // No blanking: better to leave the last avatar than show an empty tile.
    expect(setIconMock).not.toHaveBeenCalled();
  });
});

describe("installDock IPC registration", () => {
  // `installDock` is guarded by a module-level `installed` flag, so it can
  // only register once across the whole file. Install once here and assert
  // against the captured registrations.
  beforeAll(() => {
    installDock();
    // Idempotent — a second call must not double-register.
    installDock();
  });

  test("publishes dock badge over fire-and-forget `on`, never awaitable `handle`/`invoke`", () => {
    // GIVEN installDock has been called
    // WHEN we inspect the registrations
    // THEN only setBadge uses the IPC `on` path (signed-in is derived
    //   from the lockfile, not IPC)
    expect(handleRegistrations).toHaveLength(0);

    const channels = onRegistrations.map((r) => r.channel);
    expect(channels.filter((c) => c === "vellum:dock:setBadge")).toHaveLength(
      1,
    );
  });

  test("the setBadge schema accepts a single number and rejects anything else", () => {
    // GIVEN the setBadge IPC registration
    const schema = onRegistrations.find(
      (r) => r.channel === "vellum:dock:setBadge",
    )!.schema;

    // WHEN we parse valid and invalid payloads
    // THEN numbers pass, everything else rejects
    expect(schema.safeParse([5]).success).toBe(true);
    expect(schema.safeParse([0]).success).toBe(true);
    expect(schema.safeParse([]).success).toBe(false);
    expect(schema.safeParse(["5"]).success).toBe(false);
    expect(schema.safeParse([1, 2]).success).toBe(false);
  });

  test("a published badge count is formatted onto the Dock", () => {
    // GIVEN the setBadge IPC handler
    const fn = onRegistrations.find(
      (r) => r.channel === "vellum:dock:setBadge",
    )!.fn;
    setBadgeMock.mockClear();

    // WHEN a positive count is published
    fn([42]);

    // THEN it is formatted onto the Dock
    expect(setBadgeMock).toHaveBeenLastCalledWith("42");

    // AND a non-positive count clears the badge (matches `formatBadge`)
    fn([0]);
    expect(setBadgeMock).toHaveBeenLastCalledWith("");
  });
});

describe("lockfile-driven signed-in state", () => {
  const assistants = [{ assistantId: "local-1", cloud: "local" }];
  const publishBadge = (count: number): void => {
    onRegistrations
      .find((r) => r.channel === "vellum:dock:setBadge")!
      .fn([count]);
    setBadgeMock.mockClear();
  };

  test("removing the last assistant clears the badge", () => {
    lockfileListener({ assistants });
    publishBadge(5);

    lockfileListener({ assistants: [] });

    expect(setBadgeMock).toHaveBeenCalledWith("");
  });

  test("a change that keeps an assistant leaves the badge alone", () => {
    lockfileListener({ assistants });
    publishBadge(3);

    lockfileListener({ assistants: [...assistants, ...assistants] });

    expect(setBadgeMock).not.toHaveBeenCalled();
  });
});

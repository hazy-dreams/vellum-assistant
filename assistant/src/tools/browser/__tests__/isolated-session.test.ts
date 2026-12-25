import { afterEach, expect, test } from "bun:test";

import { browserManager, setLaunchFn } from "../browser-manager.js";

type Launch = NonNullable<Parameters<typeof setLaunchFn>[0]>;
type Context = Awaited<ReturnType<Launch>>;
type Page = Awaited<ReturnType<Context["newPage"]>>;

function fakePage(): Page {
  let closed = false;
  return {
    isClosed: () => closed,
    close: async () => {
      closed = true;
    },
    on: () => {},
    context: () => ({
      newCDPSession: async () => {
        throw new Error("no window");
      },
    }),
  } as unknown as Page;
}

afterEach(async () => {
  await browserManager.closeAllPages();
  setLaunchFn(null);
});

test("an isolated session never opens a page in the browser profile", async () => {
  const opened: string[] = [];
  setLaunchFn(async () => ({
    newPage: async () => {
      opened.push("profile");
      return fakePage();
    },
    browser: () => ({
      newPage: async () => {
        opened.push("separate");
        return fakePage();
      },
    }),
    close: async () => {},
  }));

  browserManager.isolateSession("helper");
  await browserManager.getOrCreateSessionPage("mine");
  await browserManager.getOrCreateSessionPage("helper");
  await browserManager.closeSessionPage("helper");
  await browserManager.getOrCreateSessionPage("helper");
  expect(opened).toEqual(["profile", "separate", "separate"]);
});

test("an isolated session fails rather than share the profile", async () => {
  setLaunchFn(async () => ({
    newPage: async () => fakePage(),
    browser: () => null,
    close: async () => {},
  }));
  browserManager.isolateSession("helper");
  await expect(browserManager.getOrCreateSessionPage("helper")).rejects.toThrow(
    "without its logins",
  );
});

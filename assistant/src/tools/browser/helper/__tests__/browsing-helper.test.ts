import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";

import type { SubagentConfig } from "../../../../subagent/types.js";
import type { ToolContext, ToolExecutionResult } from "../../../types.js";

const calls: {
  operation: string;
  input: Record<string, unknown>;
  conversationId: string;
  browsingHelper?: boolean;
}[] = [];
let runOperation = async (): Promise<ToolExecutionResult> => ({
  content: "done",
  isError: false,
});

mock.module("../../../../browser/operations.js", () => ({
  executeBrowserOperation: async (
    operation: string,
    input: Record<string, unknown>,
    context: ToolContext & { browsingHelper?: boolean },
  ) => {
    calls.push({
      operation,
      input,
      conversationId: context.conversationId,
      browsingHelper: context.browsingHelper,
    });
    return runOperation();
  },
}));

let buttonName = "";
mock.module("../../cdp-client/factory.js", () => ({
  getCdpClient: () => ({
    send: async (method: string) =>
      method === "DOM.resolveNode"
        ? { object: { objectId: "button" } }
        : { result: { value: buttonName } },
    dispose: () => {},
  }),
}));

mock.module("../../page-view.js", () => ({
  waitForPageToSettle: async () => {},
  tryDescribePage: async () => "[what changed]",
}));

const { getSubagentManager } = await import("../../../../subagent/index.js");
const { browserManager } = await import("../../browser-manager.js");
const { browseTool } = await import("../browse-tool.js");
const { browserTool } = await import("../browser-tool.js");
const {
  assignHelperPage,
  closeUnusedHelperPages,
  createHelperPage,
  helperPageNote,
  helperPageState,
  releaseHelperPage,
} = await import("../helper-pages.js");

const openPages = new Set<string>();
const spies = [
  spyOn(browserManager, "hasPage").mockImplementation((key) =>
    openPages.has(key),
  ),
  spyOn(browserManager, "closeSessionPage").mockImplementation(async (key) => {
    openPages.delete(key);
  }),
  spyOn(browserManager, "resolveSnapshotBackendNodeId").mockImplementation(
    () => 7,
  ),
];
afterAll(() => {
  for (const spy of spies) {
    spy.mockRestore();
  }
});

beforeEach(() => {
  calls.length = 0;
  openPages.clear();
  buttonName = "";
  runOperation = async () => ({ content: "done", isError: false });
});

const context = (extra: Partial<ToolContext> = {}): ToolContext => ({
  workingDir: "/tmp",
  conversationId: "owner-chat",
  trustClass: "guardian",
  sendToClient: () => {},
  ...extra,
});

/** A page that a helper is working on in conversation "helper". */
function pageInUse(): string {
  const page = createHelperPage();
  assignHelperPage(page, "helper");
  openPages.add(`browser-cli:${page}`);
  return page;
}

describe("helper pages", () => {
  test("a page is busy while its helper runs and open afterwards", () => {
    const page = createHelperPage();
    expect(helperPageState(page)).toBe("busy");

    assignHelperPage(page, "helper");
    openPages.add(`browser-cli:${page}`);
    expect(helperPageState(page)).toBe("busy");

    releaseHelperPage(page);
    expect(helperPageState(page)).toBe("open");
    expect(helperPageNote(page)).toContain(
      `assistant browser --browser-mode local --session ${page} extract`,
    );

    openPages.clear();
    expect(helperPageState(page)).toBe("gone");
    expect(helperPageNote(page)).toBe("It left no page open.");
  });

  test("closes pages nobody has used for a day, but never one in use", async () => {
    const unused = pageInUse();
    releaseHelperPage(unused);
    const used = pageInUse();
    const now = spyOn(Date, "now").mockReturnValue(
      Date.now() + 25 * 60 * 60 * 1000,
    );
    try {
      await closeUnusedHelperPages();
    } finally {
      now.mockRestore();
    }
    expect(helperPageState(unused)).toBe("gone");
    expect(helperPageState(used)).toBe("busy");
    releaseHelperPage(used);
  });
});

describe("browse", () => {
  const manager = getSubagentManager();
  let spawned: SubagentConfig[] = [];
  let spawn: ReturnType<typeof spyOn<typeof manager, "spawn">>;

  beforeEach(() => {
    spawned = [];
    spawn = spyOn(manager, "spawn").mockImplementation(async (config) => {
      spawned.push(config as SubagentConfig);
      return "helper-1";
    });
  });
  afterEach(() => {
    spawn.mockRestore();
  });

  test("starts a helper on a page of its own", async () => {
    const result = await browseTool.execute(
      { task: "Find the price of a blue mug" },
      context(),
    );
    expect(result.isError).toBe(false);
    const { page, subagentId } = JSON.parse(result.content);
    expect(subagentId).toBe("helper-1");
    expect(page).toMatch(/^browse-/);
    expect(spawned[0]).toMatchObject({
      parentConversationId: "owner-chat",
      role: "browser",
      browserPage: page,
      sendResultToUser: false,
    });
    expect(spawned[0]!.requestText).toMatch(
      /^Today is .+\n\nFind the price of a blue mug$/,
    );
  });

  test("goes back to an open page, and refuses one that is busy or gone", async () => {
    const page = pageInUse();
    const again = () =>
      browseTool.execute({ task: "Pick the large one", page }, context());

    expect(await again()).toMatchObject({ isError: true });
    expect(spawned).toHaveLength(0);

    releaseHelperPage(page);
    expect(JSON.parse((await again()).content).page).toBe(page);
    expect(spawned[0]!.requestText).toContain("already open");

    openPages.clear();
    expect(await again()).toMatchObject({ isError: true });
    expect(spawned).toHaveLength(1);
  });

  test("two calls at once can't both take the same page", async () => {
    const page = pageInUse();
    releaseHelperPage(page);
    const results = await Promise.all(
      ["Pick the large one", "Pick the small one"].map((task) =>
        browseTool.execute({ task, page }, context()),
      ),
    );
    expect(results.map((result) => result.isError)).toEqual([false, true]);
    expect(spawned).toHaveLength(1);
  });

  test("gives the page back when no helper could be started", async () => {
    const page = pageInUse();
    releaseHelperPage(page);
    spawn.mockImplementation(async () => {
      throw new Error("too many helpers");
    });
    const result = await browseTool.execute({ task: "Look", page }, context());
    expect(result.isError).toBe(true);
    expect(helperPageState(page)).toBe("open");
  });

  test("works only for the owner", async () => {
    const result = await browseTool.execute(
      { task: "Find a mug" },
      context({ trustClass: "trusted_contact" }),
    );
    expect(result.isError).toBe(true);
    expect(spawned).toHaveLength(0);
  });
});

describe("browser", () => {
  const helper = context({ conversationId: "helper" });
  let page = "";
  beforeEach(() => {
    page = pageInUse();
  });
  afterEach(() => {
    releaseHelperPage(page);
  });

  test("acts on the helper's own page and reports what changed", async () => {
    const result = await browserTool.execute(
      { action: "click", element_id: "e3" },
      helper,
    );
    expect(result).toEqual({ content: "done\n[what changed]", isError: false });
    expect(calls).toEqual([
      {
        operation: "click",
        input: { element_id: "e3", browser_mode: "local" },
        conversationId: `browser-cli:${page}`,
        browsingHelper: true,
      },
    ]);
  });

  test("drops options the helper isn't offered", async () => {
    await browserTool.execute(
      {
        action: "navigate",
        url: "https://example.com",
        allow_private_network: true,
        use_active_tab: true,
        target_client_id: "someone",
        browser_mode: "extension",
      },
      helper,
    );
    expect(calls[0]!.input).toEqual({
      url: "https://example.com",
      browser_mode: "local",
    });
  });

  test.each(["fill_credential", "close", "attach", "status"])(
    "has no %s action",
    async (action) => {
      expect((await browserTool.execute({ action }, helper)).isError).toBe(
        true,
      );
      expect(calls).toHaveLength(0);
    },
  );

  test("does nothing outside a helper", async () => {
    const result = await browserTool.execute({ action: "snapshot" }, context());
    expect(result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  test.each([
    { action: "click", element_id: "e9" },
    { action: "press_key", key: "Enter" },
    { action: "press_key", key: "Space", element_id: "e9" },
    { action: "type", text: "1234", element_id: "e9", press_enter: true },
  ])("%j doesn't press a final order button", async (input) => {
    buttonName = "Place your order";
    const result = await browserTool.execute(input, helper);
    expect(result.isError).toBe(true);
    expect(result.content).toContain("Not pressed");
    expect(calls).toHaveLength(0);
  });

  test("typing without Enter is allowed next to an order button", async () => {
    buttonName = "Place your order";
    await browserTool.execute(
      { action: "type", text: "Ada", element_id: "e2" },
      helper,
    );
    expect(calls).toHaveLength(1);
  });

  test("actions sent together happen one after another", async () => {
    let running = 0;
    let most = 0;
    runOperation = async () => {
      running++;
      most = Math.max(most, running);
      await Bun.sleep(5);
      running--;
      return { content: "done", isError: false };
    };
    await Promise.all(
      ["e1", "e2", "e3"].map((element_id) =>
        browserTool.execute({ action: "click", element_id }, helper),
      ),
    );
    expect(most).toBe(1);
    expect(calls.map((call) => call.input.element_id)).toEqual([
      "e1",
      "e2",
      "e3",
    ]);
  });
});

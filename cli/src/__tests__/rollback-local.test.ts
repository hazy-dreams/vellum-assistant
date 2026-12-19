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

import type { AssistantEntry } from "../lib/assistant-config.js";
import * as assistantConfig from "../lib/assistant-config.js";
import * as localRuntimeReleases from "../lib/local-runtime-releases.js";
import * as upgradeLifecycle from "../lib/upgrade-lifecycle.js";

const realAssistantConfig = { ...assistantConfig };
const realLocalRuntimeReleases = { ...localRuntimeReleases };
const realUpgradeLifecycle = { ...upgradeLifecycle };

const findAssistantByNameMock =
  mock<typeof assistantConfig.findAssistantByName>();
const getActiveAssistantMock = mock<typeof assistantConfig.getActiveAssistant>(
  () => "local-assistant",
);
const loadAllAssistantsMock = mock<typeof assistantConfig.loadAllAssistants>(
  () => [],
);

mock.module("../lib/assistant-config", () => ({
  ...realAssistantConfig,
  findAssistantByName: findAssistantByNameMock,
  getActiveAssistant: getActiveAssistantMock,
  loadAllAssistants: loadAllAssistantsMock,
  saveAssistantEntry: () => {},
}));

const switchLocalRuntimeMock = mock<
  typeof localRuntimeReleases.switchLocalRuntime
>(async () => true);

mock.module("../lib/local-runtime-releases.js", () => ({
  ...realLocalRuntimeReleases,
  switchLocalRuntime: switchLocalRuntimeMock,
}));

const broadcastUpgradeEventMock = mock<
  typeof upgradeLifecycle.broadcastUpgradeEvent
>(async () => {});
const commitWorkspaceViaGatewayMock = mock<
  typeof upgradeLifecycle.commitWorkspaceViaGateway
>(async () => {});
const rollbackMigrationsMock = mock<typeof upgradeLifecycle.rollbackMigrations>(
  async () => true,
);

mock.module("../lib/upgrade-lifecycle.js", () => ({
  ...realUpgradeLifecycle,
  broadcastUpgradeEvent: broadcastUpgradeEventMock,
  commitWorkspaceViaGateway: commitWorkspaceViaGatewayMock,
  rollbackMigrations: rollbackMigrationsMock,
}));

const { rollback } = await import("../commands/rollback.js");

const LIVE = { version: "v1.1.0", installDir: "/runtimes/1.1.0" };
const PREVIOUS = { version: "v1.0.0", installDir: "/runtimes/1.0.0" };

let originalArgv: string[];
let consoleLogSpy: ReturnType<typeof spyOn>;
let consoleErrorSpy: ReturnType<typeof spyOn>;
let exitSpy: ReturnType<typeof spyOn>;

function makeLocalEntry({ keepsPrevious = true } = {}): AssistantEntry {
  return {
    assistantId: "local-assistant",
    runtimeUrl: "http://lan.local:7830",
    localUrl: "http://127.0.0.1:7830",
    cloud: "local",
    resources: {
      instanceDir: "/instance",
      daemonPort: 7821,
      gatewayPort: 7830,
      qdrantPort: 6333,
      cesPort: 7822,
      runtimeVersion: LIVE.version,
      runtimeInstallDir: LIVE.installDir,
      previousRuntime: keepsPrevious ? PREVIOUS : undefined,
    },
    previousVersion: "v1.0.0",
    previousDbMigrationVersion: 12,
    previousWorkspaceMigrationId: "011-test",
    preUpgradeBackupPath: "/tmp/local-pre-upgrade.vbundle",
  };
}

function useEntry(entry: AssistantEntry): void {
  findAssistantByNameMock.mockReturnValue(entry);
  loadAllAssistantsMock.mockReturnValue([entry]);
}

beforeEach(() => {
  originalArgv = [...process.argv];
  process.argv = ["bun", "vellum", "rollback", "local-assistant"];
  consoleLogSpy = spyOn(console, "log").mockImplementation(() => {});
  consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
  exitSpy = spyOn(process, "exit").mockImplementation((code?: number) => {
    throw new Error(`process.exit(${code})`);
  });
  findAssistantByNameMock.mockReset();
  getActiveAssistantMock.mockReset();
  getActiveAssistantMock.mockReturnValue("local-assistant");
  loadAllAssistantsMock.mockReset();
  useEntry(makeLocalEntry());
  switchLocalRuntimeMock.mockReset();
  switchLocalRuntimeMock.mockResolvedValue(true);
  broadcastUpgradeEventMock.mockReset();
  commitWorkspaceViaGatewayMock.mockReset();
  rollbackMigrationsMock.mockReset();
  rollbackMigrationsMock.mockResolvedValue(true);
});

afterEach(() => {
  process.argv = originalArgv;
  consoleLogSpy.mockRestore();
  consoleErrorSpy.mockRestore();
  exitSpy.mockRestore();
});

afterAll(() => {
  mock.module("../lib/assistant-config", () => realAssistantConfig);
  mock.module(
    "../lib/local-runtime-releases.js",
    () => realLocalRuntimeReleases,
  );
  mock.module("../lib/upgrade-lifecycle.js", () => realUpgradeLifecycle);
});

describe("vellum rollback local", () => {
  test("reverts migrations, then swaps the live and previous runtimes", async () => {
    await rollback();

    expect(rollbackMigrationsMock).toHaveBeenCalledWith(
      "http://127.0.0.1:7830",
      "local-assistant",
      12,
      "011-test",
    );
    expect(rollbackMigrationsMock.mock.invocationCallOrder[0]).toBeLessThan(
      switchLocalRuntimeMock.mock.invocationCallOrder[0],
    );
    expect(switchLocalRuntimeMock).toHaveBeenCalledTimes(1);
    expect(switchLocalRuntimeMock).toHaveBeenCalledWith(
      "local-assistant",
      PREVIOUS,
      LIVE,
      {
        previousVersion: "v1.1.0",
        previousDbMigrationVersion: 12,
        previousWorkspaceMigrationId: "011-test",
        preUpgradeBackupPath: "/tmp/local-pre-upgrade.vbundle",
      },
    );
    expect(exitSpy).not.toHaveBeenCalled();
  });

  test("reverts to the pre-upgrade migration state on every swap", async () => {
    let entry = makeLocalEntry();
    switchLocalRuntimeMock.mockImplementation(
      async (_id, next, previous, state) => {
        entry = {
          ...entry,
          ...state,
          resources: {
            ...entry.resources!,
            runtimeVersion: next.version,
            runtimeInstallDir: next.installDir,
            previousRuntime: previous,
          },
        };
        return true;
      },
    );

    for (const _ of [1, 2, 3]) {
      useEntry(entry);
      await rollback();
    }

    expect(entry.resources?.runtimeInstallDir).toBe(PREVIOUS.installDir);
    expect(rollbackMigrationsMock).toHaveBeenCalledTimes(3);
    for (const call of rollbackMigrationsMock.mock.calls) {
      expect(call.slice(2)).toEqual([12, "011-test"]);
    }
  });

  test("accepts --version only for the kept previous version", async () => {
    process.argv.push("--version", "1.0.0");
    await rollback();
    expect(switchLocalRuntimeMock).toHaveBeenCalledTimes(1);

    switchLocalRuntimeMock.mockClear();
    process.argv = [
      "bun",
      "vellum",
      "rollback",
      "local-assistant",
      "--version",
      "v0.9.0",
    ];
    await expect(rollback()).rejects.toThrow("process.exit(1)");
    expect(switchLocalRuntimeMock).not.toHaveBeenCalled();
    expect(rollbackMigrationsMock).toHaveBeenCalledTimes(1);
  });

  test("stays on the live version when reverting the database fails", async () => {
    rollbackMigrationsMock.mockResolvedValueOnce(false);

    await expect(rollback()).rejects.toThrow("process.exit(1)");
    expect(switchLocalRuntimeMock).not.toHaveBeenCalled();
    expect(broadcastUpgradeEventMock).toHaveBeenLastCalledWith(
      "http://127.0.0.1:7830",
      "local-assistant",
      expect.objectContaining({ type: "complete", success: false }),
    );
  });

  test("fails without touching anything when no previous version is kept", async () => {
    useEntry(makeLocalEntry({ keepsPrevious: false }));

    await expect(rollback()).rejects.toThrow("process.exit(1)");
    expect(rollbackMigrationsMock).not.toHaveBeenCalled();
    expect(switchLocalRuntimeMock).not.toHaveBeenCalled();
  });

  test("switches back to the live version when the previous one does not become ready", async () => {
    switchLocalRuntimeMock.mockResolvedValueOnce(false);

    await expect(rollback()).rejects.toThrow("process.exit(1)");
    expect(switchLocalRuntimeMock).toHaveBeenCalledTimes(2);
    expect(switchLocalRuntimeMock.mock.calls[1]).toEqual([
      "local-assistant",
      LIVE,
      PREVIOUS,
      {
        previousVersion: "v1.0.0",
        previousDbMigrationVersion: 12,
        previousWorkspaceMigrationId: "011-test",
        preUpgradeBackupPath: "/tmp/local-pre-upgrade.vbundle",
      },
    ]);
  });
});

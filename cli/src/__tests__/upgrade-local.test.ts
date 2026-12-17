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
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AssistantEntry } from "../lib/assistant-config.js";
import * as assistantConfig from "../lib/assistant-config.js";
import * as backupOps from "../lib/backup-ops.js";
import * as localRuntimeReleases from "../lib/local-runtime-releases.js";
import * as loopbackFetch from "../lib/loopback-fetch.js";
import * as upgradeChecks from "../lib/upgrade-checks.js";
import * as upgradeLifecycle from "../lib/upgrade-lifecycle.js";
import * as sleepCommand from "../commands/sleep.js";

const realAssistantConfig = { ...assistantConfig };
const realBackupOps = { ...backupOps };
const realLocalRuntimeReleases = { ...localRuntimeReleases };
const realLoopbackFetch = { ...loopbackFetch };
const realUpgradeLifecycle = { ...upgradeLifecycle };
const realUpgradeChecks = { ...upgradeChecks };
const realSleepCommand = { ...sleepCommand };

const findAssistantByNameMock =
  mock<typeof assistantConfig.findAssistantByName>();
const lookupAssistantByIdentifierMock =
  mock<typeof assistantConfig.lookupAssistantByIdentifier>();
const getActiveAssistantMock = mock<typeof assistantConfig.getActiveAssistant>(
  () => "local-assistant",
);
const loadAllAssistantsMock = mock<typeof assistantConfig.loadAllAssistants>(
  () => [],
);
const saveAssistantEntryMock = mock<typeof assistantConfig.saveAssistantEntry>(
  () => {},
);

mock.module("../lib/assistant-config", () => ({
  ...realAssistantConfig,
  findAssistantByName: findAssistantByNameMock,
  lookupAssistantByIdentifier: lookupAssistantByIdentifierMock,
  getActiveAssistant: getActiveAssistantMock,
  loadAllAssistants: loadAllAssistantsMock,
  saveAssistantEntry: saveAssistantEntryMock,
}));

const createBackupMock = mock<typeof backupOps.createBackup>(
  async () => "/tmp/local-pre-upgrade.vbundle",
);
const pruneOldBackupsMock = mock<typeof backupOps.pruneOldBackups>(() => {});
const restoreBackupMock = mock<typeof backupOps.restoreBackup>(
  async () => true,
);

mock.module("../lib/backup-ops.js", () => ({
  ...realBackupOps,
  createBackup: createBackupMock,
  pruneOldBackups: pruneOldBackupsMock,
  restoreBackup: restoreBackupMock,
}));

const fetchLatestReleaseTagMock = mock<
  typeof localRuntimeReleases.fetchLatestReleaseTag
>(async () => "v1.1.0");
const installLocalRuntimeMock =
  mock<typeof localRuntimeReleases.installLocalRuntime>();
const switchLocalRuntimeMock = mock<
  typeof localRuntimeReleases.switchLocalRuntime
>(async () => true);
const prunableLocalRuntimesMock = mock<
  typeof localRuntimeReleases.prunableLocalRuntimes
>(() => []);
const pruneLocalRuntimesMock = mock<
  typeof localRuntimeReleases.pruneLocalRuntimes
>(() => []);

mock.module("../lib/local-runtime-releases.js", () => ({
  ...realLocalRuntimeReleases,
  fetchLatestReleaseTag: fetchLatestReleaseTagMock,
  installLocalRuntime: installLocalRuntimeMock,
  switchLocalRuntime: switchLocalRuntimeMock,
  prunableLocalRuntimes: prunableLocalRuntimesMock,
  pruneLocalRuntimes: pruneLocalRuntimesMock,
}));

const loopbackSafeFetchMock = mock<typeof loopbackFetch.loopbackSafeFetch>();

mock.module("../lib/loopback-fetch.js", () => ({
  ...realLoopbackFetch,
  loopbackSafeFetch: loopbackSafeFetchMock,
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

const captureUpgradeBaselineMock = mock<
  typeof upgradeChecks.captureUpgradeBaseline
>(async () => ({ webOrigins: [], readyChannels: [] }));
const findUpgradeRegressionsMock = mock<
  typeof upgradeChecks.findUpgradeRegressions
>(async () => []);

mock.module("../lib/upgrade-checks.js", () => ({
  ...realUpgradeChecks,
  captureUpgradeBaseline: captureUpgradeBaselineMock,
  findUpgradeRegressions: findUpgradeRegressionsMock,
}));

const runDrainPhaseMock = mock<typeof sleepCommand.runDrainPhase>(
  async () => "drained",
);

mock.module("../commands/sleep.js", () => ({
  ...realSleepCommand,
  runDrainPhase: runDrainPhaseMock,
}));

const { upgrade } = await import("../commands/upgrade.js");

const LIVE_DIR = "/runtimes/1.0.0";
const OLDER_DIR = "/runtimes/0.9.0";

let tempDir: string;
let originalArgv: string[];
let consoleLogSpy: ReturnType<typeof spyOn>;
let consoleWarnSpy: ReturnType<typeof spyOn>;
let consoleErrorSpy: ReturnType<typeof spyOn>;
let exitSpy: ReturnType<typeof spyOn>;

function makeLocalEntry(): AssistantEntry {
  tempDir = mkdtempSync(join(tmpdir(), "vellum-upgrade-local-test-"));
  mkdirSync(join(tempDir, ".vellum"), { recursive: true });
  return {
    assistantId: "local-assistant",
    runtimeUrl: "http://lan.local:7830",
    localUrl: "http://127.0.0.1:7830",
    cloud: "local",
    resources: {
      instanceDir: tempDir,
      daemonPort: 7821,
      gatewayPort: 7830,
      qdrantPort: 6333,
      cesPort: 7822,
      signingKey: "ab".repeat(32),
      runtimeVersion: "v1.0.0",
      runtimeInstallDir: LIVE_DIR,
      previousRuntime: { version: "v0.9.0", installDir: OLDER_DIR },
    },
    previousVersion: "v0.9.0",
    guardianBootstrapSecret: "existing-bootstrap-secret",
  };
}

function installDirFor(version: string): string {
  return join(tempDir, ".vellum", "runtime", version.replace(/^v/, ""));
}

function logText(): string {
  return consoleLogSpy.mock.calls.flat().join("\n");
}

beforeEach(() => {
  originalArgv = [...process.argv];
  tempDir = "";
  process.argv = ["bun", "vellum", "upgrade", "local-assistant"];

  consoleLogSpy = spyOn(console, "log").mockImplementation(() => {});
  consoleWarnSpy = spyOn(console, "warn").mockImplementation(() => {});
  consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
  exitSpy = spyOn(process, "exit").mockImplementation((code?: number) => {
    throw new Error(`process.exit(${code})`);
  });

  const entry = makeLocalEntry();
  findAssistantByNameMock.mockReset();
  findAssistantByNameMock.mockReturnValue(entry);
  lookupAssistantByIdentifierMock.mockReset();
  lookupAssistantByIdentifierMock.mockReturnValue({ status: "found", entry });
  getActiveAssistantMock.mockReset();
  getActiveAssistantMock.mockReturnValue("local-assistant");
  loadAllAssistantsMock.mockReset();
  loadAllAssistantsMock.mockReturnValue([entry]);
  saveAssistantEntryMock.mockReset();
  createBackupMock.mockReset();
  createBackupMock.mockResolvedValue("/tmp/local-pre-upgrade.vbundle");
  pruneOldBackupsMock.mockReset();
  restoreBackupMock.mockReset();
  restoreBackupMock.mockResolvedValue(true);
  fetchLatestReleaseTagMock.mockReset();
  fetchLatestReleaseTagMock.mockResolvedValue("v1.1.0");
  installLocalRuntimeMock.mockReset();
  installLocalRuntimeMock.mockImplementation(async (_resources, version) => ({
    version,
    installDir: installDirFor(version),
  }));
  switchLocalRuntimeMock.mockReset();
  switchLocalRuntimeMock.mockResolvedValue(true);
  prunableLocalRuntimesMock.mockReset();
  prunableLocalRuntimesMock.mockReturnValue([OLDER_DIR]);
  pruneLocalRuntimesMock.mockReset();
  pruneLocalRuntimesMock.mockReturnValue([OLDER_DIR]);
  loopbackSafeFetchMock.mockReset();
  loopbackSafeFetchMock.mockResolvedValue({
    ok: true,
    json: async () => ({
      version: "1.0.0",
      migrations: { dbVersion: 12, lastWorkspaceMigrationId: "011-test" },
    }),
  } as Response);
  broadcastUpgradeEventMock.mockReset();
  commitWorkspaceViaGatewayMock.mockReset();
  rollbackMigrationsMock.mockReset();
  rollbackMigrationsMock.mockResolvedValue(true);
  captureUpgradeBaselineMock.mockReset();
  captureUpgradeBaselineMock.mockResolvedValue({
    webOrigins: [],
    readyChannels: [],
  });
  findUpgradeRegressionsMock.mockReset();
  findUpgradeRegressionsMock.mockResolvedValue([]);
  runDrainPhaseMock.mockReset();
  runDrainPhaseMock.mockResolvedValue("drained");
});

afterEach(() => {
  process.argv = originalArgv;
  consoleLogSpy.mockRestore();
  consoleWarnSpy.mockRestore();
  consoleErrorSpy.mockRestore();
  exitSpy.mockRestore();
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

afterAll(() => {
  mock.module("../lib/assistant-config", () => realAssistantConfig);
  mock.module("../lib/backup-ops.js", () => realBackupOps);
  mock.module(
    "../lib/local-runtime-releases.js",
    () => realLocalRuntimeReleases,
  );
  mock.module("../lib/loopback-fetch.js", () => realLoopbackFetch);
  mock.module("../lib/upgrade-lifecycle.js", () => realUpgradeLifecycle);
  mock.module("../lib/upgrade-checks.js", () => realUpgradeChecks);
  mock.module("../commands/sleep.js", () => realSleepCommand);
});

describe("vellum upgrade local", () => {
  test("missing identity refuses before installing, backing up or switching", async () => {
    const entry = findAssistantByNameMock("local-assistant")!;
    delete entry.resources!.signingKey;

    await expect(upgrade()).rejects.toThrow("process.exit(1)");

    expect(installLocalRuntimeMock).not.toHaveBeenCalled();
    expect(createBackupMock).not.toHaveBeenCalled();
    expect(switchLocalRuntimeMock).not.toHaveBeenCalled();
    expect(saveAssistantEntryMock).not.toHaveBeenCalled();
  });

  test("installs the latest release, switches to it and keeps only it and the version it replaced", async () => {
    await upgrade();

    const newDir = installDirFor("v1.1.0");
    expect(fetchLatestReleaseTagMock).toHaveBeenCalledTimes(1);
    expect(installLocalRuntimeMock).toHaveBeenCalledWith(
      expect.objectContaining({ instanceDir: tempDir }),
      "v1.1.0",
      { force: false },
    );
    expect(createBackupMock).toHaveBeenCalledWith(
      "http://127.0.0.1:7830",
      "local-assistant",
      expect.objectContaining({ prefix: "local-assistant-pre-upgrade" }),
    );
    expect(switchLocalRuntimeMock).toHaveBeenCalledTimes(1);
    expect(switchLocalRuntimeMock).toHaveBeenCalledWith(
      "local-assistant",
      { version: "v1.1.0", installDir: newDir },
      { version: "v1.0.0", installDir: LIVE_DIR },
      {
        previousVersion: "v1.0.0",
        previousDbMigrationVersion: 12,
        previousWorkspaceMigrationId: "011-test",
        preUpgradeBackupPath: "/tmp/local-pre-upgrade.vbundle",
      },
    );
    expect(pruneLocalRuntimesMock).toHaveBeenCalledWith(
      expect.objectContaining({ instanceDir: tempDir }),
      [newDir, LIVE_DIR],
    );
    expect(pruneOldBackupsMock).toHaveBeenCalledWith("local-assistant", 1);
    expect(commitWorkspaceViaGatewayMock).toHaveBeenLastCalledWith(
      "http://127.0.0.1:7830",
      "local-assistant",
      expect.stringContaining("[upgrade] Complete: v1.0.0 → v1.1.0"),
    );
    expect(logText()).toContain("upgraded to v1.1.0");
  });

  test("normalizes an explicit --version to a release tag without looking up the latest", async () => {
    process.argv.push("--version", "1.0.5");

    await upgrade();

    expect(fetchLatestReleaseTagMock).not.toHaveBeenCalled();
    expect(installLocalRuntimeMock).toHaveBeenCalledWith(
      expect.anything(),
      "v1.0.5",
      { force: false },
    );
  });

  test("does nothing when already on the latest release", async () => {
    fetchLatestReleaseTagMock.mockResolvedValue("v1.0.0");

    await upgrade();

    expect(installLocalRuntimeMock).not.toHaveBeenCalled();
    expect(switchLocalRuntimeMock).not.toHaveBeenCalled();
    expect(logText()).toContain("Already on v1.0.0");
  });

  test("refuses an older release and points at rollback", async () => {
    process.argv.push("--version", "v0.9.5");

    await expect(upgrade()).rejects.toThrow("process.exit(1)");

    expect(installLocalRuntimeMock).not.toHaveBeenCalled();
    expect(consoleErrorSpy.mock.calls.flat().join("\n")).toContain(
      "vellum rollback",
    );
  });

  test("--dry-run builds and checks the release but switches, backs up and deletes nothing", async () => {
    process.argv.push("--dry-run");

    await upgrade();

    expect(installLocalRuntimeMock).toHaveBeenCalledTimes(1);
    expect(createBackupMock).not.toHaveBeenCalled();
    expect(broadcastUpgradeEventMock).not.toHaveBeenCalled();
    expect(switchLocalRuntimeMock).not.toHaveBeenCalled();
    expect(pruneLocalRuntimesMock).not.toHaveBeenCalled();
    expect(saveAssistantEntryMock).not.toHaveBeenCalled();
    expect(logText()).toContain(OLDER_DIR);
  });

  test("waits for the assistant to go idle before the backup, and checks the new version after the switch", async () => {
    const baseline = {
      webOrigins: ["http://127.0.0.1:7840"],
      readyChannels: ["imessage"],
    };
    captureUpgradeBaselineMock.mockResolvedValue(baseline);

    await upgrade();

    expect(runDrainPhaseMock).toHaveBeenCalledWith(
      expect.objectContaining({ assistantId: "local-assistant" }),
      expect.any(String),
      10 * 60_000,
    );
    expect(captureUpgradeBaselineMock.mock.invocationCallOrder[0]).toBeLessThan(
      switchLocalRuntimeMock.mock.invocationCallOrder[0],
    );
    expect(runDrainPhaseMock.mock.invocationCallOrder[0]).toBeLessThan(
      createBackupMock.mock.invocationCallOrder[0],
    );
    expect(findUpgradeRegressionsMock).toHaveBeenCalledWith(
      expect.objectContaining({ assistantId: "local-assistant" }),
      baseline,
      join(installDirFor("v1.1.0"), "clients", "web", "dist"),
    );
    expect(switchLocalRuntimeMock).toHaveBeenCalledTimes(1);
  });

  test("stops before the backup when the idle wait is cancelled", async () => {
    runDrainPhaseMock.mockResolvedValue("cancelled");

    await expect(upgrade()).rejects.toThrow();

    expect(exitSpy.mock.calls[0]).toEqual([130]);
    expect(createBackupMock).not.toHaveBeenCalled();
    expect(commitWorkspaceViaGatewayMock).not.toHaveBeenCalled();
    expect(switchLocalRuntimeMock).not.toHaveBeenCalled();
  });

  test("switches back when something that worked before stops working", async () => {
    findUpgradeRegressionsMock.mockResolvedValue(["the imessage channel"]);

    await expect(upgrade()).rejects.toThrow("process.exit(1)");

    expect(switchLocalRuntimeMock).toHaveBeenCalledTimes(2);
    expect(switchLocalRuntimeMock.mock.calls[1]![1]).toEqual({
      version: "v1.0.0",
      installDir: LIVE_DIR,
    });
    expect(consoleErrorSpy.mock.calls.flat().join("\n")).toContain(
      "the imessage channel stopped working",
    );
    expect(pruneOldBackupsMock).not.toHaveBeenCalled();
  });

  test("does not check features when the new version never became ready", async () => {
    switchLocalRuntimeMock.mockResolvedValue(false);

    await expect(upgrade()).rejects.toThrow("process.exit(1)");

    expect(findUpgradeRegressionsMock).not.toHaveBeenCalled();
    expect(consoleErrorSpy.mock.calls.flat().join("\n")).toContain(
      "did not become ready",
    );
  });

  test("switches back and restores the backup when neither version becomes ready", async () => {
    switchLocalRuntimeMock.mockResolvedValue(false);

    await expect(upgrade()).rejects.toThrow("process.exit(1)");

    expect(rollbackMigrationsMock).toHaveBeenCalledWith(
      "http://127.0.0.1:7830",
      "local-assistant",
      12,
      "011-test",
    );
    // New version, back to the live one, then a restart after the restore
    // so the reverted daemon's failed readiness latch clears.
    expect(switchLocalRuntimeMock).toHaveBeenCalledTimes(3);
    for (const call of switchLocalRuntimeMock.mock.calls.slice(1)) {
      expect(call).toEqual([
        "local-assistant",
        { version: "v1.0.0", installDir: LIVE_DIR },
        { version: "v0.9.0", installDir: OLDER_DIR },
        expect.objectContaining({ previousVersion: "v0.9.0" }),
      ]);
    }
    expect(restoreBackupMock.mock.invocationCallOrder[0]).toBeLessThan(
      switchLocalRuntimeMock.mock.invocationCallOrder[2],
    );
    expect(restoreBackupMock).toHaveBeenCalledWith(
      "http://127.0.0.1:7830",
      "local-assistant",
      "/tmp/local-pre-upgrade.vbundle",
      { kind: "local", instanceDir: tempDir },
    );
    expect(pruneLocalRuntimesMock).toHaveBeenCalledWith(expect.anything(), [
      LIVE_DIR,
      OLDER_DIR,
    ]);
    expect(pruneOldBackupsMock).not.toHaveBeenCalled();
  });

  test("a first upgrade from a git clone keeps the clone as the rollback target", async () => {
    const entry = loadAllAssistantsMock()[0];
    entry.resources!.runtimeInstallDir = undefined;
    entry.resources!.previousRuntime = undefined;

    await upgrade();

    expect(switchLocalRuntimeMock).toHaveBeenCalledWith(
      "local-assistant",
      { version: "v1.1.0", installDir: installDirFor("v1.1.0") },
      {
        version: "v1.0.0",
        installDir: join(import.meta.dir, "..", "..", ".."),
      },
      expect.anything(),
    );
  });

  test("does not restore the backup when the previous version comes back up", async () => {
    switchLocalRuntimeMock
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    await expect(upgrade()).rejects.toThrow("process.exit(1)");

    expect(switchLocalRuntimeMock).toHaveBeenCalledTimes(2);
    expect(restoreBackupMock).not.toHaveBeenCalled();
  });

  test("restores the backup when the database changes could not be reverted", async () => {
    rollbackMigrationsMock.mockResolvedValue(false);
    switchLocalRuntimeMock
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true);

    await expect(upgrade()).rejects.toThrow("process.exit(1)");

    expect(restoreBackupMock).toHaveBeenCalledTimes(1);
    expect(switchLocalRuntimeMock).toHaveBeenCalledTimes(3);
    expect(restoreBackupMock.mock.invocationCallOrder[0]).toBeLessThan(
      switchLocalRuntimeMock.mock.invocationCallOrder[2],
    );
  });

  test("skips the revert and the backup when there were no database changes to undo", async () => {
    loopbackSafeFetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ version: "1.0.0", migrations: {} }),
    } as Response);
    switchLocalRuntimeMock
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    await expect(upgrade()).rejects.toThrow("process.exit(1)");

    expect(rollbackMigrationsMock).not.toHaveBeenCalled();
    expect(switchLocalRuntimeMock).toHaveBeenCalledTimes(2);
    expect(restoreBackupMock).not.toHaveBeenCalled();
  });
});

// `cli/AGENTS.md` § "Assistant targeting convention": exact assistant ID
// matches win over display-name matches; a unique display-name match
// resolves to its assistant; an ambiguous display name is an error listing
// the matching IDs. That precedence lives in, and is tested directly against,
// `lookupAssistantByIdentifier` (see assistant-config.test.ts). These tests
// only check `vellum upgrade`'s wiring: each one stubs the exact result
// (found/ambiguous) the shared helper would return for a given argument, and
// asserts the command acts on it correctly, without reimplementing the
// lookup rules themselves.
describe("vellum upgrade assistant targeting", () => {
  function makeQuillEntry(
    overrides: Partial<AssistantEntry> = {},
  ): AssistantEntry {
    return {
      ...makeLocalEntry(),
      assistantId: "quill-uuid",
      name: "Quill",
      ...overrides,
    };
  }

  function argvFor(...positional: string[]): string[] {
    return ["bun", "vellum", "upgrade", ...positional, "--version", "v1.1.0"];
  }

  test("resolves a unique display-name match to its assistant", async () => {
    const quill = makeQuillEntry();
    process.argv = argvFor("Quill");
    lookupAssistantByIdentifierMock.mockReturnValue({
      status: "found",
      entry: quill,
    });

    await upgrade();

    expect(lookupAssistantByIdentifierMock).toHaveBeenCalledWith("Quill");
    expect(exitSpy).not.toHaveBeenCalled();
    expect(switchLocalRuntimeMock.mock.calls[0]?.[0]).toBe("quill-uuid");
  });

  test("resolves a multi-word display-name argument, unsplit by --version", async () => {
    const multiWord = makeQuillEntry({ name: "My Assistant" });
    process.argv = argvFor("My", "Assistant");
    lookupAssistantByIdentifierMock.mockReturnValue({
      status: "found",
      entry: multiWord,
    });

    await upgrade();

    expect(lookupAssistantByIdentifierMock).toHaveBeenCalledWith(
      "My Assistant",
    );
    expect(exitSpy).not.toHaveBeenCalled();
    expect(installLocalRuntimeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        instanceDir: multiWord.resources!.instanceDir,
      }),
      "v1.1.0",
      { force: false },
    );
  });

  test("an exact assistant-ID argument resolves via the shared helper's found result", async () => {
    const target = makeQuillEntry({ assistantId: "quill-uuid" });
    process.argv = argvFor("quill-uuid");
    lookupAssistantByIdentifierMock.mockReturnValue({
      status: "found",
      entry: target,
    });

    await upgrade();

    expect(lookupAssistantByIdentifierMock).toHaveBeenCalledWith("quill-uuid");
    expect(exitSpy).not.toHaveBeenCalled();
    expect(switchLocalRuntimeMock.mock.calls[0]?.[0]).toBe("quill-uuid");
  });

  test("an ambiguous display name fails and lists the matching IDs", async () => {
    process.argv = argvFor("Quill");
    lookupAssistantByIdentifierMock.mockReturnValue({
      status: "ambiguous",
      matches: [
        makeQuillEntry({ assistantId: "quill-uuid-1" }),
        makeQuillEntry({ assistantId: "quill-uuid-2" }),
      ],
    });

    await expect(upgrade()).rejects.toThrow("process.exit(1)");

    expect(installLocalRuntimeMock).not.toHaveBeenCalled();
    const errText = consoleErrorSpy.mock.calls.flat().join("\n");
    expect(errText).toContain("Multiple assistants match 'Quill'");
    expect(errText).toContain("quill-uuid-1");
    expect(errText).toContain("quill-uuid-2");
  });
});

/**
 * Shared test preload — runs before every test file.
 *
 * Creates a per-process temporary directory and sets VELLUM_WORKSPACE_DIR so
 * that all workspace-derived helpers (getDataDir, getDbPath,
 * getConversationsDir, getProtectedDir, …) resolve under the temp dir
 * instead of the real $VELLUM_WORKSPACE_DIR.
 *
 * Cleanup: the temp dir is removed after all tests in the file complete.
 *
 * No source-module imports
 * ------------------------
 * The only static imports in this file are node stdlib (`node:fs`,
 * `node:os`, `node:path`), `bun:test`, and helpers in this same directory.
 * Importing from the assistant directly runs the risk of triggering import
 * time side effects and import from node modules that may not exist in
 * some environments.
 */

import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "bun:test";

import { installGatewayIpcMock } from "./mock-gateway-ipc.js";

// --- Phase 1: env override (zero source-module imports above this point) ---

// Layout: <tmpRoot>/workspace as VELLUM_WORKSPACE_DIR. The parent of
// VELLUM_WORKSPACE_DIR is what `vellumRoot()` resolves to, so a separate
// tmpRoot per process gives `getProtectedDir()` and friends per-process
// isolation without needing an explicit `setStorePathForTesting()`.
const tmpRoot = realpathSync(mkdtempSync(join(tmpdir(), "vellum-test-")));
const testDir = join(tmpRoot, "workspace");
mkdirSync(testDir);
process.env.VELLUM_WORKSPACE_DIR = testDir;
process.env.VELLUM_PLATFORM_URL = "https://test-platform.vellum.ai";
process.exitCode = 0;

// Seed this workspace from the prebuilt "migrated" fixture (a pre-migrated set
// of the four assistant DBs) so a test's initializeDb() finds an already-migrated
// DB and the migration runner no-ops instead of re-running the whole chain; when
// VELLUM_TEST_FIXTURES_DIR is unset (a lone `bun test`) nothing is copied and the
// full chain runs. Plain recursive file copy — no `src/` import.
const fixturesDir = process.env.VELLUM_TEST_FIXTURES_DIR;
if (fixturesDir) {
  cpSync(join(fixturesDir, "migrated"), testDir, { recursive: true });
}

// Prevent tests from routing credential writes through the real CES
// (Credential Execution Service), over its socket or over HTTP. The assistant
// hands its shells the live socket dir, and an unset dir falls back to
// `/run/ces-bootstrap`, so point it at a directory that is never created.
process.env.CES_BOOTSTRAP_SOCKET_DIR = join(tmpRoot, "ces");
const savedIsContainerized = process.env.IS_CONTAINERIZED;
const savedCesCredentialUrl = process.env.CES_CREDENTIAL_URL;
delete process.env.IS_CONTAINERIZED;
delete process.env.CES_CREDENTIAL_URL;

// These outrank the workspace when a socket path is resolved, so a server
// started by a test would replace the running assistant's socket.
const savedGatewayIpcSocketDir = process.env.GATEWAY_IPC_SOCKET_DIR;
const savedAssistantIpcSocketDir = process.env.ASSISTANT_IPC_SOCKET_DIR;
delete process.env.GATEWAY_IPC_SOCKET_DIR;
delete process.env.ASSISTANT_IPC_SOCKET_DIR;

// Config defaults to Qdrant's standard port, where a locally running assistant
// keeps its real search index. This variable outranks the config and
// `QDRANT_URL`, and nothing listens on port 1.
process.env.QDRANT_HTTP_PORT = "1";

// A test runs daemon code in-process, so it acts as the main daemon for the
// event hub's publish routing (a non-daemon forwards publishes over IPC to a
// daemon that isn't there). Default the shared process-role slot to true; a
// test simulating a worker overrides it. Written directly (not via
// `runtime/process-role.ts`) to keep the preload free of source-module imports;
// the slot is typed by the ambient `VellumAssistantNamespace` global (declared
// in `src/vellum-assistant-namespace.d.ts`), so no import is needed to touch it.
(globalThis.vellumAssistant ??= {}).mainDaemonProcess = true;

// --- Phase 2: install the IPC mock (no source-module imports) ---

// Mock gateway IPC so no test accidentally connects to a real gateway socket.
// The mock returns a sentinel for `get_feature_flags` to short-circuit the
// retry loop in `initFeatureFlagOverrides()`. Tests that need specific IPC
// responses use `mockGatewayIpc()` / `resetMockGatewayIpc()`.
installGatewayIpcMock();

afterAll(() => {
  process.exitCode = 0;
  delete process.env.VELLUM_WORKSPACE_DIR;
  delete process.env.VELLUM_PLATFORM_URL;
  delete process.env.CES_BOOTSTRAP_SOCKET_DIR;
  delete process.env.QDRANT_HTTP_PORT;
  if (savedIsContainerized !== undefined) {
    process.env.IS_CONTAINERIZED = savedIsContainerized;
  }
  if (savedCesCredentialUrl !== undefined) {
    process.env.CES_CREDENTIAL_URL = savedCesCredentialUrl;
  }
  if (savedGatewayIpcSocketDir !== undefined) {
    process.env.GATEWAY_IPC_SOCKET_DIR = savedGatewayIpcSocketDir;
  }
  if (savedAssistantIpcSocketDir !== undefined) {
    process.env.ASSISTANT_IPC_SOCKET_DIR = savedAssistantIpcSocketDir;
  }
  try {
    rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    /* best-effort cleanup */
  }
});

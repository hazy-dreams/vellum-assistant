/**
 * Gateway HTTP routes for backup operations.
 *
 * These routes are the guardian-facing API for backup management. The
 * assistant daemon has no backup CLI or routes — all backup operations
 * go through the gateway, which owns the encryption key and performs
 * the encrypt/decrypt operations.
 *
 * Routes:
 *   GET  /v1/backups        — list local + offsite snapshots
 *   POST /v1/backups/create — manual snapshot trigger
 *   POST /v1/backups/restore: forwarded to the daemon, which restores
 */

import { proxyForwardToResponse } from "@vellumai/assistant-client";
import {
  getBackupsDir,
  parseCliBackupFilename,
} from "@vellumai/environments/backups-dir";

import { getExternalAssistantId } from "../auth/guardian-bootstrap.js";
import { mintServiceToken } from "../auth/token-exchange.js";
import { readConfigFileOrEmpty } from "../config-file-utils.js";
import { fetchImpl } from "../fetch.js";
import { getLogger } from "../logger.js";
import { listSnapshotsInDir, type SnapshotEntry } from "./list-snapshots.js";
import { getLocalBackupsDir } from "./paths.js";
import { createSnapshotNow } from "./backup-worker.js";

const log = getLogger("backup-routes");

/** Restoring a multi-gigabyte backup takes minutes, past the proxy's usual 30 s. */
const RESTORE_TIMEOUT_MS = 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface BackupDestination {
  path: string;
  encrypt: boolean;
}

function readBackupDestinations(): {
  localDir: string;
  offsiteDestinations: BackupDestination[];
} {
  const raw = readConfigFileOrEmpty();
  const backup = (raw.backup ?? {}) as Record<string, unknown>;

  const localDirectory =
    typeof backup.localDirectory === "string" ? backup.localDirectory : null;
  const localDir = getLocalBackupsDir(localDirectory);

  const offsiteRaw = (backup.offsite ?? {}) as Record<string, unknown>;
  const offsiteEnabled = offsiteRaw.enabled !== false;
  let offsiteDestinations: BackupDestination[] = [];

  if (offsiteEnabled) {
    if (Array.isArray(offsiteRaw.destinations)) {
      offsiteDestinations = offsiteRaw.destinations
        .filter(
          (d): d is { path: string; encrypt?: boolean } =>
            d &&
            typeof d === "object" &&
            typeof (d as Record<string, unknown>).path === "string",
        )
        .map((d) => ({ path: d.path, encrypt: d.encrypt !== false }));
    }
    // null destinations = iCloud default, but we don't list those unless
    // they already have snapshots on disk.
  }

  return { localDir, offsiteDestinations };
}

function snapshotToJson(entry: SnapshotEntry): Record<string, unknown> {
  return {
    path: entry.path,
    filename: entry.filename,
    created_at: entry.createdAt.toISOString(),
    size_bytes: entry.sizeBytes,
    encrypted: entry.encrypted,
  };
}

// ---------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------

/**
 * Backups the `vellum` CLI made of this assistant, such as the one before each
 * upgrade. The CLI names them by the assistant's id on this machine and keeps
 * every assistant's backups in one folder.
 */
async function listCliBackups(
  assistantId: string,
): Promise<Record<string, unknown>[]> {
  const entries = await listSnapshotsInDir(
    getBackupsDir(),
    (filename) =>
      parseCliBackupFilename(assistantId, filename)?.createdAt ?? null,
  );
  return entries.map((entry) => ({
    ...snapshotToJson(entry),
    kind: parseCliBackupFilename(assistantId, entry.filename)?.kind,
  }));
}

interface BackupRouteDeps {
  assistantRuntimeBaseUrl: string;
}

/**
 * GET /v1/backups: list local and offsite snapshots, and the CLI's backups.
 * `assistantId` comes from the assistant-scoped URL when there is one.
 */
export function createListBackupsHandler(_deps: BackupRouteDeps) {
  return async function handleListBackups(
    _req: Request,
    assistantId: string = getExternalAssistantId(),
  ): Promise<Response> {
    try {
      const { localDir, offsiteDestinations } = readBackupDestinations();

      const localSnapshots = await listSnapshotsInDir(localDir);
      const offsitePools: Array<{
        destination: BackupDestination;
        snapshots: SnapshotEntry[];
      }> = [];

      for (const dest of offsiteDestinations) {
        const snapshots = await listSnapshotsInDir(dest.path);
        offsitePools.push({ destination: dest, snapshots });
      }

      return Response.json({
        local: {
          directory: localDir,
          snapshots: localSnapshots.map(snapshotToJson),
        },
        offsite: offsitePools.map((pool) => ({
          directory: pool.destination.path,
          encrypted: pool.destination.encrypt,
          snapshots: pool.snapshots.map(snapshotToJson),
        })),
        cli: {
          directory: getBackupsDir(),
          snapshots: await listCliBackups(assistantId),
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.error({ err }, "Failed to list backups");
      return Response.json(
        { error: "Internal Server Error", message },
        { status: 500 },
      );
    }
  };
}

/**
 * POST /v1/backups/create — manual snapshot trigger.
 */
export function createBackupSnapshotHandler(deps: BackupRouteDeps) {
  return async function handleCreateBackup(_req: Request): Promise<Response> {
    try {
      const result = await createSnapshotNow(deps);

      return Response.json({
        success: true,
        local: snapshotToJson(result.local),
        offsite: result.offsite.map((r) => ({
          destination: r.destination.path,
          status: r.entry ? "ok" : r.skipped ? "skipped" : "error",
          entry: r.entry ? snapshotToJson(r.entry) : null,
          error: r.error ?? null,
        })),
        duration_ms: result.durationMs,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.error({ err }, "Manual backup snapshot failed");

      if (message.includes("already in progress")) {
        return Response.json(
          {
            error: "Conflict",
            message: "A backup snapshot is already in progress",
          },
          { status: 409 },
        );
      }

      return Response.json(
        { error: "Internal Server Error", message },
        { status: 500 },
      );
    }
  };
}

/**
 * POST /v1/backups/restore: forward to the daemon, which owns the workspace.
 */
export function createRestoreBackupHandler(deps: BackupRouteDeps) {
  return function handleRestoreBackup(req: Request): Promise<Response> {
    return proxyForwardToResponse(req, {
      baseUrl: deps.assistantRuntimeBaseUrl,
      path: "/v1/backups/restore",
      serviceToken: mintServiceToken(),
      timeoutMs: RESTORE_TIMEOUT_MS,
      // Without this the runtime gives up after 5 minutes regardless.
      fetchImpl: (input, init) => fetchImpl(input, { ...init, timeout: false }),
    });
  };
}

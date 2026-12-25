/**
 * High-level helpers for restoring and verifying backup snapshots.
 *
 * Only plaintext `.vbundle` files are supported directly. Encrypted
 * `.vbundle.enc` files must be restored through the gateway, which owns the
 * backup encryption key (ATL-397).
 *
 * Restore is a thin wrapper around `streamCommitImport` in
 * `runtime/migrations/vbundle-streaming-importer.ts`, which validates the
 * bundle, stages it beside the live files, closes the live SQLite singleton and
 * swaps the workspace. It reads the snapshot as a stream, so a multi-gigabyte
 * backup never has to fit in memory.
 *
 * Credentials are intentionally excluded from backups — they live in the OS
 * keychain / CES and are not restored by this path.
 */

import { open, readFile } from "node:fs/promises";

import type { PathResolver } from "../runtime/migrations/vbundle-import-analyzer.js";
import { formatRuntimeCompatibilityMessage } from "../runtime/migrations/vbundle-import-policy.js";
import { streamCommitImport } from "../runtime/migrations/vbundle-streaming-importer.js";
import type { ManifestType } from "../runtime/migrations/vbundle-validator.js";
import { validateVBundle } from "../runtime/migrations/vbundle-validator.js";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

interface RestoreOptions {
  pathResolver: PathResolver;
  workspaceDir: string;
}

export interface RestoreResult {
  manifest: ManifestType;
  restoredFiles: number;
}

export interface VerifyResult {
  valid: boolean;
  manifest?: ManifestType;
  error?: string;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function isEncryptedSnapshot(snapshotPath: string): boolean {
  return snapshotPath.endsWith(".vbundle.enc");
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Restore a plaintext backup snapshot into the workspace.
 *
 * Encrypted `.vbundle.enc` snapshots are rejected — use the gateway's
 * restore endpoint for those.
 */
export async function restoreFromSnapshot(
  snapshotPath: string,
  opts: RestoreOptions,
): Promise<RestoreResult> {
  if (isEncryptedSnapshot(snapshotPath)) {
    throw new Error(
      "Encrypted snapshot restore must go through the gateway, which owns the backup key. " +
        "Use the gateway's restore endpoint instead.",
    );
  }

  // A missing file fails here, before the import touches anything.
  const source = (await open(snapshotPath)).createReadStream();
  const result = await streamCommitImport({ source, ...opts }).finally(() =>
    source.destroy(),
  );

  if (!result.ok) {
    switch (result.reason) {
      case "validation_failed":
        throw new Error(
          `Snapshot failed validation: ${result.errors
            .map((e) => `${e.code}: ${e.message}`)
            .join("; ")}`,
        );
      case "version_incompatible":
        throw new Error(
          `Snapshot restore failed: ${formatRuntimeCompatibilityMessage(
            result.bundle_compat,
            result.runtime_version,
          )}`,
        );
      default:
        throw new Error(`Snapshot restore failed: ${result.message}`);
    }
  }

  return {
    manifest: result.report.manifest,
    restoredFiles: result.report.summary.total_files,
  };
}

/**
 * Verify a backup snapshot without restoring it.
 *
 * Only plaintext `.vbundle` files are supported. Encrypted snapshots must be
 * verified through the gateway.
 */
export async function verifySnapshot(
  snapshotPath: string,
): Promise<VerifyResult> {
  if (isEncryptedSnapshot(snapshotPath)) {
    return {
      valid: false,
      error:
        "Encrypted snapshot verification must go through the gateway, which owns the backup key.",
    };
  }

  let fileData: Uint8Array;
  try {
    fileData = await readFile(snapshotPath);
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const validation = validateVBundle(fileData);
  if (!validation.is_valid || !validation.manifest) {
    const summary = validation.errors
      .map((e) => `${e.code}: ${e.message}`)
      .join("; ");
    return { valid: false, error: summary };
  }

  return { valid: true, manifest: validation.manifest };
}

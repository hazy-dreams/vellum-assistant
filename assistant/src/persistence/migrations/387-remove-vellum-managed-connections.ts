import { type DrizzleDb, getSqliteFrom } from "../db-connection.js";

/**
 * Deletes the Vellum-managed inference connections: any row whose provider is
 * "vellum" or whose auth is `{"type":"platform"}`. Managed inference no longer
 * exists, the auth schema no longer accepts platform auth, and the connection
 * loaders would otherwise read these rows as invalid on every boot.
 *
 * Profiles that pointed at these rows are repointed or dropped by workspace
 * migration 163, which runs against config.json.
 *
 * Rows whose auth column is not valid JSON are left alone (the loaders already
 * treat them as invalid). Idempotent: once the rows are gone there is nothing
 * to match, and the table-exists guard covers databases from before
 * migration 243.
 */
export function migrateRemoveVellumManagedConnections(
  database: DrizzleDb,
): void {
  const raw = getSqliteFrom(database);

  const tableExists = raw
    .query(
      `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'provider_connections'`,
    )
    .get();
  if (!tableExists) {
    return;
  }

  const rows = raw
    .query(`SELECT name, provider, auth FROM provider_connections`)
    .all() as Array<{ name: string; provider: string; auth: string }>;

  for (const row of rows) {
    let authType: unknown;
    try {
      const parsed: unknown = JSON.parse(row.auth);
      authType =
        parsed !== null && typeof parsed === "object"
          ? (parsed as { type?: unknown }).type
          : undefined;
    } catch {
      continue;
    }
    if (row.provider === "vellum" || authType === "platform") {
      raw
        .prepare(`DELETE FROM provider_connections WHERE name = ?`)
        .run(row.name);
    }
  }
}

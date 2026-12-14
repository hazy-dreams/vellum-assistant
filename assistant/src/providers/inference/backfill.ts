/**
 * Boot-time backfill: migrates existing config.json from the legacy
 * `provider` + `source` model to the new `provider_connection` model.
 *
 * Walks three locations in `llm.*` on every boot:
 *   - `llm.default`           — the legacy raw base blob still present in older configs
 *   - `llm.profiles.*`        — named alternate profiles (fast/balanced/...)
 *   - `llm.callSites.*`       — per-call-site overrides with bare `provider`
 *
 * Idempotent: any object that already has `provider_connection` is skipped.
 * Only modifies config.json when at least one location needs updating.
 *
 * The `default` and `callSites` walks were added alongside Phase 1.1 of the
 * post-v1 inference-providers cleanup: dispatch now throws on missing
 * `provider_connection` instead of silently falling back to legacy
 * `getProvider(name)`, so existing configs need an explicit field on the
 * default profile and on any legacy bare-`provider` callsite override.
 */

import { loadRawConfig, saveRawConfig } from "../../config/loader.js";
import type { DrizzleDb } from "../../persistence/db-connection.js";
import { credentialKey } from "../../security/credential-key.js";
import { getLogger } from "../../util/logger.js";
import { isConnectionCompatibleWithModel } from "../connection-model-compat.js";
import { PROVIDER_CATALOG } from "../model-catalog.js";
import {
  PROVIDERS_REQUIRING_BASE_URL_AND_MODELS,
  ROUTING_IDENTITY_PROVIDERS,
} from "./auth.js";
import {
  createConnection,
  getConnection,
  listConnections,
} from "./connections.js";

const log = getLogger("provider-connections-backfill");

/**
 * Backfill any legacy config locations that pre-date the connection field.
 *
 * Runs on every daemon boot; idempotent and cheap (O(profiles + callSites),
 * typically ≤20 entries total). Self-heals manual config.json edits that drop
 * the connection field.
 *
 * Steps:
 *   1. Walk `llm.default`, `llm.profiles.*`, `llm.callSites.*` in config.json.
 *   2. For each entry without `provider_connection`, derive one from the
 *      entry's `provider` field and write it back.
 *   3. Save config.json if any entry was updated.
 */
export function runProviderConnectionsBackfill(db: DrizzleDb): void {
  try {
    backfillConfigProfiles(db);
  } catch (err) {
    log.error(
      { err },
      "provider_connections backfill failed — will retry on next boot",
    );
  }
}

function backfillConfigProfiles(db: DrizzleDb): void {
  const raw = loadRawConfig();
  const llm = raw.llm as Record<string, unknown> | undefined;
  if (!llm) {
    return;
  }

  let changed = false;

  // 1. The default profile — every dispatch path's terminal fallback.
  const defaultProfile = llm.default as Record<string, unknown> | undefined;
  if (defaultProfile && typeof defaultProfile === "object") {
    if (ensureProviderConnection(defaultProfile, "<llm.default>", db)) {
      llm.default = defaultProfile;
      changed = true;
    }
  }

  // 2. Named alternate profiles.
  const profiles = llm.profiles as Record<string, unknown> | undefined;
  if (profiles && typeof profiles === "object") {
    for (const [profileName, profileVal] of Object.entries(profiles)) {
      const profile = profileVal as Record<string, unknown>;
      if (!profile || typeof profile !== "object") {
        continue;
      }
      if (ensureProviderConnection(profile, profileName, db)) {
        profiles[profileName] = profile;
        changed = true;
      }
    }
    if (changed) {
      llm.profiles = profiles;
    }
  }

  // 3. Per-call-site overrides. Only legacy entries with a bare `provider`
  //    field need backfill — entries that just point at a `profile` already
  //    inherit `provider_connection` from there.
  const callSites = llm.callSites as Record<string, unknown> | undefined;
  if (callSites && typeof callSites === "object") {
    for (const [callSiteName, callSiteVal] of Object.entries(callSites)) {
      const callSite = callSiteVal as Record<string, unknown>;
      if (!callSite || typeof callSite !== "object") {
        continue;
      }
      // Only touch overrides that explicitly set `provider` — the typical
      // case is `{profile: "fast"}`, which has no provider and inherits
      // through `resolveCallSiteConfig` deep-merge.
      if (callSite.provider == null) {
        continue;
      }
      if (
        ensureProviderConnection(
          callSite,
          `<llm.callSites.${callSiteName}>`,
          db,
        )
      ) {
        callSites[callSiteName] = callSite;
        changed = true;
      }
    }
    if (changed) {
      llm.callSites = callSites;
    }
  }

  if (changed) {
    raw.llm = llm;
    saveRawConfig(raw);
    log.info("Saved config.json after provider_connection backfill");
  }
}

/**
 * Ensure a profile-shaped config object has `provider_connection` set.
 *
 * Mutates `entry` in place when it has `provider` but no `provider_connection`,
 * preferring an existing compatible connection for its provider. If a
 * `*-personal` connection is needed and doesn't yet exist in the DB, this
 * also creates it (lazy bootstrap of user-mode credential rows).
 *
 * Returns `true` if the entry was changed, `false` otherwise.
 */
function ensureProviderConnection(
  entry: Record<string, unknown>,
  entryLabel: string,
  db: DrizzleDb,
): boolean {
  // Treat empty/whitespace strings the same as missing — `resolveDefaultProvider`
  // (and friends) use a falsy check on the field, so a manually cleared
  // `provider_connection: ""` would otherwise skip backfill and then hard-throw
  // at runtime. Self-heal those alongside null/undefined.
  const existing = entry.provider_connection;
  const hasValid = typeof existing === "string" && existing.trim() !== "";
  if (hasValid) {
    return false;
  }

  const provider = entry.provider as string | undefined;
  if (!provider) {
    return false;
  }

  if (PROVIDERS_REQUIRING_BASE_URL_AND_MODELS.has(provider)) {
    log.warn(
      { entry: entryLabel, provider },
      "Skipping backfill for provider that requires per-connection base_url/models",
    );
    return false;
  }

  // Routing identities carry their target in the provider value itself —
  // dispatch resolves the row per-request (chatgpt via the subscription
  // row). Stamping a provider-keyed
  // row here would misroute them.
  if (ROUTING_IDENTITY_PROVIDERS.has(provider)) {
    return false;
  }

  let connectionName: string;

  // An existing connection for the entry's provider wins, so a profile never
  // gets a parallel `-personal` row (pointing at an empty credential slot)
  // when a custom-named connection already exists.
  const entryModel = typeof entry.model === "string" ? entry.model : undefined;
  const existingForProvider = listConnections(db, { provider }).find((c) =>
    isConnectionCompatibleWithModel(c, entryModel),
  );
  if (existingForProvider) {
    connectionName = existingForProvider.name;
  } else {
    // Ensure a personal connection exists. Keyless providers get
    // `auth: { type: "none" }`; other providers get an api_key
    // pointing at the conventional credential slot.
    connectionName = `${provider}-personal`;
    if (!getConnection(db, connectionName)) {
      const isKeyless = PROVIDER_CATALOG.some(
        (entry) => entry.id === provider && entry.setupMode === "keyless",
      );
      const credName = credentialKey(provider, "api_key");
      const result = createConnection(db, {
        name: connectionName,
        provider,
        auth: isKeyless
          ? { type: "none" }
          : { type: "api_key", credential: credName },
      });
      if (!result.ok) {
        log.warn(
          { entry: entryLabel, provider, error: result.error },
          "Failed to create personal connection during backfill; skipping entry",
        );
        return false;
      }
      log.info(
        {
          connectionName,
          provider,
          credential: isKeyless ? null : credName,
        },
        "Created personal connection during backfill",
      );
    }
  }

  entry.provider_connection = connectionName;
  log.info(
    { entry: entryLabel, connectionName },
    "Backfilled provider_connection",
  );
  return true;
}

import type { DrizzleDb } from "../persistence/db-connection.js";
import { PROVIDERS_REQUIRING_BASE_URL_AND_MODELS } from "../providers/inference/auth.js";
import {
  createConnection,
  getConnection,
} from "../providers/inference/connections.js";
import { PROVIDER_CATALOG } from "../providers/model-catalog.js";
import { credentialKey } from "../security/credential-key.js";
import { getLogger } from "../util/logger.js";
import { resolveDefaultConnectionName } from "./default-provider-resolution.js";
import { loadRawConfig, saveRawConfig } from "./loader.js";
import { isDispatchableProfile } from "./profile-dispatchability.js";
import { isDefaultProviderChoice } from "./schemas/llm.js";

const log = getLogger("seed-inference-profiles");

const MIX_MIN_ARMS = 2;
const FALLBACK_HATCH_PROVIDER = "anthropic";
export const STARTER_PROFILE_NAME = "default";

export type SeedInferenceProfilesOptions = {
  /** True when a hatch overlay was consumed this startup. */
  isHatch?: boolean;
  /** DB handle for creating user provider connections at hatch time. */
  db?: DrizzleDb;
};

/**
 * Boot-time profile bookkeeping.
 *
 * At hatch: creates the personal connection for the hatch provider, records
 * it as `llm.defaultProvider`, and, when the workspace has no profiles yet,
 * writes a starter profile on that provider's catalog default model and
 * makes it active. On every boot: prunes profiles that cannot dispatch,
 * drops selections naming a missing profile, keeps `profileOrder` in sync
 * with `llm.profiles`, and tags untagged profiles as user-owned.
 */
export function seedInferenceProfiles(
  options: SeedInferenceProfilesOptions = {},
): void {
  const config = loadRawConfig();

  if (config.llm == null || typeof config.llm !== "object") {
    config.llm = {};
  }
  const llm = config.llm as Record<string, unknown>;

  if (llm.profiles == null || typeof llm.profiles !== "object") {
    llm.profiles = {};
  }
  const profiles = llm.profiles as Record<string, Record<string, unknown>>;

  if (options.isHatch) {
    seedHatchProvider(llm, profiles, options.db);
  }

  pruneNonDispatchableProfiles(llm, profiles);

  for (const field of [
    "activeProfile",
    "advisorProfile",
    "smartHelperProfile",
    "fastHelperProfile",
  ]) {
    const name = readString(llm[field]);
    if (name !== undefined && profiles[name] == null) {
      delete llm[field];
    }
  }

  const order = Array.isArray(llm.profileOrder)
    ? (llm.profileOrder as unknown[]).filter(
        (name): name is string =>
          typeof name === "string" && profiles[name] != null,
      )
    : [];
  for (const name of Object.keys(profiles)) {
    if (!order.includes(name)) {
      order.push(name);
    }
  }
  llm.profileOrder = order;

  for (const profile of Object.values(profiles)) {
    if (
      profile != null &&
      typeof profile === "object" &&
      !("source" in profile)
    ) {
      profile.source = "user";
    }
  }

  saveRawConfig(config);
}

function seedHatchProvider(
  llm: Record<string, unknown>,
  profiles: Record<string, Record<string, unknown>>,
  db: DrizzleDb | undefined,
): void {
  const hatchProvider = readString(readObject(llm.default)?.provider);
  const usable =
    hatchProvider !== undefined &&
    hatchProvider !== "ollama" &&
    !PROVIDERS_REQUIRING_BASE_URL_AND_MODELS.has(hatchProvider);

  if (usable) {
    const connectionName = `${hatchProvider}-personal`;
    if (db && !getConnection(db, connectionName)) {
      const result = createConnection(db, {
        name: connectionName,
        provider: hatchProvider,
        auth: {
          type: "api_key",
          credential: credentialKey(hatchProvider, "api_key"),
        },
        label: personalConnectionLabel(hatchProvider),
      });
      if (!result.ok) {
        log.warn(
          { provider: hatchProvider, error: result.error },
          "Failed to create personal connection during hatch seeding",
        );
      }
    }
  }

  if (readObject(llm.defaultProvider) === null) {
    let provider = FALLBACK_HATCH_PROVIDER;
    if (usable && isDefaultProviderChoice(hatchProvider)) {
      provider = hatchProvider;
    } else {
      log.warn(
        { provider: hatchProvider ?? null },
        "Hatch provider cannot back a starter profile; falling back to anthropic",
      );
    }
    llm.defaultProvider = { provider };
  }

  if (Object.keys(profiles).length > 0) {
    return;
  }
  const defaultProvider = readObject(llm.defaultProvider);
  const provider = readString(defaultProvider?.provider);
  const model = PROVIDER_CATALOG.find((p) => p.id === provider)?.defaultModel;
  if (provider === undefined || !model) {
    return;
  }
  const connectionName = readString(defaultProvider?.connectionName);
  profiles[STARTER_PROFILE_NAME] = {
    source: "user",
    label: "Default",
    provider,
    provider_connection: resolveDefaultConnectionName({
      provider,
      ...(connectionName ? { connectionName } : {}),
    }),
    model,
  };
  llm.activeProfile = STARTER_PROFILE_NAME;
}

function pruneNonDispatchableProfiles(
  llm: Record<string, unknown>,
  profiles: Record<string, Record<string, unknown>>,
): void {
  const removed = new Set<string>();
  for (const [name, profile] of Object.entries(profiles)) {
    if (!isDispatchableProfile(profile)) {
      delete profiles[name];
      removed.add(name);
    }
  }
  pruneRemovedProfileReferences(llm, profiles, removed);
}

function pruneRemovedProfileReferences(
  llm: Record<string, unknown>,
  profiles: Record<string, Record<string, unknown>>,
  removed: Set<string>,
): void {
  if (removed.size === 0) {
    return;
  }

  let cascading = true;
  while (cascading) {
    cascading = false;
    for (const [name, profile] of Object.entries(profiles)) {
      if (removed.has(name)) {
        continue;
      }
      if (!Array.isArray(profile.mix)) {
        continue;
      }
      const arms = profile.mix as unknown[];
      const kept = arms.filter((arm) => {
        const armProfile = readObject(arm)?.profile;
        return typeof armProfile !== "string" || !removed.has(armProfile);
      });
      if (kept.length === arms.length) {
        continue;
      }
      if (kept.length >= MIX_MIN_ARMS) {
        profile.mix = kept;
      } else {
        delete profiles[name];
        removed.add(name);
      }
      cascading = true;
    }
  }

  if (Array.isArray(llm.profileOrder)) {
    llm.profileOrder = (llm.profileOrder as unknown[]).filter(
      (name) => typeof name !== "string" || !removed.has(name),
    );
  }

  if (
    typeof llm.advisorProfile === "string" &&
    removed.has(llm.advisorProfile)
  ) {
    delete llm.advisorProfile;
  }

  const callSites = readObject(llm.callSites);
  if (callSites) {
    for (const entry of Object.values(callSites)) {
      const site = readObject(entry);
      if (
        site &&
        typeof site.profile === "string" &&
        removed.has(site.profile)
      ) {
        delete site.profile;
      }
    }
  }
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Format the human-readable label seeded onto a personal provider connection
 * at hatch time, e.g. `"Anthropic (Personal)"`. The display name is sourced
 * from `PROVIDER_CATALOG` so it tracks the canonical provider directory; an
 * unrecognised provider id falls back to the raw id with the suffix.
 */
function personalConnectionLabel(providerId: string): string {
  const displayName =
    PROVIDER_CATALOG.find((p) => p.id === providerId)?.displayName ??
    providerId;
  return `${displayName} (Personal)`;
}

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { getLogger } from "../../util/logger.js";
import type { WorkspaceMigration } from "./types.js";

const log = getLogger("migrations/162-convert-pinned-subscription-profiles");

const CHATGPT_CONNECTION = "chatgpt-subscription";
// Frozen copy of the bare model ID rule the "chatgpt" identity accepts.
const BARE_MODEL_ID = /^[\w.:-]{1,128}$/;

/**
 * Convert `provider: "openai"` profiles pinned to the ChatGPT subscription
 * connection into the `chatgpt` routing identity.
 *
 * Both shapes dispatch through the same subscription row with an openai
 * upstream. Migration 133 converted this shape only for models in its
 * frozen Codex snapshot, so profiles on newer subscription models kept the
 * legacy pin, which the settings editor cannot match to any OpenAI
 * connection. Only `llm.profiles` entries carry a connection pin; call-site
 * fragments and `llm.defaultProvider` are left alone.
 */
export const convertPinnedSubscriptionProfilesToChatgptMigration: WorkspaceMigration =
  {
    id: "162-convert-pinned-subscription-profiles-to-chatgpt",
    description:
      'Convert openai profiles pinned to the chatgpt-subscription connection to provider "chatgpt"',
    run(workspaceDir: string): void {
      const configPath = join(workspaceDir, "config.json");
      if (!existsSync(configPath)) {
        return;
      }

      // Read outside the parse catch: a transient filesystem error must reach
      // the runner so the migration retries, while malformed JSON is a
      // permanent state this migration cannot repair.
      const rawText = readFileSync(configPath, "utf-8");

      let config: Record<string, unknown>;
      try {
        const raw = JSON.parse(rawText);
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          return;
        }
        config = raw as Record<string, unknown>;
      } catch {
        return;
      }

      const profiles = readObject(readObject(config.llm)?.profiles);
      if (profiles === null) {
        return;
      }

      let changed = false;
      for (const [key, value] of Object.entries(profiles)) {
        const entry = readObject(value);
        if (
          entry === null ||
          entry.provider !== "openai" ||
          entry.provider_connection !== CHATGPT_CONNECTION ||
          typeof entry.model !== "string" ||
          !BARE_MODEL_ID.test(entry.model)
        ) {
          continue;
        }
        entry.provider = "chatgpt";
        delete entry.provider_connection;
        changed = true;
        log.info(
          { profile: key, model: entry.model },
          'Converted subscription-pinned profile to provider "chatgpt"',
        );
      }

      if (changed) {
        writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");
      }
    },
    down(_workspaceDir: string): void {
      // Forward-only.
    },
  };

function readObject(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

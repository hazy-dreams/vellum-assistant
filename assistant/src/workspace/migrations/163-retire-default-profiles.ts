import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";

import { getLogger } from "../../util/logger.js";
import type { WorkspaceMigration } from "./types.js";

const log = getLogger("migrations/163-retire-default-profiles");

// Names the code-owned default catalog reserved: the four intents, their
// managed backups, the managed Jev profile, Auto and the flag-gated OS beta.
const DEFAULT_INTENT_KEYS = [
  "balanced",
  "quality-optimized",
  "cost-optimized",
  "latency-optimized",
] as const;
const RESERVED_PROFILE_NAMES = new Set<string>([
  ...DEFAULT_INTENT_KEYS,
  "balanced-backup",
  "quality-optimized-backup",
  "cost-optimized-backup",
  "latency-optimized-backup",
  "jev-managed",
  "auto",
  "os-beta",
]);
const CHATGPT_SUBSCRIPTION_CONNECTION = "chatgpt-subscription";
const PROFILE_PIN_TABLES = ["conversations", "cron_jobs"] as const;
const DB_ATTEMPTS = 4;
const DB_RETRY_BASE_DELAY_MS = 50;

// Frozen copy of what each default intent resolved to on each non-managed
// `llm.defaultProvider` column at the time the catalog was retired.
const INTENT_BODIES: Record<string, Record<string, Record<string, unknown>>> = {
  "claude-agent-sdk": {
    balanced: {
      label: "Balanced",
      description: "Good balance of quality, cost, and speed",
      maxTokens: 16000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "claude-agent-sdk",
      provider_connection: "claude-agent-sdk-personal",
      model: "sonnet",
    },
    "quality-optimized": {
      label: "Quality",
      description: "Best results with the most capable model",
      maxTokens: 32000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "claude-agent-sdk",
      provider_connection: "claude-agent-sdk-personal",
      model: "opus",
    },
    "cost-optimized": {
      label: "Budget",
      description: "Cheapest responses, for high-volume work",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "claude-agent-sdk",
      provider_connection: "claude-agent-sdk-personal",
      model: "haiku",
    },
    "latency-optimized": {
      label: "Fast",
      description: "Fastest responses, with reasoning turned off",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "claude-agent-sdk",
      provider_connection: "claude-agent-sdk-personal",
      model: "haiku",
    },
  },
  anthropic: {
    balanced: {
      label: "Balanced",
      description: "Good balance of quality, cost, and speed",
      maxTokens: 16000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "anthropic",
      provider_connection: "anthropic-personal",
      model: "claude-sonnet-4-6",
    },
    "quality-optimized": {
      label: "Quality",
      description: "Best results with the most capable model",
      maxTokens: 32000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "anthropic",
      provider_connection: "anthropic-personal",
      model: "claude-fable-5-1",
    },
    "cost-optimized": {
      label: "Budget",
      description: "Cheapest responses, for high-volume work",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "anthropic",
      provider_connection: "anthropic-personal",
      model: "claude-haiku-4-5-20251001",
    },
    "latency-optimized": {
      label: "Fast",
      description: "Fastest responses, with reasoning turned off",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "anthropic",
      provider_connection: "anthropic-personal",
      model: "claude-haiku-4-5-20251001",
    },
  },
  openai: {
    balanced: {
      label: "Balanced",
      description: "Good balance of quality, cost, and speed",
      maxTokens: 16000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "openai",
      provider_connection: "openai-personal",
      model: "gpt-5.6-luna",
    },
    "quality-optimized": {
      label: "Quality",
      description: "Best results with the most capable model",
      maxTokens: 32000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "openai",
      provider_connection: "openai-personal",
      model: "gpt-5.6-sol",
    },
    "cost-optimized": {
      label: "Budget",
      description: "Cheapest responses, for high-volume work",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "openai",
      provider_connection: "openai-personal",
      model: "gpt-5.6-luna",
    },
    "latency-optimized": {
      label: "Fast",
      description: "Fastest responses, with reasoning turned off",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "openai",
      provider_connection: "openai-personal",
      model: "gpt-5.6-luna",
    },
  },
  gemini: {
    balanced: {
      label: "Balanced",
      description: "Good balance of quality, cost, and speed",
      maxTokens: 16000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "gemini",
      provider_connection: "gemini-personal",
      model: "gemini-3-flash-preview",
    },
    "quality-optimized": {
      label: "Quality",
      description: "Best results with the most capable model",
      maxTokens: 32000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "gemini",
      provider_connection: "gemini-personal",
      model: "gemini-3.1-pro-preview",
    },
    "cost-optimized": {
      label: "Budget",
      description: "Cheapest responses, for high-volume work",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "gemini",
      provider_connection: "gemini-personal",
      model: "gemini-3.1-flash-lite",
    },
    "latency-optimized": {
      label: "Fast",
      description: "Fastest responses, with reasoning turned off",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "gemini",
      provider_connection: "gemini-personal",
      model: "gemini-3.1-flash-lite",
    },
  },
  fireworks: {
    balanced: {
      label: "Balanced",
      description: "Good balance of quality, cost, and speed",
      maxTokens: 16000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "fireworks",
      provider_connection: "fireworks-personal",
      model: "accounts/fireworks/models/minimax-m3",
    },
    "quality-optimized": {
      label: "Quality",
      description: "Best results with the most capable model",
      maxTokens: 32000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "fireworks",
      provider_connection: "fireworks-personal",
      model: "accounts/fireworks/models/kimi-k3",
    },
    "cost-optimized": {
      label: "Budget",
      description: "Cheapest responses, for high-volume work",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "fireworks",
      provider_connection: "fireworks-personal",
      model: "accounts/fireworks/models/deepseek-v4p1-flash",
    },
    "latency-optimized": {
      label: "Fast",
      description: "Fastest responses, with reasoning turned off",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "fireworks",
      provider_connection: "fireworks-personal",
      model: "accounts/fireworks/models/deepseek-v4p1-flash",
    },
  },
  openrouter: {
    balanced: {
      label: "Balanced",
      description: "Good balance of quality, cost, and speed",
      maxTokens: 16000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "openrouter",
      provider_connection: "openrouter-personal",
      model: "anthropic/claude-sonnet-4.6",
    },
    "quality-optimized": {
      label: "Quality",
      description: "Best results with the most capable model",
      maxTokens: 32000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "openrouter",
      provider_connection: "openrouter-personal",
      model: "anthropic/claude-fable-5.1",
    },
    "cost-optimized": {
      label: "Budget",
      description: "Cheapest responses, for high-volume work",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "openrouter",
      provider_connection: "openrouter-personal",
      model: "deepseek/deepseek-v4-flash",
    },
    "latency-optimized": {
      label: "Fast",
      description: "Fastest responses, with reasoning turned off",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "openrouter",
      provider_connection: "openrouter-personal",
      model: "anthropic/claude-haiku-4.5",
    },
  },
  chatgpt: {
    balanced: {
      label: "Balanced",
      description: "Good balance of quality, cost, and speed",
      maxTokens: 32000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "chatgpt",
      model: "gpt-5.6-luna",
    },
    "quality-optimized": {
      label: "Quality",
      description: "Best results with the most capable model",
      maxTokens: 32000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "chatgpt",
      model: "gpt-5.6-sol",
    },
    "cost-optimized": {
      label: "Budget",
      description: "Cheapest responses, for high-volume work",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "chatgpt",
      model: "gpt-5.6-luna",
    },
    "latency-optimized": {
      label: "Fast",
      description: "Fastest responses, with reasoning turned off",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "chatgpt",
      model: "gpt-5.6-luna",
    },
  },
  together: {
    balanced: {
      label: "Balanced",
      description: "Good balance of quality, cost, and speed",
      maxTokens: 16000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "together",
      provider_connection: "together-personal",
      model: "MiniMaxAI/MiniMax-M3",
    },
    "quality-optimized": {
      label: "Quality",
      description: "Best results with the most capable model",
      maxTokens: 32000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "together",
      provider_connection: "together-personal",
      model: "MiniMaxAI/MiniMax-M3",
    },
    "cost-optimized": {
      label: "Budget",
      description: "Cheapest responses, for high-volume work",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "together",
      provider_connection: "together-personal",
      model: "MiniMaxAI/MiniMax-M3",
    },
    "latency-optimized": {
      label: "Fast",
      description: "Fastest responses, with reasoning turned off",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "together",
      provider_connection: "together-personal",
      model: "MiniMaxAI/MiniMax-M3",
    },
  },
  "vercel-ai-gateway": {
    balanced: {
      label: "Balanced",
      description: "Good balance of quality, cost, and speed",
      maxTokens: 16000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "vercel-ai-gateway",
      provider_connection: "vercel-ai-gateway-personal",
      model: "anthropic/claude-sonnet-4.6",
    },
    "quality-optimized": {
      label: "Quality",
      description: "Best results with the most capable model",
      maxTokens: 32000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "vercel-ai-gateway",
      provider_connection: "vercel-ai-gateway-personal",
      model: "anthropic/claude-fable-5.1",
    },
    "cost-optimized": {
      label: "Budget",
      description: "Cheapest responses, for high-volume work",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "vercel-ai-gateway",
      provider_connection: "vercel-ai-gateway-personal",
      model: "deepseek/deepseek-v4-flash",
    },
    "latency-optimized": {
      label: "Fast",
      description: "Fastest responses, with reasoning turned off",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "vercel-ai-gateway",
      provider_connection: "vercel-ai-gateway-personal",
      model: "anthropic/claude-haiku-4.5",
    },
  },
  minimax: {
    balanced: {
      label: "Balanced",
      description: "Good balance of quality, cost, and speed",
      maxTokens: 16000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "minimax",
      provider_connection: "minimax-personal",
      model: "MiniMax-M2.7",
    },
    "quality-optimized": {
      label: "Quality",
      description: "Best results with the most capable model",
      maxTokens: 16384,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "minimax",
      provider_connection: "minimax-personal",
      model: "MiniMax-M2.7",
    },
    "cost-optimized": {
      label: "Budget",
      description: "Cheapest responses, for high-volume work",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "minimax",
      provider_connection: "minimax-personal",
      model: "MiniMax-M2.7",
    },
    "latency-optimized": {
      label: "Fast",
      description: "Fastest responses, with reasoning turned off",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "minimax",
      provider_connection: "minimax-personal",
      model: "MiniMax-M2.7",
    },
  },
  atlascloud: {
    balanced: {
      label: "Balanced",
      description: "Good balance of quality, cost, and speed",
      maxTokens: 8192,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "atlascloud",
      provider_connection: "atlascloud-personal",
      model: "deepseek-ai/deepseek-v4-pro",
    },
    "quality-optimized": {
      label: "Quality",
      description: "Best results with the most capable model",
      maxTokens: 8192,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "atlascloud",
      provider_connection: "atlascloud-personal",
      model: "deepseek-ai/deepseek-v4-pro",
    },
    "cost-optimized": {
      label: "Budget",
      description: "Cheapest responses, for high-volume work",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "atlascloud",
      provider_connection: "atlascloud-personal",
      model: "deepseek-ai/deepseek-v4-pro",
    },
    "latency-optimized": {
      label: "Fast",
      description: "Fastest responses, with reasoning turned off",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "atlascloud",
      provider_connection: "atlascloud-personal",
      model: "deepseek-ai/deepseek-v4-pro",
    },
  },
  baseten: {
    balanced: {
      label: "Balanced",
      description: "Good balance of quality, cost, and speed",
      maxTokens: 16000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "baseten",
      provider_connection: "baseten-personal",
      model: "thinkingmachines/inkling",
    },
    "quality-optimized": {
      label: "Quality",
      description: "Best results with the most capable model",
      maxTokens: 32000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "baseten",
      provider_connection: "baseten-personal",
      model: "thinkingmachines/inkling",
    },
    "cost-optimized": {
      label: "Budget",
      description: "Cheapest responses, for high-volume work",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "baseten",
      provider_connection: "baseten-personal",
      model: "thinkingmachines/inkling",
    },
    "latency-optimized": {
      label: "Fast",
      description: "Fastest responses, with reasoning turned off",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "baseten",
      provider_connection: "baseten-personal",
      model: "thinkingmachines/inkling",
    },
  },
  ionet: {
    balanced: {
      label: "Balanced",
      description: "Good balance of quality, cost, and speed",
      maxTokens: 4096,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "ionet",
      provider_connection: "ionet-personal",
      model: "meta-llama/Llama-3.3-70B-Instruct",
    },
    "quality-optimized": {
      label: "Quality",
      description: "Best results with the most capable model",
      maxTokens: 4096,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "ionet",
      provider_connection: "ionet-personal",
      model: "meta-llama/Llama-3.3-70B-Instruct",
    },
    "cost-optimized": {
      label: "Budget",
      description: "Cheapest responses, for high-volume work",
      maxTokens: 4096,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "ionet",
      provider_connection: "ionet-personal",
      model: "meta-llama/Llama-3.3-70B-Instruct",
    },
    "latency-optimized": {
      label: "Fast",
      description: "Fastest responses, with reasoning turned off",
      maxTokens: 4096,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "ionet",
      provider_connection: "ionet-personal",
      model: "meta-llama/Llama-3.3-70B-Instruct",
    },
  },
  poolside: {
    balanced: {
      label: "Balanced",
      description: "Good balance of quality, cost, and speed",
      maxTokens: 16000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "poolside",
      provider_connection: "poolside-personal",
      model: "poolside/laguna-s-2.1",
    },
    "quality-optimized": {
      label: "Quality",
      description: "Best results with the most capable model",
      maxTokens: 32000,
      effort: "high",
      thinking: { enabled: true, streamThinking: true },
      contextWindow: { maxInputTokens: 200000 },
      provider: "poolside",
      provider_connection: "poolside-personal",
      model: "poolside/laguna-s-2.1",
    },
    "cost-optimized": {
      label: "Budget",
      description: "Cheapest responses, for high-volume work",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "poolside",
      provider_connection: "poolside-personal",
      model: "poolside/laguna-s-2.1",
    },
    "latency-optimized": {
      label: "Fast",
      description: "Fastest responses, with reasoning turned off",
      maxTokens: 8192,
      effort: "none",
      thinking: { enabled: false, streamThinking: false },
      contextWindow: { maxInputTokens: 200000 },
      provider: "poolside",
      provider_connection: "poolside-personal",
      model: "poolside/laguna-s-2.1",
    },
  },
};

/**
 * Retire the code-owned default profiles.
 *
 * A default (or managed-source) profile that is still referenced by
 * `activeProfile`, `advisorProfile`, a call-site pin, a mix arm or a
 * conversation or schedule pin becomes an
 * ordinary user profile carrying the body it resolved to on the install's
 * default provider column, plus any label/status overlay its stub carried.
 * Everything else reserved or managed-source is removed, references to it are
 * dropped (mixes left with fewer than two arms go too; database pins are
 * cleared so they fall back to the call site's chain), and `profileOrder` and
 * every `fallbackProfile` pointer are cleaned up. User-owned profiles that
 * shadow a reserved name are left untouched.
 */
export const retireDefaultProfilesMigration: WorkspaceMigration = {
  id: "163-retire-default-profiles",
  description:
    "Turn referenced default profiles into user profiles and remove the rest",
  retryFailedCheckpoint: true,
  async run(workspaceDir: string): Promise<void> {
    const configPath = join(workspaceDir, "config.json");
    if (!existsSync(configPath)) {
      return;
    }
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
    const llm = readObject(config.llm);
    if (llm === null) {
      return;
    }
    const profiles = readObject(llm.profiles) ?? {};
    const column = intentColumn(readObject(llm.defaultProvider));
    const connectionName = readObject(llm.defaultProvider)?.connectionName;

    const retiring = new Set<string>();
    for (const [name, value] of Object.entries(profiles)) {
      const entry = readObject(value);
      if (entry?.source === "managed") {
        retiring.add(name);
      }
    }
    for (const name of RESERVED_PROFILE_NAMES) {
      const entry = readObject(profiles[name]);
      if (entry === null || entry.source === "managed") {
        retiring.add(name);
      }
    }

    const dbPath = join(workspaceDir, "data", "db", "assistant.db");
    const referenced = collectReferences(llm, profiles);
    for (const name of await readDbPins(dbPath)) {
      referenced.add(name);
    }
    for (const name of workflowProfileRefs(join(workspaceDir, "workflows"))) {
      referenced.add(name);
    }
    let changed = false;
    for (const name of retiring) {
      const body =
        referenced.has(name) && column !== null
          ? INTENT_BODIES[column]?.[name]
          : undefined;
      if (body === undefined) {
        continue;
      }
      const stub = readObject(profiles[name]) ?? {};
      const converted: Record<string, unknown> = { ...body, source: "user" };
      if (
        typeof connectionName === "string" &&
        connectionName.length > 0 &&
        column !== "chatgpt"
      ) {
        converted.provider_connection = connectionName;
      }
      // The workspace-owned fields the catalog resolver layered over a
      // default's body, kept by key presence so a stored null survives.
      for (const overlay of ["label", "status", "topP"] as const) {
        if (overlay in stub) {
          converted[overlay] = stub[overlay];
        }
      }
      profiles[name] = converted;
      retiring.delete(name);
      changed = true;
      log.info(
        { profile: name, column },
        "Converted default profile to a user profile",
      );
    }

    // Removing a mix arm can strand the mix itself, so drop until stable.
    const removed = new Set<string>();
    while (retiring.size > 0) {
      for (const name of retiring) {
        removed.add(name);
        if (name in profiles) {
          delete profiles[name];
          changed = true;
        }
      }
      changed = dropReferences(llm, profiles, retiring) || changed;
      retiring.clear();
      for (const [name, value] of Object.entries(profiles)) {
        const mix = readObject(value)?.mix;
        if (Array.isArray(mix) && mix.length < 2) {
          retiring.add(name);
        }
      }
    }

    for (const value of Object.values(profiles)) {
      const entry = readObject(value);
      if (entry !== null && "fallbackProfile" in entry) {
        delete entry.fallbackProfile;
        changed = true;
      }
    }
    if (Array.isArray(llm.profileOrder)) {
      const order = llm.profileOrder.filter(
        (name) => typeof name === "string" && name in profiles,
      );
      if (order.length !== llm.profileOrder.length) {
        llm.profileOrder = order;
        changed = true;
      }
    }

    // Database pins first: if they cannot be cleared, config stays untouched
    // and the next boot retries with the same inputs.
    await clearDbPins(dbPath, removed);
    if (changed) {
      llm.profiles = profiles;
      const tempPath = `${configPath}.tmp`;
      writeFileSync(tempPath, JSON.stringify(config, null, 2) + "\n");
      renameSync(tempPath, configPath);
    }
  },
  down(_workspaceDir: string): void {
    // Forward-only.
  },
};

function intentColumn(
  defaultProvider: Record<string, unknown> | null,
): string | null {
  const provider = defaultProvider?.provider;
  if (typeof provider !== "string") {
    return null;
  }
  if (
    provider === "openai" &&
    defaultProvider?.connectionName === CHATGPT_SUBSCRIPTION_CONNECTION
  ) {
    return "chatgpt";
  }
  return provider in INTENT_BODIES ? provider : null;
}

/**
 * Reserved names quoted anywhere in a saved workflow script. Scripts pass
 * profiles to `agent`/`leaf` as string literals, and a leaf naming a missing
 * profile fails, so any quoted reserved name keeps its preset alive. A false
 * positive only keeps an editable profile the user can delete.
 */
function workflowProfileRefs(dir: string): Set<string> {
  const found = new Set<string>();
  const scan = (path: string, depth: number): void => {
    let entries;
    try {
      entries = readdirSync(path, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) {
        if (depth < 2 && entry.name !== "node_modules") {
          scan(child, depth + 1);
        }
        continue;
      }
      if (!/\.(ts|js|mjs)$/.test(entry.name)) {
        continue;
      }
      let text: string;
      try {
        text = readFileSync(child, "utf-8");
      } catch {
        continue;
      }
      for (const name of RESERVED_PROFILE_NAMES) {
        if (
          text.includes(`"${name}"`) ||
          text.includes(`'${name}'`) ||
          text.includes(`\`${name}\``)
        ) {
          found.add(name);
        }
      }
    }
  };
  scan(dir, 0);
  return found;
}

function collectReferences(
  llm: Record<string, unknown>,
  profiles: Record<string, unknown>,
): Set<string> {
  const names = new Set<string>();
  for (const field of ["activeProfile", "advisorProfile"]) {
    if (typeof llm[field] === "string") {
      names.add(llm[field] as string);
    }
  }
  for (const site of Object.values(readObject(llm.callSites) ?? {})) {
    const profile = readObject(site)?.profile;
    if (typeof profile === "string") {
      names.add(profile);
    }
  }
  for (const value of Object.values(profiles)) {
    const mix = readObject(value)?.mix;
    if (!Array.isArray(mix)) {
      continue;
    }
    for (const arm of mix) {
      const profile = readObject(arm)?.profile;
      if (typeof profile === "string") {
        names.add(profile);
      }
    }
  }
  return names;
}

function dropReferences(
  llm: Record<string, unknown>,
  profiles: Record<string, unknown>,
  removed: ReadonlySet<string>,
): boolean {
  let changed = false;
  for (const field of ["activeProfile", "advisorProfile"]) {
    if (typeof llm[field] === "string" && removed.has(llm[field] as string)) {
      delete llm[field];
      changed = true;
    }
  }
  for (const site of Object.values(readObject(llm.callSites) ?? {})) {
    const entry = readObject(site);
    if (typeof entry?.profile === "string" && removed.has(entry.profile)) {
      delete entry.profile;
      changed = true;
    }
  }
  for (const value of Object.values(profiles)) {
    const entry = readObject(value);
    if (entry === null || !Array.isArray(entry.mix)) {
      continue;
    }
    const arms = entry.mix.filter((arm) => {
      const profile = readObject(arm)?.profile;
      return !(typeof profile === "string" && removed.has(profile));
    });
    if (arms.length !== entry.mix.length) {
      entry.mix = arms;
      changed = true;
    }
  }
  return changed;
}

async function readDbPins(path: string): Promise<string[]> {
  if (!existsSync(path)) {
    return [];
  }
  const names: string[] = [];
  await withDbRetry(() => {
    names.length = 0;
    const db = new Database(path, { readonly: true });
    try {
      for (const table of PROFILE_PIN_TABLES) {
        if (!tableHasColumn(db, table, "inference_profile")) {
          continue;
        }
        const rows = db
          .query(
            `SELECT DISTINCT inference_profile AS name FROM ${table} WHERE inference_profile IS NOT NULL`,
          )
          .all() as Array<{ name?: unknown }>;
        for (const row of rows) {
          if (typeof row.name === "string") {
            names.push(row.name);
          }
        }
      }
    } finally {
      db.close();
    }
  });
  return names;
}

async function clearDbPins(
  path: string,
  removed: ReadonlySet<string>,
): Promise<void> {
  if (removed.size === 0 || !existsSync(path)) {
    return;
  }
  await withDbRetry(() => {
    const db = new Database(path);
    try {
      for (const table of PROFILE_PIN_TABLES) {
        if (!tableHasColumn(db, table, "inference_profile")) {
          continue;
        }
        for (const name of removed) {
          db.query(
            `UPDATE ${table} SET inference_profile = NULL WHERE inference_profile = ?`,
          ).run(name);
        }
      }
    } finally {
      db.close();
    }
  });
}

function tableHasColumn(
  db: Database,
  table: (typeof PROFILE_PIN_TABLES)[number],
  column: string,
): boolean {
  const rows = db.query(`PRAGMA table_info(${table})`).all() as Array<{
    name?: unknown;
  }>;
  return rows.some((row) => row.name === column);
}

async function withDbRetry(attempt: () => void): Promise<void> {
  for (let index = 0; ; index += 1) {
    try {
      attempt();
      return;
    } catch (err) {
      if (index >= DB_ATTEMPTS - 1) {
        throw new Error(
          `Could not update default-profile pins after ${DB_ATTEMPTS} attempts`,
          { cause: err },
        );
      }
      log.warn({ err, attempt: index }, "Could not update pins; retrying");
      await Bun.sleep(DB_RETRY_BASE_DELAY_MS * 2 ** index);
    }
  }
}

function readObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

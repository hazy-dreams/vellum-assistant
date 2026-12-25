import {
  resolveEntryProviderKind,
  usesChatgptSubscription,
} from "../providers/connection-resolution.js";
import { ROUTING_IDENTITY_PROVIDERS } from "../providers/inference/auth.js";
import {
  getCatalogProviderForModel,
  PROVIDER_CATALOG,
} from "../providers/model-catalog.js";
import { type InputModalities, modalitiesOf } from "./input-modalities.js";
import { resolveCallSiteConfig, selectWinningProfile } from "./llm-resolver.js";
import {
  type ContextWindow,
  DEFAULT_CONTEXT_WINDOW_MAX_INPUT_TOKENS,
  type LLMCallSite,
  type LLMConfig,
} from "./schemas/llm.js";
import type { ContextWindowConfig } from "./types.js";

/** An agent harness that keeps, and compacts, its own copy of a conversation. */
export type AgentHarness = "claude" | "codex";

/** The agent harness a route's conversations run in, if any. */
function resolveHarness(route: {
  provider: string;
  provider_connection?: string;
}): AgentHarness | null {
  if (usesChatgptSubscription(route)) {
    return "codex";
  }
  const { provider } = route;
  return (resolveEntryProviderKind(provider) ?? provider) === "claude-agent-sdk"
    ? "claude"
    : null;
}

export interface EffectiveContextWindow {
  provider: string;
  /** The agent harness the route's conversations run in, if any. */
  harness: AgentHarness | null;
  model: string;
  /** The winning profile's input policy, when it sets one. */
  inputModalities?: InputModalities;
  enabled: boolean;
  maxInputTokens: number;
  modelMaxInputTokens: number;
  defaultInputTokens: number;
  compactThreshold: number;
  summaryBudgetRatio: number;
  targetBudgetRatio: number;
  overflowRecovery: ContextWindow["overflowRecovery"];
  isLongContextEnabled: boolean;
  maxOutputTokens?: number;
}

export function resolveEffectiveContextWindow({
  llm,
  callSite,
  overrideProfile,
  forceOverrideProfile,
  selectionSeed,
}: {
  llm: LLMConfig;
  callSite: LLMCallSite;
  overrideProfile?: string;
  /**
   * Float `overrideProfile` above the call-site layers (see
   * `ResolveCallSiteOpts.forceOverrideProfile`). Threaded so context-window
   * sizing reflects the same profile the dispatch path resolves.
   */
  forceOverrideProfile?: boolean;
  /**
   * Per-conversation mix seed (the conversation id). Threaded so context-window
   * sizing for a mix profile reflects the same arm the dispatch path picks.
   */
  selectionSeed?: string;
}): EffectiveContextWindow {
  const selection = { overrideProfile, forceOverrideProfile, selectionSeed };
  const resolved = resolveCallSiteConfig(callSite, llm, selection);
  const winner = selectWinningProfile(callSite, llm, selection).entry;
  // Routing identities dispatch built-in catalog models, so the model's
  // catalog owner carries their limits. An entry-name provider resolves
  // through its row's kind instead: a custom-endpoint kind has no catalog
  // models, so its models keep the conservative default even when a model
  // id collides with a built-in one (the custom endpoint's "gpt-5.5" is not
  // OpenAI's). Labels with no row fall back to the model's catalog owner.
  const catalogProviderId = ROUTING_IDENTITY_PROVIDERS.has(resolved.provider)
    ? getCatalogProviderForModel(resolved.model)
    : PROVIDER_CATALOG.some((p) => p.id === resolved.provider)
      ? resolved.provider
      : (resolveEntryProviderKind(resolved.provider) ??
        getCatalogProviderForModel(resolved.model));
  const catalogModel = PROVIDER_CATALOG.find(
    (provider) => provider.id === catalogProviderId,
  )?.models.find((model) => model.id === resolved.model);

  const harness = resolveHarness(resolved);
  // Claude Code and Codex own their models' limits, so the catalog doesn't cap
  // the budget a subscription profile sets.
  const modelMaxInputTokens = harness
    ? resolved.contextWindow.maxInputTokens
    : (catalogModel?.contextWindowTokens ??
      DEFAULT_CONTEXT_WINDOW_MAX_INPUT_TOKENS);
  const defaultInputTokens =
    catalogModel?.defaultContextWindowTokens ??
    DEFAULT_CONTEXT_WINDOW_MAX_INPUT_TOKENS;
  const maxInputTokens = Math.min(
    resolved.contextWindow.maxInputTokens,
    modelMaxInputTokens,
  );

  return {
    provider: resolved.provider,
    harness,
    model: resolved.model,
    inputModalities: modalitiesOf(winner ?? undefined),
    enabled: resolved.contextWindow.enabled,
    maxInputTokens,
    modelMaxInputTokens,
    defaultInputTokens,
    compactThreshold: resolved.contextWindow.compactThreshold,
    summaryBudgetRatio: resolved.contextWindow.summaryBudgetRatio,
    targetBudgetRatio: resolved.contextWindow.targetBudgetRatio,
    overflowRecovery: resolved.contextWindow.overflowRecovery,
    isLongContextEnabled: maxInputTokens > defaultInputTokens,
    maxOutputTokens: catalogModel?.maxOutputTokens,
  };
}

export function contextWindowConfigFromEffective(
  base: ContextWindowConfig,
  effective: EffectiveContextWindow,
): ContextWindowConfig {
  return {
    ...base,
    enabled: effective.enabled,
    maxInputTokens: effective.maxInputTokens,
    targetBudgetRatio: effective.targetBudgetRatio,
    compactThreshold: effective.compactThreshold,
    summaryBudgetRatio: effective.summaryBudgetRatio,
    overflowRecovery: effective.overflowRecovery,
  };
}

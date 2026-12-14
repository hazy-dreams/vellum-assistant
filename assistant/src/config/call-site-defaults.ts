import { type LLMCallSite } from "./schemas/llm.js";

/**
 * The two background helper tiers. A call site with no profile of its own in
 * `llm.callSites` runs on the profile named by its tier's `llm` field.
 */
export const HELPER_PROFILE_FIELDS = {
  smart: "smartHelperProfile",
  fast: "fastHelperProfile",
} as const;
export type HelperTier = keyof typeof HELPER_PROFILE_FIELDS;

type CallSiteDefaultConfig = {
  /**
   * Helper tier the call site falls back to when `llm.callSites` pins no
   * profile for it. Omitted only for `mainAgent`, which runs on
   * `llm.activeProfile`.
   */
  helper?: HelperTier;
  /**
   * Direct model pin overriding the resolved profile's model. The resolver
   * treats a bare model pin as catalog-implied: it stamps the model's
   * catalog provider (see `resolveOverrideOrDefault`). Reserve for call sites
   * whose latency envelope the profile's model cannot meet.
   */
  model?: string;
  maxTokens?: number;
  effort?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
  temperature?: number | null;
  thinking?: { enabled?: boolean; streamThinking?: boolean };
  contextWindow?: { maxInputTokens?: number };
  /**
   * Opt the call site out of prompt caching. Set for one-shot call sites
   * whose prompts never repeat — or repeat slower than the cache TTL — so
   * each call would pay the cache-write premium without a future read.
   * Telemetry confirms ~0–5% cache hit rates on these sites.
   */
  disableCache?: boolean;
};

export const CALL_SITE_DEFAULTS: Record<LLMCallSite, CallSiteDefaultConfig> = {
  mainAgent: {},
  subagentSpawn: { helper: "smart" },
  compactionAgent: { helper: "smart" },
  patternScan: { helper: "fast" },
  narrativeRefinement: { helper: "fast" },
  callAgent: { helper: "fast" },
  memoryConsolidation: { helper: "smart", disableCache: true },
  identityIntro: { helper: "fast" },
  emptyStateGreeting: { helper: "fast" },

  memoryRouter: {
    helper: "fast",
    contextWindow: { maxInputTokens: 1000000 },
  },
  // Forced-tool selection over a numbered candidate pool: the model picks ids,
  // it does not reason its way to an answer. `effort` has to be named here
  // because a call-site tweak only overrides the fields it lists, so leaving it
  // off inherits the winning profile's effort.
  // Low effort matches `recall`, the sibling site doing the same kind of
  // bounded judgment, and keeps retrieval latency low on escalated voice turns.
  memoryV3SelectL2: {
    helper: "fast",
    temperature: 0,
    effort: "low",
    thinking: { enabled: false, streamThinking: false },
  },
  recall: {
    helper: "fast",
    maxTokens: 4096,
    effort: "low",
    thinking: { enabled: false, streamThinking: false },
    temperature: 0,
    disableCache: true,
  },
  conversationStarters: {
    helper: "fast",
    effort: "low",
    thinking: { enabled: false },
  },

  filingAgent: { helper: "fast" },
  memoryExtraction: { helper: "fast" },
  memoryRetrieval: { helper: "fast" },
  memoryRetrospective: { helper: "fast" },
  memoryV2Migration: { helper: "fast" },
  memoryV2Sweep: { helper: "fast" },
  memoryV2Consolidation: { helper: "smart" },
  conversationSummarization: { helper: "fast" },
  conversationTitle: { helper: "fast", disableCache: true },
  approvalCopy: { helper: "fast" },
  approvalConversation: { helper: "fast" },
  trustRuleSuggestion: { helper: "fast" },
  styleAnalyzer: { helper: "fast" },
  inference: { helper: "fast" },
  // Vision captioning for the image-fallback plugin. The plugin resolves a
  // vision-capable profile itself via `doesSupportVision` and passes it as an
  // `overrideProfile`, so the helper tier only applies when it finds none.
  vision: { helper: "fast" },

  heartbeatAgent: {
    helper: "fast",
  },
  commitMessage: {
    helper: "fast",
    maxTokens: 120,
    temperature: 0.2,
    effort: "low",
    thinking: { enabled: false },
  },
  guardianQuestionCopy: {
    helper: "fast",
    effort: "low",
    thinking: { enabled: false },
  },
  notificationDecision: {
    helper: "fast",
    effort: "low",
    thinking: { enabled: false },
  },
  preferenceExtraction: {
    helper: "fast",
    effort: "low",
    thinking: { enabled: false },
  },
  // Voice intent classification and explicit selected-text edits are
  // latency-sensitive: the caller is waiting for insertion or dispatch.
  interactionClassifier: {
    helper: "fast",
    effort: "low",
    thinking: { enabled: false },
  },
  // Progress narration only helps when it arrives before the next real output.
  voiceProgressNarration: {
    helper: "fast",
    effort: "low",
    thinking: { enabled: false },
  },
  // The front-door leg fronts EVERY unified live-voice turn and its leading
  // tokens ARE the endpointing/triage verdict, so both TTFT variance and
  // judgment quality gate the whole call. Live drives showed the
  // previous upstream with multi-second
  // cross-session TTFT tails and over-escalation of small talk under open-task
  // context pressure.
  voiceFrontDoor: {
    helper: "fast",
    effort: "low",
    thinking: { enabled: false },
  },
  // The judge runs only when this resolves to a TypeSafe profile; otherwise
  // the front door's own decision stands.
  voiceEscalationJudge: {
    helper: "fast",
  },
  // The barge-in continuation judge remains off until a TypeSafe profile is
  // pinned here (see live-voice/continuation-judge.ts).
  voiceContinuationJudge: { helper: "fast" },
  // Names the background continuation a barge-in spawns, from the interrupted
  // transcript. The label is fixed at spawn, so the call runs under a short
  // timeout and the deterministic label stands in when it misses; that makes
  // the latency-class profile wasted spend here.
  voiceContinuationLabel: {
    helper: "fast",
    effort: "low",
    thinking: { enabled: false },
    disableCache: true,
  },
  inviteInstructionGenerator: {
    helper: "fast",
    effort: "low",
    thinking: { enabled: false },
  },
  skillCategoryInference: {
    helper: "fast",
    effort: "low",
    thinking: { enabled: false },
  },
  homeGreeting: {
    helper: "fast",
    maxTokens: 60,
    effort: "low",
    thinking: { enabled: false },
    temperature: 0.7,
    disableCache: true,
  },
  homeSuggestedPrompts: {
    helper: "fast",
    maxTokens: 512,
    effort: "low",
    thinking: { enabled: false },
    disableCache: true,
  },
  // A per-leaf `profile` option or a `workflowLeaf` call-site override takes
  // precedence over the helper tier.
  workflowLeaf: {
    helper: "fast",
    effort: "low",
    thinking: { enabled: false },
  },
};

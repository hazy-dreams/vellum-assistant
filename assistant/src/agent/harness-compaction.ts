import type { AgentHarness } from "../config/llm-context-resolution.js";
import { stripInjectionsForCompaction } from "../context/strip-injections.js";
import { defaultCompact } from "../plugins/defaults/compaction/compact.js";
import type { ContextWindowResult } from "../plugins/defaults/compaction/window-manager.js";
import { heldCodexSession } from "../providers/openai/codex-session/state.js";
import type { Message, ProviderResponse } from "../providers/types.js";
import { claudeSessionHolds } from "./claude-sdk/session.js";
import type { AgentEvent } from "./loop.js";

/**
 * Whether the route's harness compacts this conversation, so Vellum's own
 * compactor stays out. That takes a session which already holds the
 * conversation: history the harness has yet to receive arrives in one request,
 * and has to fit into it.
 */
export function harnessCompacts(
  harness: AgentHarness | null | undefined,
  conversationDir: string | null,
  messages: Message[],
): boolean {
  switch (harness) {
    case "claude":
      return claudeSessionHolds(conversationDir, messages);
    case "codex":
      return heldCodexSession(conversationDir, messages) !== undefined;
    default:
      return false;
  }
}

/**
 * Index where the verbatim tail starts after a harness compaction. Like the
 * harness, keep the last exchange: from the last assistant message on, or
 * nothing when there is none past the head.
 */
export function harnessTailStart(messages: Message[]): number {
  for (let index = messages.length - 1; index >= 1; index--) {
    if (messages[index]!.role === "assistant") {
      return index;
    }
  }
  return messages.length;
}

/** A compaction only the harness can read, which leaves `messages` complete. */
export function harnessCompactionResult(
  messages: Message[],
  { usage, model }: ProviderResponse,
  maxInputTokens: number,
): ContextWindowResult {
  return {
    messages,
    compacted: false,
    previousEstimatedInputTokens: usage.inputTokens,
    estimatedInputTokens: usage.outputTokens,
    maxInputTokens,
    thresholdTokens: 0,
    compactedMessages: 0,
    compactedPersistedMessages: 0,
    summaryCalls: 1,
    summaryInputTokens: usage.inputTokens,
    summaryOutputTokens: usage.outputTokens,
    summaryModel: model,
    summaryText: "",
  };
}

/**
 * Saves compactions an agent harness runs on its own session into the
 * conversation, through the same events and durable commit as Vellum's
 * compactor. `started` shows the compaction while the harness works;
 * `finished` saves the harness's summary, and `kept` a compaction whose
 * summary only the harness can read.
 */
export class HarnessCompaction {
  private pending: { compactionId: string; startedAt: number } | null = null;

  constructor(
    private readonly options: {
      conversationId: string;
      requestId: string;
      emit: (event: AgentEvent) => void | Promise<void>;
      injectionLedgerResets?: Set<string>;
    },
  ) {}

  async started(messages: Message[]): Promise<void> {
    if (this.pending) {
      return;
    }
    this.pending = {
      compactionId: crypto.randomUUID(),
      startedAt: Date.now(),
    };
    await this.options.emit({
      type: "context_compacting",
      compactionId: this.pending.compactionId,
      requestId: this.options.requestId,
      trigger: "budget",
      startedAt: this.pending.startedAt,
      messages,
    });
  }

  /** Saves `summary` over `messages` and returns the history to continue from. */
  async finished(messages: Message[], summary: string): Promise<Message[]> {
    return this.save(messages, () =>
      defaultCompact({
        conversationId: this.options.conversationId,
        messages,
        force: true,
        fixedTailStartIndex: harnessTailStart(messages),
        harnessSummary: summary,
      }),
    );
  }

  /**
   * Records a compaction the harness keeps to itself. `messages` keep every
   * turn, but lose Vellum's own notes: the harness may have dropped those, so
   * the next turn has to send them again.
   */
  async kept(
    messages: Message[],
    compaction: ProviderResponse,
    maxInputTokens: number,
  ): Promise<Message[]> {
    return this.save(messages, async () =>
      harnessCompactionResult(messages, compaction, maxInputTokens),
    );
  }

  private async save(
    messages: Message[],
    compact: () => Promise<ContextWindowResult>,
  ): Promise<Message[]> {
    await this.started(messages);
    const { compactionId, startedAt } = this.pending!;
    this.pending = null;
    const { requestId, emit } = this.options;
    await emit({ type: "history_stripped", compactionId });
    const result = await compact();
    await emit({
      type: "compaction_completed",
      compactionId,
      requestId,
      trigger: "budget",
      startedAt,
      finishedAt: Date.now(),
      ...result,
    });
    if (result.compacted) {
      return result.messages;
    }
    // Match the durable base the dispatcher committed for an unsaved pass.
    return this.options.injectionLedgerResets?.delete(compactionId)
      ? stripInjectionsForCompaction(messages)
      : messages;
  }
}

import { stripInjectionsForCompaction } from "../context/strip-injections.js";
import { defaultCompact } from "../plugins/defaults/compaction/compact.js";
import type { Message } from "../providers/types.js";
import type { AgentEvent } from "./loop.js";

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

/**
 * Saves compactions an agent harness runs on its own session into the
 * conversation, through the same events and durable commit as Vellum's
 * compactor. `started` shows the compaction while the harness works;
 * `finished` saves the harness's summary.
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
    await this.started(messages);
    const { compactionId, startedAt } = this.pending!;
    this.pending = null;
    const { conversationId, requestId, emit } = this.options;
    await emit({ type: "history_stripped", compactionId });
    const result = await defaultCompact({
      conversationId,
      messages,
      force: true,
      fixedTailStartIndex: harnessTailStart(messages),
      harnessSummary: summary,
    });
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

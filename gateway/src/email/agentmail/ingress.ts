/**
 * The one door every AgentMail message walks through into the assistant.
 *
 * The live connection and the catch-up poll both hand over only a message id.
 * The message is fetched, checked and delivered here, so which path found it
 * first makes no difference, and the durable claim answers the second one.
 */

import type { Logger } from "pino";

import type { ConversationTaskQueue } from "../../channels/conversation-queue.js";
import type { GatewayConfig } from "../../config.js";
import { StringDedupCache } from "../../dedup-cache.js";
import {
  commitInboundEvent,
  releaseInboundEvent,
  reserveInboundEvent,
} from "../../db/inbound-dedup-store.js";
import { runEmailInboundPipeline } from "../inbound-pipeline.js";
import { AgentMailApiError, type AgentMailClient } from "./client.js";
import { isDeliverable, toEmailPayload } from "./normalize.js";

/**
 * `retry` means the message never reached a decision and must be seen again.
 * Everything else is final, including mail left in the inbox. A rate limit is
 * thrown instead, so the read stops rather than asking for the next message.
 */
export type InboundOutcome = "handled" | "retry";

export interface AgentMailIngressOptions {
  readonly config: GatewayConfig;
  readonly log: Logger;
  readonly client: Pick<AgentMailClient, "getMessage" | "reply">;
  readonly inboxId: string;
  readonly address: string;
  /** Mail stored before this is history, not new mail. */
  readonly connectedAtMs: number;
  readonly queue: ConversationTaskQueue;
  readonly notifyRecordActivity: () => void;
  readonly isStopped: () => boolean;
  /** Injectable for tests; defaults to the shared email pipeline. */
  readonly deliver?: typeof runEmailInboundPipeline;
}

export function createAgentMailIngress(
  options: AgentMailIngressOptions,
): (messageId: string) => Promise<InboundOutcome> {
  const { log, client, inboxId } = options;
  // The pipeline's own cache is for webhook retries. An empty key keeps it
  // out of the way: the durable claim below is what decides here.
  const dedupCache = new StringDedupCache();

  async function deliver(messageId: string): Promise<InboundOutcome> {
    const message = await client.getMessage(messageId);
    if (!message) {
      log.warn({ messageId }, "AgentMail message is gone or unreadable");
      return "handled";
    }
    if (
      !isDeliverable(message) ||
      Date.parse(message.created_at) < options.connectedAtMs
    ) {
      return "handled";
    }
    const vellumPayload = toEmailPayload(message, options.address);
    if (vellumPayload.from.toLowerCase() === options.address.toLowerCase()) {
      return "handled";
    }
    if (options.isStopped()) {
      return "retry";
    }
    options.notifyRecordActivity();
    const response = await (options.deliver ?? runEmailInboundPipeline)({
      config: options.config,
      log,
      label: "AgentMail",
      source: "agentmail",
      dedupCache,
      dedupKey: "",
      vellumPayload,
      traceId: undefined,
      sendReply: async ({ kind, to, text }) => {
        // A stranger's mail sits quietly, so it is never told it was refused.
        if (kind === "denial") {
          return;
        }
        try {
          await client.reply(messageId, { to, text });
          log.info({ messageId }, `Sent ${kind} reply via AgentMail`);
        } catch (err) {
          // The code is already spent. Failing here would redeliver the email
          // and have it judged a second time as an ordinary message.
          log.error({ err, messageId }, `Failed to send ${kind} reply`);
        }
      },
      holdBelowFloor: true,
    });
    return response.ok ? "handled" : "retry";
  }

  // In arrival order across the inbox, so two replies sent a moment apart
  // reach the conversation in the order they were written.
  return (messageId) =>
    options.queue.enqueue(inboxId, async () => {
      if (options.isStopped()) {
        return "retry";
      }
      const key = {
        sourceChannel: "email",
        externalChatId: inboxId,
        externalMessageId: messageId,
      };
      if (!reserveInboundEvent(key)) {
        return "handled";
      }
      let outcome: InboundOutcome = "retry";
      try {
        outcome = await deliver(messageId);
      } catch (err) {
        if (err instanceof AgentMailApiError && err.isRateLimit) {
          throw err;
        }
        log.error({ err, messageId }, "AgentMail message failed; will retry");
      } finally {
        if (outcome === "retry") {
          releaseInboundEvent(key);
        } else {
          commitInboundEvent(key);
        }
      }
      return outcome;
    });
}

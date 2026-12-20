/**
 * The one door every Linq message walks through into the assistant.
 *
 * The relay and the poller both end here, so a message is gated, deduped
 * and handed over the same way whichever path found it first. The dedup
 * claim is the gateway's durable inbound store, keyed on Linq's message id:
 * the second path to arrive is answered as already handled.
 *
 * Only explicit iMessages from the pinned sender and active guardian binding
 * enter the shared admission pipeline.
 */

import { canonicalHandle } from "@vellumai/service-contracts/linq";
import type { Logger } from "pino";

import {
  appendFailedAttachmentNotice,
  ingestAttachments,
} from "../../attachments/ingest.js";
import type {
  GatewayInboundEvent,
  InboundReplyTarget,
} from "../../channels/inbound-event.js";
import type { GatewayConfig } from "../../config.js";
import {
  createConversationTaskQueue,
  type ConversationTaskQueue,
} from "../../channels/conversation-queue.js";
import {
  commitInboundEvent,
  releaseInboundEvent,
  reserveInboundEvent,
} from "../../db/inbound-dedup-store.js";
import {
  handleInbound,
  type InboundResult,
} from "../../handlers/handle-inbound.js";
import { resolveAdmissionPolicy } from "../../risk/admission-policy-cache.js";
import { resolveTrustVerdict } from "../../risk/trust-verdict-resolver.js";
import { uploadAttachment } from "../../runtime/client.js";
import { downloadLinqFile } from "./download.js";
import type { InboundOutcome } from "./poller.js";
import type { LinqClient } from "./client.js";
import {
  fromPolledMessage,
  normalizeLinqInbound,
  quoteOf,
  withEdit,
  type LinqEdit,
  type LinqInbound,
  type LinqReplyTarget,
} from "./normalize.js";

export interface LinqIngressOptions {
  readonly config: GatewayConfig;
  readonly log: Logger;
  readonly client: Pick<LinqClient, "getMessage" | "markChatRead">;
  readonly chatId: string;
  readonly guardianHandle: string;
  readonly queue: ConversationTaskQueue;
  readonly notifyRecordActivity: () => void;
  readonly isStopped?: () => boolean;
  readonly admissionFloorMs?: number;
  /** Injectable for tests; defaults to the real gateway pipeline. */
  readonly deliver?: typeof handleInbound;
}

/**
 * Whether the pipeline reached a decision about the message.
 *
 * `handleInbound` reports a failed runtime forward as a quiet
 * `{ forwarded: false, rejected: false }` rather than a throw. Every other
 * unforwarded result is a decision (refused, or consumed by a verification or
 * invite intercept) and sending the message again would change nothing.
 */
export function reachedAnOutcome(result: InboundResult): boolean {
  return (
    result.forwarded ||
    result.rejected ||
    result.verificationIntercepted === true ||
    result.inviteIntercepted === true
  );
}

/**
 * Fetch the event's photos and files and store them with the assistant. One
 * that can't be fetched becomes a note in the text instead of a retry, since
 * a file that never downloads would hold up every later message.
 */
async function receiveAttachments(
  config: GatewayConfig,
  event: GatewayInboundEvent,
  log: Logger,
): Promise<string[]> {
  const result = await ingestAttachments(
    config,
    "imessage",
    event.message.attachments ?? [],
    log,
    {
      download: downloadLinqFile,
      // Only the guardian gets this far, so any file type is accepted.
      upload: (downloaded) =>
        uploadAttachment(
          config,
          { ...downloaded, trustedSource: true },
          { skipCircuitBreaker: true },
        ),
      failurePolicy: { mode: "skip" },
    },
  );
  event.message.content = appendFailedAttachmentNotice(
    event.message.content,
    result,
  );
  return result.attachmentIds;
}

/**
 * Read the bubble a reply was made to. One that can't be read leaves an empty
 * target, so the assistant still knows the message is a reply.
 */
async function readReplyTarget(
  { client, chatId, log }: LinqIngressOptions,
  target: LinqReplyTarget,
): Promise<InboundReplyTarget> {
  try {
    const message = fromPolledMessage(
      await client.getMessage(target.messageId),
    );
    return message?.chatId === chatId ? quoteOf(message, target.partIndex) : {};
  } catch (err) {
    log.warn({ err }, "Could not read the message a reply was made to");
    return {};
  }
}

export function createLinqIngress(
  options: LinqIngressOptions,
): (inbound: LinqInbound) => Promise<InboundOutcome> {
  const { config, log, queue } = options;
  const deliver = options.deliver ?? handleInbound;
  const guardianHandle = canonicalHandle(options.guardianHandle);
  const callback = new URL("/deliver/imessage", config.gatewayInternalBaseUrl);
  callback.searchParams.set("chatId", options.chatId);

  return (inbound) => {
    if (options.admissionFloorMs !== undefined) {
      const sent = Date.parse(inbound.sentAt ?? "");
      if (!Number.isFinite(sent) || sent < options.admissionFloorMs) {
        return Promise.resolve("handled");
      }
    }
    const result = normalizeLinqInbound(inbound);
    if (result.dropped) {
      if (result.reason !== "from_me") {
        log.info(
          { reason: result.reason, messageId: inbound.messageId },
          "Linq message dropped before the gate",
        );
      }
      return Promise.resolve("handled");
    }
    const event = result.event;
    if (
      !guardianHandle ||
      event.source.chatType !== "imessage" ||
      event.actor.actorExternalId !== guardianHandle ||
      event.message.conversationExternalId !== options.chatId
    ) {
      return Promise.resolve("handled");
    }
    const key = {
      sourceChannel: "imessage",
      externalChatId: event.message.conversationExternalId,
      externalMessageId: event.message.externalMessageId,
    };

    // Per chat, in arrival order: two texts sent a second apart must reach
    // the conversation in the order they were typed.
    return queue.enqueue(
      key.externalChatId,
      async (): Promise<InboundOutcome> => {
        if (options.isStopped?.()) {
          return "retry";
        }
        if (!reserveInboundEvent(key)) {
          return "handled";
        }

        let failed = false;
        let failure: unknown;
        try {
          const trust = await resolveTrustVerdict({
            channelType: "imessage",
            actorExternalId: guardianHandle,
          });
          if (options.isStopped?.()) {
            releaseInboundEvent(key);
            return "retry";
          }
          if (
            trust.trustClass !== "guardian" ||
            trust.resolutionFailed ||
            trust.status !== "active" ||
            !trust.guardianPrincipalId ||
            trust.guardianDeliveryChatId !== options.chatId ||
            trust.guardianExternalUserId?.toLowerCase() !== guardianHandle
          ) {
            commitInboundEvent(key);
            return "handled";
          }
          options.notifyRecordActivity();
          // `deliver` refuses every message while the channel is turned off.
          const refused = resolveAdmissionPolicy("imessage") === "no_one";
          const attachmentIds = refused
            ? []
            : await receiveAttachments(config, event, log);
          if (inbound.replyTo && !refused) {
            event.source.replyTo = await readReplyTarget(
              options,
              inbound.replyTo,
            );
          }
          if (options.isStopped?.()) {
            releaseInboundEvent(key);
            return "retry";
          }
          const result = await deliver(config, event, {
            replyCallbackUrl: callback.href,
            ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
          });
          failed = !reachedAnOutcome(result);
          if (result.forwarded && event.message.eventKind === "message") {
            // Not awaited: a slow receipt must not hold up the next message.
            void options.client.markChatRead(options.chatId).catch((err) => {
              log.warn({ err }, "Could not mark the iMessage chat as read");
            });
          }
        } catch (err) {
          // A circuit-open runtime arrives as a throw; anything else is a bug
          // that should still not cost the message.
          failed = true;
          failure = err;
        }
        if (failed) {
          // Never reached the assistant. Release the claim so the next poll
          // pass, which this outcome also holds the watermark for, retries it.
          releaseInboundEvent(key);
          log.error(
            { err: failure, messageId: key.externalMessageId },
            "Linq message could not be handed to the assistant; will retry",
          );
          return "retry";
        }
        commitInboundEvent(key);
        return "handled";
      },
    );
  };
}

/**
 * Take in edits, one at a time and skipping any older than the one already
 * applied, so the latest wording wins however they arrive. Each is rebuilt from Linq's copy of the message and
 * then passes every check a new message does. Nothing lists past edits, so one
 * that can't be looked up is logged and lost.
 */
export function createLinqEditIngress(
  {
    client,
    chatId,
    log,
    isStopped,
  }: Pick<LinqIngressOptions, "chatId" | "log" | "isStopped"> & {
    readonly client: Pick<LinqClient, "getMessage">;
  },
  ingress: (inbound: LinqInbound) => Promise<InboundOutcome>,
): (edit: LinqEdit) => Promise<void> {
  const edits = createConversationTaskQueue();
  // In memory is enough: a restart opens a new subscription, so an edit still
  // on its way to the old one never arrives.
  const appliedAt = new Map<string, number>();
  return (edit) => {
    // The subscription covers the whole account, not just this chat.
    if (edit.chatId !== chatId) {
      return Promise.resolve();
    }
    return edits.enqueue(chatId, async () => {
      if (isStopped?.()) {
        return;
      }
      const messageId = edit.editedMessageId;
      const part = `${messageId}:${edit.partIndex}`;
      const editedAt = Date.parse(edit.editedAt);
      if (editedAt < (appliedAt.get(part) ?? 0)) {
        log.info({ messageId }, "Skipped a Linq edit older than the last one");
        return;
      }
      try {
        const inbound = withEdit(
          fromPolledMessage(await client.getMessage(messageId)),
          edit,
        );
        if (!inbound) {
          log.warn({ messageId }, "Linq edit did not match its message");
          return;
        }
        if ((await ingress(inbound)) === "handled") {
          appliedAt.set(part, editedAt);
        }
      } catch (err) {
        log.warn({ err, messageId }, "Could not read an edited Linq message");
      }
    });
  };
}

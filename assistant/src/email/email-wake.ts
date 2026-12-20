/**
 * Waking one chosen conversation when mail arrives.
 *
 * Left alone, each email thread is a conversation of its own. A guardian who
 * wants to hear about mail somewhere they already are can name a conversation
 * instead. It is told that mail came and who sent it, and the mail itself
 * stays in the inbox for the assistant to read.
 */

import { encodeEmailId } from "@vellumai/service-contracts/channels";

import { isSidebarDoneEnabled } from "../config/sidebar-done-gate.js";
import { INTERNAL_GUARDIAN_TRUST_CONTEXT } from "../daemon/trust-context.js";
import type { TrustContext } from "../daemon/trust-context-types.js";
import { getConversation } from "../persistence/conversation-crud.js";
import {
  deferRetryUntilIdle,
  markProcessed,
  markRetryableFailure,
} from "../persistence/delivery-status.js";
import { wakeAgentForOpportunity } from "../runtime/agent-wake.js";
import { getLogger } from "../util/logger.js";
import { getAgentMailInbox } from "./agentmail.js";

const log = getLogger("email-wake");

/**
 * The chosen conversation, or undefined when none is chosen or the chosen one
 * can no longer be woken. Mail then goes to its thread's own conversation.
 */
export function getEmailWakeConversationId(): string | undefined {
  const conversationId = getAgentMailInbox()?.conversationId;
  if (!conversationId) {
    return undefined;
  }
  const conversation = getConversation(conversationId);
  if (
    !conversation ||
    (conversation.archivedAt != null && !isSidebarDoneEnabled())
  ) {
    log.warn(
      { conversationId },
      "The conversation chosen for email is gone; using the thread's own",
    );
    return undefined;
  }
  return conversationId;
}

const SENDER: Record<TrustContext["trustClass"], string> = {
  guardian: "your guardian, whose address is verified",
  trusted_contact: "a trusted contact, not your guardian",
  unverified_contact: "a contact who is not verified",
  unknown: "someone you don't know",
};

/**
 * Tell the conversation about one admitted email, and settle its inbound
 * event. A wake that could not run leaves the event for the retry sweep.
 *
 * The turn runs as the assistant's own background work, because the words that
 * start it are ours and not the sender's: it can see the conversation, and
 * anything that needs the guardian's approval is refused.
 */
export async function wakeForEmail(params: {
  eventId: string;
  conversationId: string;
  messageId: string;
  trustContext: TrustContext;
}): Promise<void> {
  const { eventId, conversationId, trustContext } = params;
  const id = encodeEmailId(params.messageId);
  const from = trustContext.requesterIdentifier ?? "unknown address";
  try {
    const result = await wakeAgentForOpportunity({
      conversationId,
      source: "email",
      hint:
        `A new email arrived in your inbox from ${SENDER[trustContext.trustClass]}. ` +
        `Read it with \`assistant email download ${id}\`. ` +
        `To answer your guardian by email, run \`assistant email reply ${id}\`. ` +
        "Emailing anyone else needs your guardian's approval first. " +
        "What you write here goes to this conversation, not to the sender.",
      persistTriggerAsEvent: true,
      untrustedOutput: { content: `From: ${from}`, source: "email" },
      trustContext: INTERNAL_GUARDIAN_TRUST_CONTEXT,
      clientless: true,
    });
    if (result.invoked) {
      markProcessed(eventId);
      return;
    }
    if (result.reason === "timeout") {
      deferRetryUntilIdle(eventId);
      return;
    }
    throw new Error(`Email wake did not run: ${result.reason}`);
  } catch (err) {
    log.error({ err, eventId, conversationId }, "Could not wake for an email");
    markRetryableFailure(
      eventId,
      err instanceof Error ? err.message : String(err),
    );
  }
}

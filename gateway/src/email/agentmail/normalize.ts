/** An AgentMail message in the shape the shared email pipeline takes. */

import {
  isSenderAuthentic,
  parseEmailAddress,
  type VellumEmailPayload,
} from "../normalize.js";
import type { AgentMailMessage } from "./schemas.js";

/** Labels AgentMail puts on mail that must never start a turn. */
const REFUSED_LABELS = ["spam", "blocked", "unauthenticated", "trash"];

/** Received mail AgentMail itself did not object to. */
export function isDeliverable(message: AgentMailMessage): boolean {
  return (
    message.labels.includes("received") &&
    !REFUSED_LABELS.some((label) => message.labels.includes(label))
  );
}

export function toEmailPayload(
  message: AgentMailMessage,
  inboxAddress: string,
): VellumEmailPayload {
  const { address, displayName } = parseEmailAddress(message.from);
  const auth = message.authentication_results;
  const references = message.references?.join(" ");
  return {
    from: address,
    ...(displayName ? { fromName: displayName } : {}),
    to: inboxAddress,
    ...(message.subject ? { subject: message.subject } : {}),
    strippedText: contentOf(message),
    messageId: message.message_id,
    ...(message.in_reply_to ? { inReplyTo: message.in_reply_to } : {}),
    ...(references ? { references } : {}),
    conversationId: message.thread_id,
    timestamp: message.created_at,
    // No result counts as a failed check. Every received message carries one,
    // so a missing result is never evidence the sender is who they claim.
    senderAuthenticated:
      auth !== undefined &&
      isSenderAuthentic({
        dmarc: auth.dmarc,
        dkimPassDomains:
          auth.dkim === "pass" && auth.dkim_domain ? [auth.dkim_domain] : [],
        fromEmail: address,
      }),
  };
}

/**
 * The body, then what is attached. Files stay in the mailbox, where the
 * assistant can fetch the ones it needs.
 */
function contentOf(message: AgentMailMessage): string {
  const body =
    [message.extracted_text, message.text, message.preview].find((text) =>
      text?.trim(),
    ) ?? "(no text)";
  if (message.attachments.length === 0) {
    return body;
  }
  const files = message.attachments.map((file) => {
    const size = file.size === undefined ? "" : `, ${file.size} bytes`;
    return `- ${file.filename ?? "unnamed file"} (id ${file.attachment_id}${size})`;
  });
  return `${body}\n\n[Attached files, still in the inbox:\n${files.join("\n")}]`;
}

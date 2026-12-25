import type { Conversation } from "../../daemon/conversation.js";
import { resolveTurnClientOs } from "../../daemon/conversation-client-surface.js";
import { findConversation } from "../../daemon/conversation-registry.js";
import { browserCliConversationKey } from "../../tools/browser/session-key.js";
import type { ToolContext } from "../../tools/types.js";

const DEFAULT_SESSION = "default";

/**
 * The key a call's page is stored under. A conversation has one page of its
 * own. A named session is shared by all of the guardian's conversations and
 * commands, and kept inside the conversation for anyone else.
 */
function resolveSessionKey(
  conversationId: string | undefined,
  conversation: Conversation | undefined,
  sessionId: string,
): string {
  if (!conversationId || !conversation) {
    return browserCliConversationKey(sessionId);
  }
  if (sessionId === DEFAULT_SESSION) {
    return conversationId;
  }
  return conversation.getTurnOrRestingTrust()?.trustClass === "guardian"
    ? browserCliConversationKey(sessionId)
    : `${conversationId}:${sessionId}`;
}

export async function resolveBrowserExecutionContext(
  conversationId: string | undefined,
  sessionId: string,
  headers: Record<string, string>,
  abortSignal?: AbortSignal,
): Promise<{
  context: ToolContext;
  /** For the streamed desktop, which conversations take turns using. */
  desktopContext: ToolContext;
  conversation?: Conversation;
}> {
  const conversation = conversationId
    ? findConversation(conversationId)
    : undefined;
  const actor =
    conversation?.getTurnActorPrincipalId() ??
    headers["x-vellum-actor-principal-id"]?.trim();
  const signals = [abortSignal, conversation?.abortController?.signal].filter(
    (signal): signal is AbortSignal => signal !== undefined,
  );
  const context: ToolContext = {
    workingDir: process.cwd(),
    conversationId: resolveSessionKey(conversationId, conversation, sessionId),
    trustClass: conversation?.trustContext?.trustClass ?? "unknown",
    transportInterface: conversation?.transportInterface,
    clientOs: conversation
      ? resolveTurnClientOs(conversation).clientOs
      : undefined,
    sourceActorPrincipalId: actor,
    signal: signals.length ? AbortSignal.any(signals) : undefined,
  };
  return {
    context,
    desktopContext:
      conversation && conversationId ? { ...context, conversationId } : context,
    ...(conversation ? { conversation } : {}),
  };
}

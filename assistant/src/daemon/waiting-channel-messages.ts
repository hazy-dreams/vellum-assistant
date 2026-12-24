/**
 * Channel messages waiting for a conversation's running turn, so that turn can
 * hand over to one at its next checkpoint.
 *
 * They wait outside the conversation's own queue (see
 * `runtime/routes/inbound-stages/channel-turn-admission.ts`), which is why
 * `Conversation.canHandoffAtCheckpoint` has to look here too.
 */
import { sameTrustIdentity, type TrustContext } from "./trust-context-types.js";

const waitingSenders = new Map<string, Set<{ trust: TrustContext }>>();

/** Record a waiting message. Call the returned function once it stops waiting. */
export function trackWaitingChannelMessage(
  conversationId: string,
  trust: TrustContext,
): () => void {
  const senders = waitingSenders.get(conversationId) ?? new Set();
  waitingSenders.set(conversationId, senders);
  const sender = { trust };
  senders.add(sender);
  return () => {
    senders.delete(sender);
    if (senders.size === 0 && waitingSenders.get(conversationId) === senders) {
      waitingSenders.delete(conversationId);
    }
  };
}

/**
 * Whether a waiting message may cut the running turn short. The guardian's and
 * the turn's own requester's may. Anyone else's waits for the turn to finish,
 * because the turn that follows runs as them and could not resume the work.
 */
export function waitingChannelMessageMayTakeOver(
  conversationId: string,
  runningTurnTrust: TrustContext | undefined,
): boolean {
  for (const { trust } of waitingSenders.get(conversationId) ?? []) {
    if (
      trust.trustClass === "guardian" ||
      sameTrustIdentity(trust, runningTurnTrust)
    ) {
      return true;
    }
  }
  return false;
}

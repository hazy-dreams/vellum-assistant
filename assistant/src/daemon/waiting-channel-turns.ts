/**
 * Channel turns waiting for a conversation's running turn, so that turn can
 * hand over at its next checkpoint when a person's message is waiting.
 *
 * They wait outside the conversation's own queue (see
 * `runtime/routes/inbound-stages/channel-turn-admission.ts`), which is why
 * `Conversation.canHandoffAtCheckpoint` has to look here too.
 */
import { sameTrustIdentity, type TrustContext } from "./trust-context-types.js";

interface WaitingChannelTurn {
  trust: TrustContext;
  /** A message the sender wrote, not one such as a reaction. */
  isSenderMessage: boolean;
}

/** Per conversation, in the order the turns will run. */
const waitingTurns = new Map<string, Set<WaitingChannelTurn>>();

/** Record a waiting turn. Call the returned function once it stops waiting. */
export function trackWaitingChannelTurn(
  conversationId: string,
  waiting: WaitingChannelTurn,
): () => void {
  const turns = waitingTurns.get(conversationId) ?? new Set();
  waitingTurns.set(conversationId, turns);
  const turn = { ...waiting };
  turns.add(turn);
  return () => {
    turns.delete(turn);
    if (turns.size === 0 && waitingTurns.get(conversationId) === turns) {
      waitingTurns.delete(conversationId);
    }
  };
}

/**
 * Whether a waiting message may cut the running turn short. The guardian's and
 * the turn's own requester's may. Anyone else's waits for the turn to finish,
 * because the turn that follows runs as them and could not resume the work.
 * Turns run in arrival order, so a message behind someone else's waits too.
 */
export function waitingChannelTurnMayTakeOver(
  conversationId: string,
  runningTurnTrust: TrustContext | undefined,
): boolean {
  for (const turn of waitingTurns.get(conversationId) ?? []) {
    if (
      turn.trust.trustClass !== "guardian" &&
      !sameTrustIdentity(turn.trust, runningTurnTrust)
    ) {
      return false;
    }
    if (turn.isSenderMessage) {
      return true;
    }
  }
  return false;
}

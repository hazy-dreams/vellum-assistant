/**
 * Approvals and questions as iMessage polls.
 *
 * iMessage has no buttons, so each action becomes a poll option. A vote names
 * only the poll and the option, so what each option stands for is kept here
 * until the vote arrives, and then reads as the button press it replaces.
 */

import type { ApprovalUIMetadata } from "@vellumai/gateway-client";
import { z } from "zod";

import {
  getMemoryCheckpoint,
  setMemoryCheckpoint,
} from "../../../persistence/checkpoints.js";
import { getLogger } from "../../../util/logger.js";
import { sendLinqPoll, sendLinqText } from "./api.js";
import { splitIntoTexts } from "./paragraphs.js";

const log = getLogger("imessage-polls");

const POLLS_KEY = "imessage:polls";
/** Older polls were answered or expired long ago. */
const MAX_POLLS = 100;
/** What the gateway puts in front of a vote's poll and option ids. */
const VOTE_PREFIX = "poll:";

const pollsSchema = z.array(
  z.object({
    messageId: z.string(),
    /** Callback data by option id. */
    options: z.record(z.string(), z.string()),
  }),
);

function readPolls(): z.infer<typeof pollsSchema> {
  const stored = getMemoryCheckpoint(POLLS_KEY);
  return stored ? pollsSchema.parse(JSON.parse(stored)) : [];
}

/**
 * Text an approval or question with its options as a poll. Without a poll,
 * because there is nothing to choose between or it could not be sent, the
 * typed-reply instructions go out instead. Returns the last message's id.
 */
export async function sendApproval(
  chatId: string,
  text: string,
  approval: ApprovalUIMetadata,
  key: string,
  guardianHandle: string,
): Promise<string | undefined> {
  const { requestId, actions, plainTextFallback } = approval;
  const sendTexts = async (body: string, textKey: string) => {
    let last: string | undefined;
    for (const [index, part] of splitIntoTexts(body).entries()) {
      last = await sendLinqText(
        chatId,
        part,
        `${textKey}:${index}`,
        guardianHandle,
      );
    }
    return last;
  };

  const textId = await sendTexts(text, key);
  if (actions.length >= 2) {
    try {
      const { messageId, optionIds } = await sendLinqPoll(
        chatId,
        actions.map((action) => action.label),
        `${key}:poll`,
        guardianHandle,
      );
      const options = Object.fromEntries(
        optionIds.map((id, i) => [id, `apr:${requestId}:${actions[i]!.id}`]),
      );
      const others = readPolls().filter((p) => p.messageId !== messageId);
      setMemoryCheckpoint(
        POLLS_KEY,
        JSON.stringify([...others, { messageId, options }].slice(-MAX_POLLS)),
      );
      return messageId;
    } catch (err) {
      log.warn({ err, requestId }, "Poll not sent; asking for a typed reply");
    }
  }
  return text.includes(plainTextFallback)
    ? textId
    : await sendTexts(plainTextFallback, `${key}:typed`);
}

export function isPollVote(callbackData: string): boolean {
  return callbackData.startsWith(VOTE_PREFIX);
}

/**
 * The button press a vote stands for, or undefined for callback data that is
 * no vote or a vote in a poll not sent here.
 */
export function resolvePollVote(callbackData: string): string | undefined {
  if (!isPollVote(callbackData)) {
    return undefined;
  }
  const [messageId, optionId] = callbackData
    .slice(VOTE_PREFIX.length)
    .split(":");
  return messageId && optionId
    ? readPolls().find((p) => p.messageId === messageId)?.options[optionId]
    : undefined;
}

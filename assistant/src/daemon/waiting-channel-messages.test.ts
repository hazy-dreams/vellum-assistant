import { afterEach, describe, expect, test } from "bun:test";

import type { TrustContext } from "./trust-context-types.js";
import {
  trackWaitingChannelMessage,
  waitingChannelMessageMayTakeOver,
} from "./waiting-channel-messages.js";

const CONVERSATION = "conv-1";

const slackSender = (
  trustClass: TrustContext["trustClass"],
  requesterExternalUserId: string,
): TrustContext => ({
  sourceChannel: "slack",
  trustClass,
  requesterExternalUserId,
});
const guardian = slackSender("guardian", "U-guardian");
const alice = slackSender("trusted_contact", "U-alice");
const bob = slackSender("trusted_contact", "U-bob");

describe("waiting channel messages", () => {
  const cleanups: Array<() => void> = [];
  const wait = (trust: TrustContext, conversationId = CONVERSATION) => {
    const stop = trackWaitingChannelMessage(conversationId, trust);
    cleanups.push(stop);
    return stop;
  };

  afterEach(() => {
    for (const stop of cleanups.splice(0)) {
      stop();
    }
  });

  test.each([
    ["the guardian, over their own turn", guardian, guardian, true],
    ["the guardian, over someone else's turn", guardian, alice, true],
    ["the turn's own requester", alice, { ...alice }, true],
    ["someone else, over the guardian's turn", alice, guardian, false],
    ["someone else, over a contact's turn", alice, bob, false],
    ["a contact, over a turn nobody is named for", alice, undefined, false],
  ] as const)("%s", (_name, waiting, running, expected) => {
    wait(waiting);
    expect(waitingChannelMessageMayTakeOver(CONVERSATION, running)).toBe(
      expected,
    );
  });

  test("counts each waiting message until it stops waiting", () => {
    const stopFirst = wait(guardian);
    const stopSecond = wait(guardian);
    stopFirst();
    stopFirst();
    expect(waitingChannelMessageMayTakeOver(CONVERSATION, guardian)).toBe(true);
    stopSecond();
    expect(waitingChannelMessageMayTakeOver(CONVERSATION, guardian)).toBe(
      false,
    );
  });

  test("does not reach another conversation", () => {
    wait(guardian, "conv-2");
    expect(waitingChannelMessageMayTakeOver(CONVERSATION, guardian)).toBe(
      false,
    );
  });
});

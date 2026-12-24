import { afterEach, describe, expect, test } from "bun:test";

import type { TrustContext } from "./trust-context-types.js";
import {
  trackWaitingChannelTurn,
  waitingChannelTurnMayTakeOver,
} from "./waiting-channel-turns.js";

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

describe("waiting channel turns", () => {
  const cleanups: Array<() => void> = [];
  const wait = (
    trust: TrustContext,
    { conversationId = CONVERSATION, isSenderMessage = true } = {},
  ) => {
    const stop = trackWaitingChannelTurn(conversationId, {
      trust,
      isSenderMessage,
    });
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
    expect(waitingChannelTurnMayTakeOver(CONVERSATION, running)).toBe(expected);
  });

  test("counts each waiting message until it stops waiting", () => {
    const stopFirst = wait(guardian);
    const stopSecond = wait(guardian);
    stopFirst();
    stopFirst();
    expect(waitingChannelTurnMayTakeOver(CONVERSATION, guardian)).toBe(true);
    stopSecond();
    expect(waitingChannelTurnMayTakeOver(CONVERSATION, guardian)).toBe(false);
  });

  test("a message behind someone else's waits its turn", () => {
    const stopBob = wait(bob);
    wait(alice);
    expect(waitingChannelTurnMayTakeOver(CONVERSATION, alice)).toBe(false);
    stopBob();
    expect(waitingChannelTurnMayTakeOver(CONVERSATION, alice)).toBe(true);
  });

  test("a reaction takes nothing over, but doesn't hide a message behind it", () => {
    wait(guardian, { isSenderMessage: false });
    expect(waitingChannelTurnMayTakeOver(CONVERSATION, guardian)).toBe(false);
    wait(guardian);
    expect(waitingChannelTurnMayTakeOver(CONVERSATION, guardian)).toBe(true);
  });

  test("does not reach another conversation", () => {
    wait(guardian, { conversationId: "conv-2" });
    expect(waitingChannelTurnMayTakeOver(CONVERSATION, guardian)).toBe(false);
  });
});

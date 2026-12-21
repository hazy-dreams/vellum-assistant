import { beforeEach, describe, expect, mock, test } from "bun:test";

const receipts: Array<{ callbackUrl: string; chatId: string }> = [];
let markChannelReadImpl: () => Promise<{ ok: boolean }> = async () => ({
  ok: true,
});
mock.module("../../../messaging/providers/index.js", () => ({
  markChannelRead: async (callbackUrl: string, target: { chatId: string }) => {
    receipts.push({ callbackUrl, chatId: target.chatId });
    return markChannelReadImpl();
  },
}));

import {
  awaitTurnReadReceipt,
  sendReadReceipt,
  sendReadReceiptIfNoTurnWaiting,
} from "./read-receipt.js";

const address = { replyCallbackUrl: "https://example.test/cb", chatId: "chat" };

beforeEach(() => {
  receipts.length = 0;
  markChannelReadImpl = async () => ({ ok: true });
});

describe("read receipts", () => {
  test("sends one receipt for a turn that starts with nothing behind it", () => {
    awaitTurnReadReceipt("conv", address).start();
    expect(receipts).toEqual([
      { callbackUrl: address.replyCallbackUrl, chatId: "chat" },
    ]);
  });

  test("holds the receipt until the last waiting turn starts", () => {
    const first = awaitTurnReadReceipt("conv", address);
    const second = awaitTurnReadReceipt("conv", address);
    first.start();
    expect(receipts).toHaveLength(0);
    second.start();
    expect(receipts).toHaveLength(1);
  });

  test("a turn that never starts stops holding the receipt back", () => {
    const first = awaitTurnReadReceipt("conv", address);
    const second = awaitTurnReadReceipt("conv", address);
    second.abandon();
    first.start();
    expect(receipts).toHaveLength(1);
  });

  test("settling twice releases a turn once", () => {
    const first = awaitTurnReadReceipt("conv", address);
    const second = awaitTurnReadReceipt("conv", address);
    first.abandon();
    first.abandon();
    first.start();
    expect(receipts).toHaveLength(0);
    second.start();
    expect(receipts).toHaveLength(1);
  });

  test("a waiting turn in another conversation does not hold it back", () => {
    awaitTurnReadReceipt("other", address);
    awaitTurnReadReceipt("conv", address).start();
    expect(receipts).toHaveLength(1);
  });

  test("a replayed turn waits for a live turn, and sends when none waits", () => {
    const live = awaitTurnReadReceipt("conv", address);
    sendReadReceiptIfNoTurnWaiting("conv", address);
    expect(receipts).toHaveLength(0);
    live.abandon();
    sendReadReceiptIfNoTurnWaiting("conv", address);
    expect(receipts).toHaveLength(1);
  });

  test("a message with no callback sends nothing", () => {
    sendReadReceipt({ chatId: "chat" });
    expect(receipts).toHaveLength(0);
  });

  test("a failed receipt does not throw", async () => {
    markChannelReadImpl = async () => {
      throw new Error("receipts are off");
    };
    expect(() => sendReadReceipt(address)).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(receipts).toHaveLength(1);
  });
});

import { beforeEach, describe, expect, mock, test } from "bun:test";

const CHAT = "3f6c2a5e-1b8d-4c7e-9a2f-0d4b6e8c1a3f";
const HANDLE = "+15555550123";

const polls: string[][] = [];
const sends: Array<{ chatId: string; text: string; key: string }> = [];
let failAt: number | undefined;
let imessageConfig: unknown;

const actualLoader = await import("../config/loader.js");
mock.module("../config/loader.js", () => ({
  ...actualLoader,
  loadRawConfig: () => ({ imessage: imessageConfig }),
}));

const actualApi = await import("../messaging/providers/imessage/api.js");
mock.module("../messaging/providers/imessage/api.js", () => ({
  ...actualApi,
  sendLinqText: async (
    chatId: string,
    text: string,
    key: string,
    handle: string,
  ) => {
    if (handle !== HANDLE) {
      throw new Error("wrong handle");
    }
    if (failAt === sends.length) {
      throw new Error("Linq refused the iMessage send");
    }
    sends.push({ chatId, text, key });
    return `msg-${sends.length}`;
  },
  sendLinqPoll: async (_chatId: string, labels: string[]) => {
    polls.push(labels);
    return { messageId: "poll-1", optionIds: labels.map((_, i) => `opt-${i}`) };
  },
}));

const { initializeDb } = await import("../persistence/db-init.js");
await initializeDb();
const { resolvePollVote } =
  await import("../messaging/providers/imessage/polls.js");
const { IMessageAdapter } =
  await import("../notifications/adapters/imessage.js");
import type {
  ChannelDeliveryPayload,
  ChannelDestination,
} from "../notifications/types.js";

const destination: ChannelDestination = { channel: "imessage", endpoint: CHAT };

function payload(
  overrides?: Partial<ChannelDeliveryPayload>,
): ChannelDeliveryPayload {
  return {
    deliveryId: "delivery-1",
    sourceEventName: "schedule.notify",
    copy: { title: "Reminder", body: "Water the plants." },
    urgency: "medium",
    ...overrides,
  } as ChannelDeliveryPayload;
}

beforeEach(() => {
  sends.length = 0;
  failAt = undefined;
  imessageConfig = { enabled: true, chatId: CHAT, guardianHandle: HANDLE };
});

describe("IMessageAdapter", () => {
  test("texts the notification to the pinned chat", async () => {
    const result = await new IMessageAdapter().send(payload(), destination);
    expect(result).toEqual({ success: true, messageId: "msg-1" });
    expect(sends).toEqual([
      { chatId: CHAT, text: "Water the plants.", key: "delivery-1:0" },
    ]);
  });

  test("sends each paragraph as its own text with a stable key", async () => {
    const result = await new IMessageAdapter().send(
      payload({ copy: { title: "t", body: "First thought.\n\nSecond one." } }),
      destination,
    );
    expect(result.messageId).toBe("msg-2");
    expect(sends.map((s) => [s.text, s.key])).toEqual([
      ["First thought.", "delivery-1:0"],
      ["Second one.", "delivery-1:1"],
    ]);
  });

  test("an approval with options arrives as text and a poll", async () => {
    const result = await new IMessageAdapter().send(
      payload({
        copy: { title: "q", body: "Which city?" },
        approvalContext: {
          requestId: "req-1",
          actions: [
            { id: "answer_0", label: "Rome" },
            { id: "answer_1", label: "Oslo" },
          ],
          plainTextFallback: 'Reply "K7Q2XM 1" for Rome.',
        },
      }),
      destination,
    );
    expect(result).toEqual({ success: true, messageId: "poll-1" });
    expect(sends.map((s) => s.text)).toEqual(["Which city?"]);
    expect(polls).toEqual([["Rome", "Oslo"]]);
    expect(resolvePollVote("poll:poll-1:opt-1")).toBe("apr:req-1:answer_1");
  });

  test("an approval arrives as text with its typed-reply instructions", async () => {
    await new IMessageAdapter().send(
      payload({
        copy: { title: "q", body: "Allow sending this email?" },
        approvalContext: {
          requestId: "req-1",
          actions: [{ id: "answer_0", label: "Allow once" }],
          plainTextFallback: 'Reply "K7Q2XM 1" to allow once.',
        },
      }),
      destination,
    );
    expect(sends.map((s) => s.text)).toEqual([
      "Allow sending this email?",
      'Reply "K7Q2XM 1" to allow once.',
    ]);
  });

  test("refuses a chat that is not the enabled pinned chat", async () => {
    const other = await new IMessageAdapter().send(payload(), {
      channel: "imessage",
      endpoint: "another-chat",
    });
    expect(other.success).toBe(false);

    imessageConfig = { enabled: false, chatId: CHAT, guardianHandle: HANDLE };
    const disabled = await new IMessageAdapter().send(payload(), destination);
    expect(disabled.success).toBe(false);
    expect(sends).toHaveLength(0);
  });

  test("reports a failed send instead of throwing", async () => {
    failAt = 0;
    const result = await new IMessageAdapter().send(payload(), destination);
    expect(result).toEqual({
      success: false,
      error: "Linq refused the iMessage send",
    });
  });
});

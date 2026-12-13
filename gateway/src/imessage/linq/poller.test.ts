import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";

import type { LinqClient, LinqPage } from "./client.js";
import type { LinqInbound } from "./normalize.js";
import {
  LinqPoller,
  type InboundOutcome,
  type PollWatermarkStore,
} from "./poller.js";

import { LinqStateFile } from "./state.js";

const LINE = "+12025551234";
const GUARDIAN = "+15555550123";
const NOW = Date.parse("2026-11-12T06:00:00.000Z");
const log = pino({ level: "silent" });

const at = (minutesAgo: number) =>
  new Date(NOW - minutesAgo * 60_000).toISOString();

function message(id: string, minutesAgo: number, fromMe = false) {
  return {
    id,
    chat_id: "chat-1",
    is_from_me: fromMe,
    service: "iMessage",
    from: fromMe ? LINE : GUARDIAN,
    parts: [{ type: "text", value: id }],
    created_at: at(minutesAgo),
    sent_at: at(minutesAgo),
  };
}

function fakeClient(messages: unknown[] = []) {
  return {
    listMessages: async (chatId: string): Promise<LinqPage<unknown>> => {
      expect(chatId).toBe("chat-1");
      return { items: messages, nextCursor: undefined };
    },
  } as unknown as LinqClient;
}

function memoryStore(
  watermark?: string,
): PollWatermarkStore & { value?: string } {
  const store = {
    value: watermark,
    loadWatermark: () => store.value,
    saveWatermark: (iso: string) => {
      store.value = iso;
    },
  };
  return store;
}

function poller(
  client: LinqClient,
  store: PollWatermarkStore,
  decide: (inbound: LinqInbound) => InboundOutcome = () => "handled",
) {
  const seen: string[] = [];
  const instance = new LinqPoller({
    client,
    chatId: "chat-1",
    verifyChat: async () => true,
    store,
    log,
    now: () => NOW,
    onInbound: async (inbound) => {
      seen.push(inbound.messageId);
      return decide(inbound);
    },
  });
  return { instance, seen };
}

describe("LinqPoller", () => {
  it("remembers when either side last wrote, even before the watermark", async () => {
    const store = memoryStore(at(1));
    const { instance } = poller(
      fakeClient([message("ours", 30, true), message("theirs", 45)]),
      store,
    );
    expect(instance.newestMessageMs).toBe(0);
    await instance.poll();
    expect(instance.newestMessageMs).toBe(Date.parse(at(30)));
  });

  it("starts from now on a fresh line instead of replaying history", async () => {
    const store = memoryStore();
    const client = fakeClient([message("old", 1)]);
    client.listMessages = async () => {
      throw new Error("Fresh poller must not read history");
    };
    const { instance, seen } = poller(client, store);
    await instance.poll();

    expect(seen).toEqual([]);
    expect(store.value).toBe(new Date(NOW).toISOString());
  });

  it("bounds overlap on disk across restarts and only reads a verified pinned chat", async () => {
    const dir = mkdtempSync(join(tmpdir(), "linq-state-test-"));
    try {
      const guardian = "+12025550142";
      const initial = LinqStateFile.at(dir, LINE, "chat-1", guardian, NOW);
      const state = LinqStateFile.at(
        dir,
        LINE,
        "chat-1",
        guardian,
        NOW + 60_000,
      );
      expect(state.admissionFloorMs).toBe(initial.admissionFloorMs);
      let verified = false;
      const seen: string[] = [];
      const reads: string[] = [];
      const client = fakeClient();
      client.listMessages = async (id) => {
        reads.push(id);
        return {
          items: [
            message("new", -0.5),
            { ...message("wrong-chat", -0.25), chat_id: "chat-2" },
            message("before-enable", 0.5),
          ],
          nextCursor: undefined,
        };
      };
      const poll = new LinqPoller({
        client,
        chatId: "chat-1",
        store: state,
        log,
        admissionFloorMs: state.admissionFloorMs,
        verifyChat: async () => verified,
        now: () => NOW + 60_000,
        onInbound: async (msg) => {
          seen.push(msg.messageId);
          return "handled";
        },
      });
      await poll.poll();
      expect(reads).toEqual([]);
      verified = true;
      await poll.poll();
      expect(reads).toEqual(["chat-1"]);
      expect(seen).toEqual(["new"]);
      expect(
        LinqStateFile.at(dir, LINE, "chat-2", guardian, NOW + 60_000)
          .admissionFloorMs,
      ).toBe(NOW + 60_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("hands over inbound messages since the watermark, oldest first", async () => {
    const store = memoryStore(at(30));
    const client = fakeClient([
      // Newest first, the way Linq pages them.
      message("third", 1),
      message("mine", 2, true),
      message("second", 5),
      message("first", 20),
      message("before", 60),
    ]);
    const { instance, seen } = poller(client, store);
    await instance.poll();

    expect(seen).toEqual(["first", "second", "third"]);
    expect(store.value).toBe(at(1));
  });

  it("holds the watermark at a message that could not be handed over", async () => {
    const store = memoryStore(at(30));
    const client = fakeClient([
      message("c", 1),
      message("b", 5),
      message("a", 20),
    ]);
    const { instance, seen } = poller(client, store, (inbound) =>
      inbound.messageId === "b" ? "retry" : "handled",
    );
    await instance.poll();

    // Stops at the failure so order is kept, and does not move past it.
    expect(seen).toEqual(["a", "b"]);
    expect(store.value).toBe(at(20));
  });

  it("folds overlapping calls into one follow-up pass", async () => {
    const store = memoryStore(at(30));
    let listings = 0;
    const client = {
      listMessages: async () => {
        listings++;
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { items: [], nextCursor: undefined };
      },
    } as unknown as LinqClient;
    const { instance } = poller(client, store);

    await Promise.all([instance.poll(), instance.poll(), instance.poll()]);
    expect(listings).toBe(2);
  });
});

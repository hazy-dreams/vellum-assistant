import { describe, expect, test } from "bun:test";
import pino from "pino";

import {
  DEFAULT_PONG_DEADLINE_MS,
  DEFAULT_PROBE_INTERVAL_MS,
} from "../../channels/socket-liveness.js";
import type { ScheduleFn } from "../../util/schedule.js";
import {
  AgentMailListener,
  SUBSCRIBE_DEADLINE_MS,
  type AgentMailSocketLike,
} from "./listener.js";

/** A socket that never reports its own death, like a half-open one. */
class SilentSocket implements AgentMailSocketLike {
  readonly listeners = new Map<string, ((e: { data?: unknown }) => void)[]>();
  closed = false;
  pings = 0;
  send(): void {}
  ping(): void {
    this.pings++;
  }
  close(): void {
    this.closed = true;
  }
  addEventListener(
    type: string,
    listener: (event: { data?: unknown }) => void,
  ): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string, data?: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data: data === undefined ? undefined : JSON.stringify(data) });
    }
  }
}

function harness() {
  let now = 0;
  let timers: { at: number; fn: () => void }[] = [];
  const schedule: ScheduleFn = (fn, delayMs) => {
    const timer = { at: now + delayMs, fn };
    timers.push(timer);
    return () => {
      timers = timers.filter((t) => t !== timer);
    };
  };
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const next = timers
        .filter((t) => t.at <= end)
        .sort((a, b) => a.at - b.at)[0];
      if (!next) {
        break;
      }
      timers = timers.filter((t) => t !== next);
      now = next.at;
      next.fn();
    }
    now = end;
  };
  const sockets: SilentSocket[] = [];
  const messages: string[] = [];
  let connects = 0;
  const listener = new AgentMailListener({
    apiKey: "test-key",
    inboxId: "inbox-1",
    log: pino({ level: "silent" }),
    onMessage: (id) => messages.push(id),
    onConnected: () => connects++,
    createSocket: () => {
      const socket = new SilentSocket();
      sockets.push(socket);
      return socket;
    },
    schedule,
    random: () => 0,
  });
  listener.start();
  return { listener, sockets, messages, advance, connects: () => connects };
}

describe("AgentMailListener", () => {
  test("replaces a connection that stops answering pings", () => {
    const h = harness();
    h.sockets[0]!.emit("message", { type: "subscribed" });
    expect(h.listener.connected).toBe(true);

    h.advance(DEFAULT_PROBE_INTERVAL_MS);
    expect(h.sockets[0]!.pings).toBe(1);
    h.sockets[0]!.emit("pong");
    h.advance(DEFAULT_PROBE_INTERVAL_MS);
    expect(h.sockets).toHaveLength(1);

    h.advance(DEFAULT_PONG_DEADLINE_MS);
    expect(h.sockets[0]!.closed).toBe(true);
    expect(h.sockets).toHaveLength(2);
    expect(h.listener.connected).toBe(false);
  });

  test("replaces a connection that is never confirmed", () => {
    const h = harness();
    h.sockets[0]!.emit("open");
    h.advance(SUBSCRIBE_DEADLINE_MS);
    expect(h.sockets).toHaveLength(2);
    expect(h.connects()).toBe(0);
  });

  test("a replaced connection can no longer deliver or reconnect", () => {
    const h = harness();
    h.advance(SUBSCRIBE_DEADLINE_MS);
    h.sockets[0]!.emit("message", {
      type: "event",
      event_type: "message.received",
      message: { message_id: "late" },
    });
    h.sockets[0]!.emit("close");
    h.advance(1);
    expect(h.messages).toEqual([]);
    expect(h.sockets).toHaveLength(2);
  });

  test("ignores frames it does not know and stays connected", () => {
    const h = harness();
    h.sockets[0]!.emit("message", { type: "subscribed" });
    h.sockets[0]!.emit("message", {
      type: "event",
      event_type: "message.sent",
      message: { message_id: "ours" },
    });
    h.sockets[0]!.emit("message", { type: "something.new" });
    expect(h.messages).toEqual([]);
    expect(h.listener.connected).toBe(true);
  });

  test("stopping leaves nothing to reconnect", () => {
    const h = harness();
    h.listener.stop();
    h.advance(10 * 60_000);
    expect(h.sockets).toHaveLength(1);
  });
});

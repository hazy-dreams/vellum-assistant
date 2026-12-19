/**
 * New-mail events over AgentMail's WebSocket, so an install with no public URL
 * hears about mail as it arrives.
 *
 * The socket is a doorbell, not a source of truth: it yields message ids and
 * the message itself is always read from the API. Events sent while it is down
 * are lost, so every (re)connect fires `onConnected` for a catch-up read.
 *
 * AgentMail refuses a bad key by failing the handshake, which looks the same
 * as an outage from here. So this only ever retries, and the API read that
 * runs beside it is what recognizes a refused key.
 */

import type { Logger } from "pino";

import {
  SocketLiveness,
  type LivenessSocket,
} from "../../channels/socket-liveness.js";
import { ExponentialBackoff } from "../../util/exponential-backoff.js";
import {
  defaultSchedule,
  type CancelTimer,
  type ScheduleFn,
} from "../../util/schedule.js";
import { AgentMailFrameSchema } from "./schemas.js";

const AGENTMAIL_WS_URL = "wss://ws.agentmail.to/v0";

/**
 * How long a connection may take to be confirmed with `subscribed`. Covers the
 * handshake too, which can stall without firing any event. A refused handshake
 * answers in under 200ms, so this is far beyond a healthy round trip while
 * still short next to the five-minute read that backs the socket up.
 */
export const SUBSCRIBE_DEADLINE_MS = 30_000;

/** A connection that held this long counts as recovered for backoff. */
const STABLE_AFTER_MS = 60_000;

/**
 * The surface of a WebSocket this listener uses. `ping()` and `"pong"` are
 * real on Bun's client WebSocket but absent from its types.
 */
export interface AgentMailSocketLike extends LivenessSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: "open" | "message" | "close" | "error" | "pong",
    listener: (event: { data?: unknown; code?: number }) => void,
  ): void;
}

export interface AgentMailListenerOptions {
  readonly apiKey: string;
  readonly inboxId: string;
  readonly log: Logger;
  readonly onMessage: (messageId: string) => void;
  /** Live again; anything missed while it was not should be read. */
  readonly onConnected: () => void;
  readonly createSocket?: (url: string) => AgentMailSocketLike;
  readonly schedule?: ScheduleFn;
  readonly random?: () => number;
}

export class AgentMailListener {
  private readonly schedule: ScheduleFn;
  private readonly backoff: ExponentialBackoff;
  private readonly liveness: SocketLiveness;
  private socket: AgentMailSocketLike | null = null;
  private subscribed = false;
  private stopped = false;
  /** The subscribe deadline, then the stability timer, of this connection. */
  private cancelConnectionTimer: CancelTimer | null = null;
  private cancelReconnect: CancelTimer | null = null;

  constructor(private readonly options: AgentMailListenerOptions) {
    this.schedule = options.schedule ?? defaultSchedule;
    this.backoff = new ExponentialBackoff({
      baseDelayMs: 1_000,
      maxDelayMs: 60_000,
      jitter: { mode: "full" },
      ...(options.random ? { random: options.random } : {}),
    });
    this.liveness = new SocketLiveness({
      schedule: this.schedule,
      onDead: (reason) => this.recover(this.socket, reason),
    });
  }

  get connected(): boolean {
    return this.subscribed;
  }

  start(): void {
    if (this.stopped || this.socket) {
      return;
    }
    // The key travels in the query because AgentMail accepts nothing else.
    // The URL is built here and never logged.
    const url = `${AGENTMAIL_WS_URL}?api_key=${encodeURIComponent(this.options.apiKey)}`;
    const socket =
      this.options.createSocket?.(url) ??
      (new WebSocket(url) as unknown as AgentMailSocketLike);
    this.socket = socket;
    this.cancelConnectionTimer = this.schedule(
      () => this.recover(socket, "no subscription confirmation"),
      SUBSCRIBE_DEADLINE_MS,
    );
    socket.addEventListener("open", () => {
      if (this.socket === socket) {
        socket.send(
          JSON.stringify({
            type: "subscribe",
            inbox_ids: [this.options.inboxId],
            event_types: ["message.received"],
          }),
        );
      }
    });
    socket.addEventListener("message", (event) =>
      this.onFrame(socket, event.data),
    );
    socket.addEventListener("pong", () => {
      if (this.socket === socket) {
        this.liveness.notePong();
      }
    });
    socket.addEventListener("error", () =>
      this.recover(socket, "socket error"),
    );
    socket.addEventListener("close", (event) =>
      this.recover(socket, `closed with ${event.code ?? "no code"}`),
    );
  }

  stop(): void {
    this.stopped = true;
    this.cancelReconnect?.();
    this.cancelReconnect = null;
    this.dropSocket();
  }

  private onFrame(socket: AgentMailSocketLike, data: unknown): void {
    if (this.socket !== socket) {
      return;
    }
    const frame = AgentMailFrameSchema.safeParse(parseJson(data)).data;
    if (!frame) {
      this.options.log.debug("Ignored an AgentMail frame we do not act on");
      return;
    }
    if (frame.type === "error") {
      this.recover(socket, `AgentMail error ${frame.name ?? "unnamed"}`);
      return;
    }
    if (frame.type === "event") {
      this.options.onMessage(frame.message.message_id);
      return;
    }
    if (this.subscribed) {
      return;
    }
    this.subscribed = true;
    this.cancelConnectionTimer?.();
    this.cancelConnectionTimer = this.schedule(
      () => this.backoff.reset(),
      STABLE_AFTER_MS,
    );
    this.liveness.start(socket);
    this.options.log.info("AgentMail connection is live");
    this.options.onConnected();
  }

  /**
   * Give up on `socket` and reconnect on a timer, whether or not it ever
   * reports itself closed. A socket already given up on is ignored.
   */
  private recover(socket: AgentMailSocketLike | null, reason: string): void {
    if (!socket || this.socket !== socket) {
      return;
    }
    this.dropSocket();
    if (this.stopped) {
      return;
    }
    const delayMs = this.backoff.nextDelayMs();
    this.options.log.info(
      { reason, delayMs },
      "AgentMail connection lost; reconnecting",
    );
    this.cancelReconnect = this.schedule(() => {
      this.cancelReconnect = null;
      this.start();
    }, delayMs);
  }

  private dropSocket(): void {
    const socket = this.socket;
    this.socket = null;
    this.subscribed = false;
    this.liveness.stop();
    this.cancelConnectionTimer?.();
    this.cancelConnectionTimer = null;
    try {
      socket?.close(1000, "stopping");
    } catch {
      // Already unusable, which is why it is being dropped.
    }
  }
}

function parseJson(data: unknown): unknown {
  if (typeof data !== "string") {
    return undefined;
  }
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

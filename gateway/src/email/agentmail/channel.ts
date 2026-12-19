/**
 * The AgentMail inbox's inbound half, as one lifecycle.
 *
 *   live connection ──┐
 *                     ├─► ingress: claim, fetch, check, gate, assistant
 *   inbox read ───────┘
 *
 * The connection announces mail as it arrives. The read covers what it missed:
 * on every connect, and on a timer that quickens while the connection is down.
 * Nothing here sends mail.
 */

import type { Logger } from "pino";

import { createConversationTaskQueue } from "../../channels/conversation-queue.js";
import type { ChannelConnectionHealth } from "../../channels/types.js";
import type { GatewayConfig } from "../../config.js";
import { computeRetryDelayMs } from "../../util/retryable-fetch.js";
import { defaultSchedule, type CancelTimer } from "../../util/schedule.js";
import { AgentMailApiError, AgentMailClient } from "./client.js";
import { createAgentMailIngress, type InboundOutcome } from "./ingress.js";
import { AgentMailListener, type AgentMailSocketLike } from "./listener.js";
import { AgentMailPoller } from "./poller.js";
import { AgentMailStateFile } from "./state.js";

/** How often the inbox is read while the connection is doing the announcing. */
const READ_LIVE_MS = 5 * 60_000;
/** How often it is read while the connection is down or mail is undelivered. */
const READ_CATCHING_UP_MS = 30_000;
/** A message the connection could not hand over gets a quick second chance. */
const READ_AFTER_RETRY_MS = 5_000;

export interface AgentMailChannelOptions {
  readonly config: GatewayConfig;
  readonly log: Logger;
  readonly apiKey: string;
  readonly inboxId: string;
  readonly address: string;
  /** Directory for the non-secret state file. */
  readonly stateDir: string;
  readonly notifyRecordActivity: () => void;
  readonly client?: AgentMailClient;
  readonly createSocket?: (url: string) => AgentMailSocketLike;
  readonly deliver?: Parameters<typeof createAgentMailIngress>[0]["deliver"];
}

export class AgentMailChannel {
  private readonly log: Logger;
  private readonly poller: AgentMailPoller;
  private readonly listener: AgentMailListener;
  private cancelRead: CancelTimer | null = null;
  private reading = false;
  private readAgain = false;
  private stopped = false;
  private lastReadAt: number | undefined;
  private lastReadFailed = false;

  constructor(options: AgentMailChannelOptions) {
    const { config, log, apiKey, inboxId, address } = options;
    this.log = log;
    const client = options.client ?? new AgentMailClient({ apiKey, inboxId });
    const state = new AgentMailStateFile(options.stateDir, inboxId, Date.now());
    const isStopped = () => this.stopped;
    const ingress = createAgentMailIngress({
      config,
      log,
      client,
      inboxId,
      address,
      connectedAtMs: state.connectedAtMs,
      queue: createConversationTaskQueue(),
      notifyRecordActivity: options.notifyRecordActivity,
      isStopped,
      ...(options.deliver ? { deliver: options.deliver } : {}),
    });
    this.poller = new AgentMailPoller({
      client,
      store: state,
      log,
      onMessage: ingress,
      isStopped,
    });
    this.listener = new AgentMailListener({
      apiKey,
      inboxId,
      log,
      onMessage: (messageId) => {
        ingress(messageId)
          .catch((err): InboundOutcome => {
            log.error({ err, messageId }, "AgentMail message failed");
            return "retry";
          })
          .then((outcome) => {
            if (outcome === "retry") {
              this.scheduleRead(READ_AFTER_RETRY_MS);
            }
          });
      },
      onConnected: () => this.scheduleRead(0),
      ...(options.createSocket ? { createSocket: options.createSocket } : {}),
    });
  }

  start(): void {
    this.log.info("AgentMail channel starting");
    this.scheduleRead(0);
    this.listener.start();
  }

  stop(): void {
    this.stopped = true;
    this.cancelRead?.();
    this.cancelRead = null;
    this.listener.stop();
  }

  /**
   * Whether mail is reaching this assistant. Either path counts, but the read
   * has to have worked: it is the one that notices a refused key.
   */
  getConnectionHealth(): ChannelConnectionHealth {
    return {
      connected:
        !this.stopped && this.lastReadAt !== undefined && !this.lastReadFailed,
      lastLivenessAt: this.lastReadAt,
    };
  }

  /** (Re)arm the read. One asked for mid-read runs when that read ends. */
  private scheduleRead(delayMs: number): void {
    if (this.stopped) {
      return;
    }
    if (this.reading) {
      this.readAgain = true;
      return;
    }
    this.cancelRead?.();
    this.cancelRead = defaultSchedule(() => {
      this.cancelRead = null;
      void this.read();
    }, delayMs);
  }

  private async read(): Promise<void> {
    this.reading = true;
    this.readAgain = false;
    let outcome: InboundOutcome = "retry";
    let retryAfterMs: number | undefined;
    try {
      outcome = await this.poller.poll();
      this.lastReadAt = Date.now();
      this.lastReadFailed = false;
    } catch (err) {
      this.lastReadFailed = true;
      if (err instanceof AgentMailApiError && err.isAuthFailure) {
        this.log.error(
          "AgentMail refused the API key; email is off until the key changes",
        );
        this.stop();
      } else {
        this.log.warn({ err }, "AgentMail inbox read failed");
      }
      if (err instanceof AgentMailApiError && err.status === 429) {
        retryAfterMs = computeRetryDelayMs(
          1,
          READ_CATCHING_UP_MS,
          err.retryAfter,
        );
      }
    } finally {
      this.reading = false;
    }
    const settled = outcome === "handled" && this.listener.connected;
    this.scheduleRead(
      retryAfterMs ??
        (this.readAgain
          ? READ_AFTER_RETRY_MS
          : settled
            ? READ_LIVE_MS
            : READ_CATCHING_UP_MS),
    );
  }
}

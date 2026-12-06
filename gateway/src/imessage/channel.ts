/**
 * The iMessage home channel's inbound half, as one lifecycle.
 *
 * Requires explicit configuration and a `linq:api_token` credential.
 * Nothing here sends; replies leave through
 * the assistant's iMessage transport via `/deliver/imessage`.
 *
 *   relay (real time) ──┐
 *                       ├─► ingress: normalize → dedup claim → gate → assistant
 *   poller (catch-up) ──┘
 *
 * The poller runs on every relay connect, every five minutes while the relay
 * is healthy, and every twenty seconds while it is not, so a dead relay
 * degrades the channel to slow rather than deaf.
 */

import type { Logger } from "pino";

import type { GatewayConfig } from "../config.js";
import { createConversationTaskQueue } from "../channels/conversation-queue.js";
import { LinqApiError, LinqClient } from "./linq/client.js";
import { createLinqIngress } from "./linq/ingress.js";
import { canonicalHandle, fromWebhookEnvelope } from "./linq/normalize.js";
import { LinqPoller } from "./linq/poller.js";
import { LinqRelayListener } from "./linq/relay.js";
import { LinqStateFile } from "./linq/state.js";
import { linkVerifiedOwnerChat } from "./owner-chat.js";

const POLL_WHILE_RELAY_HEALTHY_MS = 5 * 60_000;
const POLL_WHILE_RELAY_DOWN_MS = 20_000;
/** A message the relay could not hand over gets a quick second chance. */
const POLL_AFTER_RETRY_MS = 5_000;

export interface IMessageChannelOptions {
  readonly config: GatewayConfig;
  readonly log: Logger;
  readonly token: string;
  readonly chatId: string;
  readonly guardianHandle: string;
  /** Directory for the non-secret state file. */
  readonly stateDir: string;
  readonly notifyRecordActivity: () => void;
  /** Pin the line when an account has several. Defaults to the only one. */
  readonly line?: string;
  readonly client?: LinqClient;
  readonly isCurrent?: () => boolean;
}

export class IMessageChannel {
  private readonly options: IMessageChannelOptions;
  private readonly client: LinqClient;
  private relay: LinqRelayListener | null = null;
  private poller: LinqPoller | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private startupRetry: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  private isStopped(): boolean {
    return this.stopped || this.options.isCurrent?.() === false;
  }

  constructor(options: IMessageChannelOptions) {
    this.options = options;
    this.client = options.client ?? new LinqClient({ token: options.token });
  }

  async start(): Promise<void> {
    await this.startWhenVerified(Date.now());
  }

  private async startWhenVerified(startedAt: number): Promise<void> {
    const { log, chatId } = this.options;
    const guardianHandle = canonicalHandle(this.options.guardianHandle);
    if (!guardianHandle || this.isStopped()) return;

    let line: string | undefined;
    try {
      line = await this.resolveLine();
      if (!line || this.isStopped()) return;
      if (
        line === guardianHandle ||
        !(await this.verifyChat(line, guardianHandle))
      ) {
        if (!this.isStopped()) {
          log.warn(
            "iMessage pinned chat is not a verified one-to-one chat; staying off",
          );
        }
        return;
      }
    } catch (err) {
      if (this.isStopped()) return;
      if (
        err instanceof LinqApiError &&
        err.status !== 408 &&
        err.status !== 429 &&
        err.status < 500
      ) {
        log.warn(
          { err },
          "Linq refused iMessage startup verification; staying off",
        );
        return;
      }
      log.warn({ err }, "Linq startup verification unavailable; retrying");
      this.startupRetry = setTimeout(() => {
        this.startupRetry = null;
        void this.startWhenVerified(startedAt).catch((error) => {
          log.error({ err: error }, "Failed to start iMessage channel");
        });
      }, POLL_WHILE_RELAY_DOWN_MS);
      return;
    }
    if (this.isStopped()) return;
    if (!linkVerifiedOwnerChat(guardianHandle, chatId)) {
      log.warn(
        "iMessage chat has no matching verified owner binding; staying off",
      );
      return;
    }
    const verifiedLine = line;
    const state = LinqStateFile.at(
      this.options.stateDir,
      verifiedLine,
      chatId,
      guardianHandle,
      startedAt,
    );
    const ingress = createLinqIngress({
      config: this.options.config,
      log,
      chatId: this.options.chatId,
      guardianHandle: this.options.guardianHandle,
      queue: createConversationTaskQueue(),
      notifyRecordActivity: this.options.notifyRecordActivity,
      isStopped: () => this.isStopped(),
      admissionFloorMs: state.admissionFloorMs,
    });

    this.poller = new LinqPoller({
      client: this.client,
      store: state,
      log,
      chatId: this.options.chatId,
      admissionFloorMs: state.admissionFloorMs,
      verifyChat: () => this.verifyChat(verifiedLine, guardianHandle),
      isStopped: () => this.isStopped(),
      onInbound: (msg) =>
        this.isStopped() ? Promise.resolve("retry") : ingress(msg),
    });

    this.relay = new LinqRelayListener({
      client: this.client,
      token: this.options.token,
      line: verifiedLine,
      store: state,
      log,
      onEvent: (envelope) => {
        if (this.isStopped()) {
          return;
        }
        const inbound = fromWebhookEnvelope(envelope);
        if (inbound === "ignored") return;
        if (!inbound) {
          log.warn("Verified Linq event did not match the message schema");
          return;
        }
        void ingress(inbound).then((outcome) => {
          if (outcome === "retry") this.schedulePoll(POLL_AFTER_RETRY_MS);
        });
      },
      onConnected: () => this.schedulePoll(0),
      onDisconnected: () => this.schedulePoll(POLL_WHILE_RELAY_DOWN_MS),
      onAuthFailure: () => void this.stop(),
    });

    log.info(
      { line: maskLine(verifiedLine) },
      "iMessage channel starting on Linq",
    );
    this.schedulePoll(0);
    await this.relay.start();
    // The relay's onConnected polls; if it did not connect, start the loop.
    if (!this.pollTimer) this.schedulePoll(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.startupRetry) clearTimeout(this.startupRetry);
    this.startupRetry = null;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
    const relay = this.relay;
    this.relay = null;
    this.poller = null;
    await relay?.stop();
  }

  private async verifyChat(
    line: string,
    guardianHandle: string,
  ): Promise<boolean> {
    if (this.isStopped()) return false;
    const { chatId } = this.options;
    const chat = await this.client.getChat(chatId);
    return (
      !this.isStopped() &&
      chat.success &&
      chat.data.id === chatId &&
      !chat.data.is_group &&
      chat.data.handles.length === 2 &&
      [line, guardianHandle].every((handle) =>
        chat.data.handles.some(
          (entry) =>
            canonicalHandle(entry.handle) === handle &&
            entry.is_me === (handle === line) &&
            (entry.status == null || entry.status === "active"),
        ),
      )
    );
  }

  /** Our line: the pinned one, or the account's only one. */
  private async resolveLine(): Promise<string | undefined> {
    const { log } = this.options;
    const numbers = await this.client.listPhoneNumbers();
    const pinned = this.options.line;
    if (pinned) {
      if (numbers.some((n) => n.phone_number === pinned)) return pinned;
      log.error(
        { line: maskLine(pinned) },
        "Pinned iMessage line is not on this Linq account",
      );
      return undefined;
    }
    if (numbers.length === 1) return numbers[0]!.phone_number;
    log.error(
      { lines: numbers.length },
      "Linq account has no single line; set imessage.line to choose one",
    );
    return undefined;
  }

  /** (Re)arm the poll timer to fire in `delayMs`, then keep the cadence. */
  private schedulePoll(delayMs: number): void {
    if (this.isStopped()) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      void this.runPoll();
    }, delayMs);
  }

  private async runPoll(): Promise<void> {
    const poller = this.poller;
    if (!poller || this.isStopped()) return;
    try {
      await poller.poll();
    } catch (err) {
      if (err instanceof LinqApiError && err.isAuthFailure) {
        this.options.log.error(
          "Linq refused the API token; stopping iMessage channel",
        );
        await this.stop();
        return;
      }
      this.options.log.warn({ err }, "Linq catch-up poll failed");
    }
    if (!this.pollTimer) {
      this.schedulePoll(
        this.relay?.connected
          ? POLL_WHILE_RELAY_HEALTHY_MS
          : POLL_WHILE_RELAY_DOWN_MS,
      );
    }
  }
}

/** Last four digits only. The line is ours, but logs travel. */
function maskLine(line: string): string {
  return `…${line.slice(-4)}`;
}

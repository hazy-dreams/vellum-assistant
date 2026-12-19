/**
 * The part of AgentMail's API the gateway uses: reading what arrived, and
 * answering it with codes and invite results.
 *
 * Every call is one request with a bounded timeout and no retry. The callers
 * are loops with their own pacing, and a retry here would hide a failing
 * vendor from the code that decides how hard to lean on it.
 */

import { z } from "zod";

import { fetchImpl, type FetchInit } from "../../fetch.js";
import {
  AgentMailMessageIdSchema,
  AgentMailMessageSchema,
  type AgentMailMessage,
} from "./schemas.js";

const AGENTMAIL_API_BASE_URL = "https://api.agentmail.to/v0";
const REQUEST_TIMEOUT_MS = 15_000;

const MessagePageSchema = z.object({
  messages: z.array(z.unknown()),
  next_page_token: z.string().nullish(),
});

export type AgentMailFetch = (
  url: string,
  init?: FetchInit,
) => Promise<Response>;

/** A non-2xx answer, with the status kept so callers can tell auth from load. */
export class AgentMailApiError extends Error {
  constructor(
    readonly status: number,
    readonly operation: string,
    /** The `Retry-After` header of a rate-limited response. */
    readonly retryAfter: string | null = null,
  ) {
    super(`AgentMail ${operation} failed with ${status}`);
    this.name = "AgentMailApiError";
  }

  /** The key is wrong or revoked. Retrying cannot help; a human can. */
  get isAuthFailure(): boolean {
    return this.status === 401 || this.status === 403;
  }

  /** Every further request would be refused too until the limit lifts. */
  get isRateLimit(): boolean {
    return this.status === 429;
  }
}

export interface AgentMailClientOptions {
  readonly apiKey: string;
  readonly inboxId: string;
  readonly fetch?: AgentMailFetch;
}

export class AgentMailClient {
  private readonly apiKey: string;
  private readonly inboxPath: string;
  private readonly fetch: AgentMailFetch;

  constructor(options: AgentMailClientOptions) {
    this.apiKey = options.apiKey;
    this.inboxPath = `/inboxes/${encodeURIComponent(options.inboxId)}`;
    this.fetch = options.fetch ?? fetchImpl;
  }

  /**
   * One page of received message ids, newest first. AgentMail leaves out mail
   * it marked as spam, blocked or unauthenticated unless asked for it.
   */
  async listReceivedIds(options: {
    after: string;
    pageToken?: string;
  }): Promise<{ ids: string[]; nextPageToken: string | undefined }> {
    const query = new URLSearchParams({
      limit: "100",
      labels: "received",
      after: options.after,
    });
    if (options.pageToken) {
      query.set("page_token", options.pageToken);
    }
    const page = MessagePageSchema.parse(
      await this.get(`/messages?${query}`, "listMessages"),
    );
    return {
      ids: page.messages.flatMap((item) => {
        const parsed = AgentMailMessageIdSchema.safeParse(item);
        return parsed.success ? [parsed.data.message_id] : [];
      }),
      nextPageToken: page.next_page_token || undefined,
    };
  }

  /** The full message, or undefined when it is gone or unreadable. */
  async getMessage(messageId: string): Promise<AgentMailMessage | undefined> {
    let body: unknown;
    try {
      body = await this.get(
        `/messages/${encodeURIComponent(messageId)}`,
        "getMessage",
      );
    } catch (err) {
      if (err instanceof AgentMailApiError && err.status === 404) {
        return undefined;
      }
      throw err;
    }
    return AgentMailMessageSchema.safeParse(body).data;
  }

  /**
   * Answer in the message's thread. The recipient is always given: left to
   * itself AgentMail honors the message's Reply-To header, which its sender
   * controls.
   */
  async reply(
    messageId: string,
    email: { to: string; text: string },
  ): Promise<void> {
    await this.request(
      `/messages/${encodeURIComponent(messageId)}/reply`,
      "reply",
      { to: [email.to], text: email.text },
    );
  }

  private async get(path: string, operation: string): Promise<unknown> {
    return (await this.request(path, operation)).json();
  }

  private async request(
    path: string,
    operation: string,
    body?: unknown,
  ): Promise<Response> {
    const response = await this.fetch(
      `${AGENTMAIL_API_BASE_URL}${this.inboxPath}${path}`,
      {
        redirect: "error",
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined
          ? {}
          : { method: "POST", body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    if (!response.ok) {
      throw new AgentMailApiError(
        response.status,
        operation,
        response.headers.get("retry-after"),
      );
    }
    return response;
  }
}

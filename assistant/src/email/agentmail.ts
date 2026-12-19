/**
 * The assistant's own AgentMail inbox: reading it and sending from it.
 *
 * New mail arrives through the gateway, which holds the live connection. This
 * is everything the assistant does with the inbox afterwards.
 */

import { createHash, randomUUID } from "node:crypto";

import {
  type AgentMailConfigSchema,
  EmailConfigSchema,
} from "@vellumai/service-contracts/channels";
import { z } from "zod";

import { loadRawConfig } from "../config/loader.js";
import { credentialKey } from "../security/credential-key.js";
import { getSecureKeyAsync } from "../security/secure-keys.js";

const API_BASE_URL = "https://api.agentmail.to/v0";
const READ_TIMEOUT_MS = 15_000;
/** Sends and files carry up to AgentMail's 6 MB request limit. */
const TRANSFER_TIMEOUT_MS = 60_000;

const AGENTMAIL_API_KEY = credentialKey("agentmail", "api_key");

export class AgentMailError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "AgentMailError";
  }

  /** The key is wrong, revoked, or not allowed to do this. */
  get refused(): boolean {
    return this.status === 401 || this.status === 403;
  }
}

export type AgentMailConfig = z.infer<typeof AgentMailConfigSchema>;

/** The connected inbox, or undefined when email is not set up on AgentMail. */
export function getAgentMailInbox(): AgentMailConfig | undefined {
  return EmailConfigSchema.safeParse(loadRawConfig().email).data?.agentmail;
}

const optionalText = z.string().nullish();

const AttachmentSchema = z.object({
  attachment_id: z.string(),
  filename: optionalText,
  size: z.number().nullish(),
  content_type: optionalText,
});

const MessageSchema = z.object({
  message_id: z.string(),
  thread_id: z.string(),
  labels: z.array(z.string()),
  created_at: z.string(),
  from: z.string(),
  to: z.array(z.string()),
  cc: z.array(z.string()).nullish(),
  subject: optionalText,
  text: optionalText,
  html: optionalText,
  in_reply_to: optionalText,
  references: z.array(z.string()).nullish(),
  attachments: z.array(AttachmentSchema).nullish(),
});
export type AgentMailMessage = z.infer<typeof MessageSchema>;

const InboxPageSchema = z.object({
  inboxes: z.array(z.object({ inbox_id: z.string(), email: z.email() })),
  next_page_token: optionalText,
});

const SentSchema = z.object({ message_id: z.string(), thread_id: z.string() });
export type SentEmail = z.infer<typeof SentSchema>;

export interface OutgoingEmail {
  to: string[];
  text: string;
  subject?: string;
  html?: string;
  cc?: string[];
  bcc?: string[];
  attachments?: { filename: string; content_type: string; content: string }[];
}

async function request(
  apiKey: string,
  path: string,
  init: { body?: unknown; timeoutMs?: number; idempotencyKey?: string } = {},
): Promise<unknown> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: init.body === undefined ? "GET" : "POST",
    redirect: "error",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(init.body === undefined
        ? {}
        : { "Content-Type": "application/json" }),
      ...(init.idempotencyKey
        ? { "Idempotency-Key": init.idempotencyKey }
        : {}),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(init.timeoutMs ?? READ_TIMEOUT_MS),
  }).catch((err: unknown) => {
    throw new AgentMailError(
      503,
      `Could not reach AgentMail: ${err instanceof Error ? err.message : String(err)}`,
    );
  });
  if (!response.ok) {
    const detail = z
      .object({ message: z.string() })
      .safeParse(await response.json().catch(() => null)).data?.message;
    throw new AgentMailError(
      response.status,
      detail
        ? `AgentMail: ${detail}`
        : `AgentMail answered with HTTP ${response.status}`,
    );
  }
  return response.json();
}

/** A request against the connected inbox. */
async function inboxRequest(
  path: string,
  init?: Parameters<typeof request>[2],
): Promise<unknown> {
  const inbox = getAgentMailInbox();
  const apiKey = inbox && (await getSecureKeyAsync(AGENTMAIL_API_KEY));
  if (!apiKey) {
    throw new AgentMailError(
      409,
      "No AgentMail inbox is connected. Connect one on the Email page under Channels.",
    );
  }
  return request(
    apiKey,
    `/inboxes/${encodeURIComponent(inbox.inboxId)}/messages${path}`,
    init,
  );
}

/** Newest first. Bodies are left out; read one message for its body. */
export async function listEmails(options: {
  label?: "received" | "sent";
  limit?: string;
  after?: string;
}): Promise<AgentMailMessage[]> {
  const query = new URLSearchParams();
  if (options.label) {
    query.set("labels", options.label);
  }
  if (options.limit) {
    query.set("limit", options.limit);
  }
  if (options.after) {
    query.set("after", options.after);
  }
  return z
    .object({ messages: z.array(MessageSchema) })
    .parse(await inboxRequest(`?${query}`)).messages;
}

export async function getEmail(messageId: string): Promise<AgentMailMessage> {
  return MessageSchema.parse(
    await inboxRequest(`/${encodeURIComponent(messageId)}`),
  );
}

/**
 * Keys of the sends not known to have gone out, by what was sent. Repeating a
 * send that failed or timed out reuses its key, and AgentMail then delivers
 * one email however many of the attempts reached it. After a success the same
 * words are a new email.
 */
const unconfirmedSends = new Map<string, string>();

async function deliver(
  path: string,
  email: Partial<OutgoingEmail>,
): Promise<SentEmail> {
  const content = createHash("sha256")
    .update(JSON.stringify([path, email]))
    .digest("hex");
  const idempotencyKey = unconfirmedSends.get(content) ?? randomUUID();
  unconfirmedSends.set(content, idempotencyKey);
  const sent = SentSchema.parse(
    await inboxRequest(path, {
      body: email,
      timeoutMs: TRANSFER_TIMEOUT_MS,
      idempotencyKey,
    }),
  );
  unconfirmedSends.delete(content);
  return sent;
}

export async function sendEmail(email: OutgoingEmail): Promise<SentEmail> {
  return deliver("/send", email);
}

/**
 * Send in the thread of `messageId`. Recipients are always spelled out:
 * left to itself AgentMail honors the message's Reply-To header, which its
 * sender controls.
 */
export async function replyToEmail(
  messageId: string,
  { subject: _threadDecides, ...email }: OutgoingEmail,
): Promise<SentEmail> {
  return deliver(`/${encodeURIComponent(messageId)}/reply`, email);
}

export async function downloadAttachment(
  messageId: string,
  attachmentId: string,
): Promise<{ response: Response; filename: string; contentType: string }> {
  const file = AttachmentSchema.extend({ download_url: z.url() }).parse(
    await inboxRequest(
      `/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    ),
  );
  // A signed link on AgentMail's file host. It carries its own access, so the
  // API key is not sent along.
  const response = await fetch(file.download_url, {
    signal: AbortSignal.timeout(TRANSFER_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new AgentMailError(
      response.status,
      `The attachment download answered with HTTP ${response.status}`,
    );
  }
  return {
    response,
    filename: file.filename || attachmentId,
    contentType: file.content_type || "application/octet-stream",
  };
}

/** Every inbox the key can use. Takes the key so setup can check a new one. */
export async function listInboxes(
  apiKey: string,
): Promise<{ inboxId: string; address: string }[]> {
  const inboxes: { inboxId: string; address: string }[] = [];
  let pageToken: string | null | undefined;
  do {
    const query = new URLSearchParams({ limit: "100" });
    if (pageToken) {
      query.set("page_token", pageToken);
    }
    const page = InboxPageSchema.parse(
      await request(apiKey, `/inboxes?${query}`),
    );
    inboxes.push(
      ...page.inboxes.map(({ inbox_id, email }) => ({
        inboxId: inbox_id,
        address: email,
      })),
    );
    pageToken = page.next_page_token;
  } while (pageToken);
  return inboxes;
}

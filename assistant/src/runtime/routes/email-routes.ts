/**
 * Route handlers behind `assistant email`: the assistant's AgentMail inbox.
 */

import {
  decodeEmailId,
  encodeEmailId,
} from "@vellumai/service-contracts/channels";
import { z } from "zod";

import { getGuardianDeliveryFresh } from "../../contacts/guardian-delivery-reader.js";
import {
  AgentMailError,
  type AgentMailMessage,
  downloadAttachment,
  getAgentMailInbox,
  getEmail,
  listEmails,
  type OutgoingEmail,
  replyToEmail,
  sendEmail,
  type SentEmail,
} from "../../email/agentmail.js";
import { markdownToEmailHtml } from "../../email/html-renderer.js";
import { extractEmail } from "../../sequence/reply-matcher.js";
import { LOCAL_PRINCIPALS } from "../auth/route-policy.js";
import {
  BadGatewayError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
} from "./errors.js";
import { parseBody } from "./parse-body.js";
import type { RouteDefinition, RouteHandlerArgs } from "./types.js";

// ── Schemas ───────────────────────────────────────────────────────────

const EmailContentSchema = z.object({
  text: z.string().min(1).describe("Email body (plain text)"),
  html: z
    .string()
    .optional()
    .describe("HTML body (auto-generated from text if omitted)"),
  attachments: z
    .array(
      z.object({
        filename: z.string(),
        content_type: z.string(),
        content: z.string().describe("Base64-encoded file content"),
      }),
    )
    .optional()
    .describe("File attachments"),
});

const SendBodySchema = EmailContentSchema.extend({
  to: z.array(z.string()).min(1).describe("Recipient email address(es)"),
  subject: z.string().optional().describe("Subject line"),
  cc: z.array(z.string()).optional().describe("CC recipients"),
  bcc: z.array(z.string()).optional().describe("BCC recipients"),
  reply_to: z
    .string()
    .optional()
    .describe("ID of the email to reply to, which keeps the thread"),
});

const ReplyBodySchema = EmailContentSchema.extend({
  message_id: z.string().min(1).describe("ID of the guardian's email"),
});

const SentSchema = z.object({ message_id: z.string(), thread_id: z.string() });

const EmailSummarySchema = z.object({
  id: z.string(),
  thread_id: z.string(),
  direction: z.enum(["inbound", "outbound"]),
  from_address: z.string(),
  to_addresses: z.array(z.string()),
  subject: z.string(),
  created_at: z.string(),
});

const EmailSchema = EmailSummarySchema.extend({
  cc_addresses: z.array(z.string()),
  body_text: z.string(),
  body_html: z.string(),
  in_reply_to: z.string(),
  references: z.array(z.string()),
});

const AttachmentMetaSchema = z.object({
  id: z.string(),
  filename: z.string(),
  content_type: z.string(),
  size_bytes: z.number(),
});

// ── Helpers ───────────────────────────────────────────────────────────

/** Run an AgentMail call, turning its failure into a route error. */
async function viaAgentMail<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (err) {
    if (!(err instanceof AgentMailError)) {
      throw err;
    }
    if (err.refused) {
      throw new ForbiddenError(err.message);
    }
    switch (err.status) {
      case 404:
        throw new NotFoundError(err.message);
      case 409:
        throw new ConflictError(err.message);
      case 400:
      case 422:
        throw new BadRequestError(err.message);
      default:
        throw new BadGatewayError(err.message);
    }
  }
}

function toMessageId(id: string | undefined): string {
  const messageId = id && decodeEmailId(id);
  if (!messageId) {
    throw new BadRequestError("That is not an email message id");
  }
  return messageId;
}

function toSent(sent: SentEmail): z.infer<typeof SentSchema> {
  return { ...sent, message_id: encodeEmailId(sent.message_id) };
}

function toSummary(
  message: AgentMailMessage,
): z.infer<typeof EmailSummarySchema> {
  return {
    id: encodeEmailId(message.message_id),
    thread_id: message.thread_id,
    direction: message.labels.includes("received") ? "inbound" : "outbound",
    from_address: message.from,
    to_addresses: message.to,
    subject: message.subject ?? "",
    created_at: message.created_at,
  };
}

/** The body fields of an outgoing email, with HTML rendered when omitted. */
function toContent(
  body: z.infer<typeof EmailContentSchema>,
): Omit<OutgoingEmail, "to"> {
  // LLMs often produce literal "\n" escape sequences instead of real newlines.
  const text = body.text.replace(/\\n/g, "\n");
  return {
    text,
    html: body.html ?? markdownToEmailHtml(text),
    ...(body.attachments?.length ? { attachments: body.attachments } : {}),
  };
}

// ── Handlers ──────────────────────────────────────────────────────────

function handleEmailStatus() {
  const inbox = getAgentMailInbox();
  if (!inbox) {
    throw new NotFoundError(
      "No AgentMail inbox is connected. Connect one on the Email page under Channels.",
    );
  }
  return { address: inbox.address };
}

async function handleEmailList({ queryParams = {} }: RouteHandlerArgs) {
  const { direction, limit, since } = queryParams;
  const messages = await viaAgentMail(
    listEmails({
      ...(direction === "inbound" ? { label: "received" as const } : {}),
      ...(direction === "outbound" ? { label: "sent" as const } : {}),
      ...(limit ? { limit } : {}),
      ...(since ? { after: toTimestamp(since) } : {}),
    }),
  );
  return { results: messages.map(toSummary), count: messages.length };
}

function toTimestamp(since: string): string {
  const ms = Date.parse(since);
  if (!Number.isFinite(ms)) {
    throw new BadRequestError(`Not a date: ${since}`);
  }
  return new Date(ms).toISOString();
}

async function handleEmailDownload({
  queryParams = {},
}: RouteHandlerArgs): Promise<z.infer<typeof EmailSchema>> {
  const message = await viaAgentMail(
    getEmail(toMessageId(queryParams.messageId)),
  );
  return {
    ...toSummary(message),
    cc_addresses: message.cc ?? [],
    body_text: message.text ?? "",
    body_html: message.html ?? "",
    in_reply_to: encodeEmailId(message.in_reply_to ?? ""),
    references: (message.references ?? []).map(encodeEmailId),
  };
}

async function handleEmailSend({ body = {} }: RouteHandlerArgs) {
  const { to, subject, cc, bcc, reply_to, ...content } = parseBody(
    SendBodySchema,
    body,
  );
  const email: OutgoingEmail = {
    to,
    ...toContent(content),
    ...(subject ? { subject } : {}),
    ...(cc?.length ? { cc } : {}),
    ...(bcc?.length ? { bcc } : {}),
  };
  return toSent(
    await viaAgentMail(
      reply_to ? replyToEmail(toMessageId(reply_to), email) : sendEmail(email),
    ),
  );
}

/**
 * Reply to the guardian, and only the guardian. This is the one send that skips
 * approval, so the recipient is the guardian's verified address on file rather
 * than anything the caller or the email says.
 */
async function handleEmailReply({ body = {} }: RouteHandlerArgs) {
  const { message_id, ...content } = parseBody(ReplyBodySchema, body);
  const messageId = toMessageId(message_id);
  const guardians = await getGuardianDeliveryFresh({ channelTypes: ["email"] });
  if (guardians === null) {
    throw new ServiceUnavailableError(
      "The guardian's email address could not be looked up",
    );
  }
  const message = await viaAgentMail(getEmail(messageId));
  const sender = extractEmail(message.from);
  const guardian = guardians.find(
    (g) =>
      g.channelType === "email" &&
      g.status === "active" &&
      g.address.toLowerCase() === sender,
  );
  if (!guardian || !message.labels.includes("received")) {
    throw new ForbiddenError(
      "`assistant email reply` only answers the guardian's own emails. For anyone else use `assistant email send`, which asks the guardian first.",
    );
  }
  return toSent(
    await viaAgentMail(
      replyToEmail(messageId, {
        to: [guardian.address],
        ...toContent(content),
      }),
    ),
  );
}

async function handleEmailAttachmentList({
  queryParams = {},
}: RouteHandlerArgs) {
  const message = await viaAgentMail(
    getEmail(toMessageId(queryParams.messageId)),
  );
  return {
    results: (message.attachments ?? []).map(
      (file): z.infer<typeof AttachmentMetaSchema> => ({
        id: file.attachment_id,
        filename: file.filename || file.attachment_id,
        content_type: file.content_type ?? "application/octet-stream",
        size_bytes: file.size ?? 0,
      }),
    ),
  };
}

async function handleEmailAttachmentGet({
  queryParams = {},
}: RouteHandlerArgs) {
  const { response, filename, contentType } = await viaAgentMail(
    downloadAttachment(
      toMessageId(queryParams.messageId),
      queryParams.attachmentId ?? "",
    ),
  );
  if (!response.body) {
    throw new BadGatewayError("The attachment download was empty");
  }
  // The IPC server pipes the stream to the client as chunked binary frames.
  return {
    stream: response.body as ReadableStream<Uint8Array>,
    headers: {
      "content-type": contentType,
      "transfer-encoding": "chunked",
      // A header value cannot carry arbitrary characters.
      "x-filename": encodeURIComponent(filename),
    },
  };
}

// ── Routes ────────────────────────────────────────────────────────────

export const ROUTES: RouteDefinition[] = [
  {
    operationId: "email_status",
    endpoint: "email/status",
    method: "GET",
    policy: {
      requiredScopes: ["settings.read"],
      allowedPrincipalTypes: LOCAL_PRINCIPALS,
    },
    handler: handleEmailStatus,
    summary: "Get the assistant's email address",
    description: "The address of the connected AgentMail inbox.",
    tags: ["email"],
    responseBody: z.object({ address: z.string() }),
  },
  {
    operationId: "email_list",
    endpoint: "email/list",
    method: "GET",
    policy: {
      requiredScopes: ["settings.read"],
      allowedPrincipalTypes: LOCAL_PRINCIPALS,
    },
    handler: handleEmailList,
    summary: "List email messages",
    description:
      "List received and sent emails for this assistant, with optional filtering.",
    tags: ["email"],
    queryParams: [
      {
        name: "direction",
        type: "string",
        required: false,
        description: "Filter by direction: inbound, outbound, or all",
      },
      {
        name: "limit",
        type: "string",
        required: false,
        description: "Maximum number of results",
      },
      {
        name: "since",
        type: "string",
        required: false,
        description: "Only show messages since this date (ISO 8601)",
      },
    ],
    responseBody: z.object({
      results: z.array(EmailSummarySchema),
      count: z.number(),
    }),
  },
  {
    operationId: "email_download",
    endpoint: "email/download",
    method: "GET",
    policy: {
      requiredScopes: ["settings.read"],
      allowedPrincipalTypes: LOCAL_PRINCIPALS,
    },
    handler: handleEmailDownload,
    summary: "Download a specific email message",
    description: "Download a specific email message by ID.",
    tags: ["email"],
    queryParams: [
      {
        name: "messageId",
        type: "string",
        required: true,
        description: "Email message ID",
      },
    ],
    responseBody: EmailSchema,
  },
  {
    operationId: "email_send",
    endpoint: "email/send",
    method: "POST",
    policy: {
      requiredScopes: ["settings.write"],
      allowedPrincipalTypes: LOCAL_PRINCIPALS,
    },
    handler: handleEmailSend,
    summary: "Send an email",
    description:
      "Send an email from the assistant's AgentMail inbox, or reply in a thread with reply_to.",
    tags: ["email"],
    requestBody: SendBodySchema,
    responseBody: SentSchema,
  },
  {
    operationId: "email_reply",
    endpoint: "email/reply",
    method: "POST",
    policy: {
      requiredScopes: ["settings.write"],
      allowedPrincipalTypes: LOCAL_PRINCIPALS,
    },
    handler: handleEmailReply,
    summary: "Reply to the guardian's email",
    description:
      "Reply in the thread of an email the guardian sent. Refuses any other sender.",
    tags: ["email"],
    requestBody: ReplyBodySchema,
    responseBody: SentSchema,
  },
  {
    operationId: "email_attachment_list",
    endpoint: "email/attachment-list",
    method: "GET",
    policy: {
      requiredScopes: ["settings.read"],
      allowedPrincipalTypes: LOCAL_PRINCIPALS,
    },
    handler: handleEmailAttachmentList,
    summary: "List attachments for an email message",
    description: "The files attached to an email message.",
    tags: ["email"],
    queryParams: [
      {
        name: "messageId",
        type: "string",
        required: true,
        description: "Email message ID",
      },
    ],
    responseBody: z.object({ results: z.array(AttachmentMetaSchema) }),
  },
  {
    operationId: "email_attachment_get",
    endpoint: "email/attachment-get",
    method: "GET",
    policy: {
      requiredScopes: ["settings.read"],
      allowedPrincipalTypes: LOCAL_PRINCIPALS,
    },
    handler: handleEmailAttachmentGet,
    summary: "Stream-download an email attachment",
    description:
      "Download one email attachment as a chunked stream. The x-filename header carries its percent-encoded name.",
    tags: ["email"],
    queryParams: [
      {
        name: "messageId",
        type: "string",
        required: true,
        description: "Email message ID",
      },
      {
        name: "attachmentId",
        type: "string",
        required: true,
        description: "Attachment ID",
      },
    ],
  },
];

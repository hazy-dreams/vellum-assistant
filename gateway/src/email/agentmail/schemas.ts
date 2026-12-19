/**
 * The parts of AgentMail's payloads the gateway reads.
 *
 * Optional fields degrade to absent instead of failing the message, with two
 * exceptions that must fail closed: missing `labels` read as "not received
 * mail", and malformed `authentication_results` read as no result at all.
 */

import { z } from "zod";

const optionalText = z.string().optional().catch(undefined);

export const AgentMailMessageIdSchema = z.object({
  message_id: z.string().min(1),
});

const AttachmentSchema = z.object({
  attachment_id: z.string().min(1),
  filename: optionalText,
  size: z.number().optional().catch(undefined),
});

export const AgentMailMessageSchema = AgentMailMessageIdSchema.extend({
  thread_id: z.string().min(1),
  from: z.string().min(1),
  /** When AgentMail stored it. `timestamp` is the sender's own Date header. */
  created_at: z.iso.datetime({ offset: true }),
  labels: z.array(z.string()).catch([]),
  subject: optionalText,
  text: optionalText,
  /** The new part of the body, without quoted history. */
  extracted_text: optionalText,
  preview: optionalText,
  in_reply_to: optionalText,
  references: z.array(z.string()).optional().catch(undefined),
  attachments: z
    .array(z.unknown())
    .catch([])
    .default([])
    .transform((items) =>
      items.flatMap((item) => AttachmentSchema.safeParse(item).data ?? []),
    ),
  authentication_results: z
    .object({
      dkim: z.string().optional(),
      dkim_domain: z.string().optional(),
      dmarc: z.string().optional(),
    })
    .optional()
    .catch(undefined),
});

export type AgentMailMessage = z.infer<typeof AgentMailMessageSchema>;

/** Socket frames. Only a received message carries anything to act on. */
export const AgentMailFrameSchema = z.union([
  z.object({ type: z.literal("subscribed") }),
  z.object({ type: z.literal("error"), name: optionalText }),
  z.object({
    type: z.literal("event"),
    event_type: z.literal("message.received"),
    message: AgentMailMessageIdSchema,
  }),
]);

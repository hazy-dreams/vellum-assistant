import { ChannelDeliveryError } from "@vellumai/gateway-client/http-delivery";
import { z } from "zod";

import {
  getGuardianDeliveryFresh,
  guardianForChannel,
} from "../../../contacts/guardian-delivery-reader.js";
import { credentialKey } from "../../../security/credential-key.js";
import { getSecureKeyAsync } from "../../../security/secure-keys.js";
import { getLogger } from "../../../util/logger.js";
import { retryableCall } from "../retry-policy.js";

const log = getLogger("linq-send");
const BASE = "https://api.linqapp.com/api/partner/v3";
/** Roughly 1s, 2s and 4s apart, before the retry sweep takes over. */
const SEND_RETRIES = 3;
const SEND_INITIAL_BACKOFF_MS = 1_000;
const sendResultSchema = z.object({
  chat_id: z.string(),
  message: z.object({
    id: z.string().min(1),
    service: z.string().nullish(),
    delivery_status: z.string().optional(),
  }),
});

export async function sendLinqText(
  chatId: string,
  text: string,
  idempotencyKey: string,
  guardianHandle: string,
): Promise<string> {
  const token = await getSecureKeyAsync(credentialKey("linq", "api_token"));
  if (!token) {
    throw new ChannelDeliveryError(503, "Linq credentials not configured");
  }
  if (!text.trim() || text.length > 10_000) {
    throw new ChannelDeliveryError(400, "Unsupported iMessage text length");
  }
  const guardians = await getGuardianDeliveryFresh({
    channelTypes: ["imessage"],
  });
  if (guardians === null) {
    throw new ChannelDeliveryError(503, "iMessage guardian lookup unavailable");
  }
  const guardian = guardianForChannel(guardians, "imessage");
  if (
    !guardian?.principalId ||
    guardian.externalChatId !== chatId ||
    guardian.address.toLowerCase() !== guardianHandle.toLowerCase()
  ) {
    throw new ChannelDeliveryError(
      403,
      "iMessage chat has no active guardian binding",
    );
  }
  // The idempotency key makes a repeated POST safe: Linq sends it once.
  const parsed = await retryableCall({
    provider: "Linq",
    operation: "send",
    maxRetries: SEND_RETRIES,
    initialBackoffMs: SEND_INITIAL_BACKOFF_MS,
    log,
    doFetch: () =>
      fetch(`${BASE}/chats/${encodeURIComponent(chatId)}/messages`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: {
            parts: [{ type: "text", value: text }],
            idempotency_key: idempotencyKey,
            preferred_service: "iMessage",
          },
        }),
      }),
    nonRetryableError: ({ status }) =>
      new ChannelDeliveryError(status, "Linq refused the iMessage send"),
    decode: (body) => sendResultSchema.safeParse(parseJson(body)),
  });
  if (!parsed.success || parsed.data.chat_id !== chatId) {
    throw new ChannelDeliveryError(
      502,
      "Linq did not acknowledge the target chat",
    );
  }
  const message = parsed.data.message;
  if (message.delivery_status === "failed") {
    throw new ChannelDeliveryError(502, "Linq reported a failed send");
  }
  if (message.service === "SMS" || message.service === "RCS") {
    log.info({ service: message.service }, "Linq accepted outbound fallback");
  } else if (message.service == null) {
    // On a new chat Linq can acknowledge before the device settles the transport.
    log.info("Linq accepted send before its transport settled");
  } else if (message.service !== "iMessage") {
    throw new ChannelDeliveryError(
      502,
      "Linq acknowledged an unknown protocol",
    );
  }
  return message.id;
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** Show or clear the typing indicator in a chat. Linq treats it as best effort. */
export async function setLinqTyping(
  chatId: string,
  typing: boolean,
): Promise<void> {
  const token = await getSecureKeyAsync(credentialKey("linq", "api_token"));
  if (!token) {
    throw new ChannelDeliveryError(503, "Linq credentials not configured");
  }
  const res = await fetch(
    `${BASE}/chats/${encodeURIComponent(chatId)}/typing`,
    {
      method: typing ? "POST" : "DELETE",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  if (!res.ok) {
    throw new ChannelDeliveryError(
      res.status,
      "Linq refused the typing indicator",
    );
  }
}

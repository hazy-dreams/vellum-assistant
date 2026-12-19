/**
 * Connect and disconnect the iMessage home line.
 *
 * Storing the Linq token is only the first half. The gateway starts the
 * channel once config also pins the owner's chat, and it watches both, so
 * finishing setup needs no restart.
 */

import { MarkChannelRevokedIpcResponseSchema } from "@vellumai/gateway-client";
import { EnabledIMessageConfigSchema } from "@vellumai/service-contracts/channels";
import { canonicalHandle } from "@vellumai/service-contracts/linq";
import { z } from "zod";

import {
  invalidateConfigCache,
  loadRawConfig,
  saveRawConfig,
} from "../../config/loader.js";
import { getGuardianContactIds } from "../../contacts/guardian-contact-reader.js";
import { activateMemberChannel } from "../../contacts/member-write-relay.js";
import { notifyContactsChanged } from "../../contacts/notify-contacts-changed.js";
import { ipcCallPersistent } from "../../ipc/gateway-client.js";
import {
  findOwnerChat,
  LinqReadError,
  listLinqLines,
} from "../../messaging/providers/imessage/linq-setup.js";
import {
  BadGatewayError,
  ConflictError,
  ServiceUnavailableError,
} from "../../runtime/routes/errors.js";
import { credentialKey } from "../../security/credential-key.js";
import {
  deleteSecureKeyAsync,
  getSecureKeyAsync,
  setSecureKeyAsync,
} from "../../security/secure-keys.js";
import {
  deleteCredentialMetadata,
  upsertCredentialMetadata,
} from "../../tools/credentials/metadata-store.js";
import { log } from "./shared.js";

const TOKEN_KEY = credentialKey("linq", "api_token");

const GuardianChannelsSchema = z.array(
  z.object({
    id: z.string(),
    type: z.string(),
    address: z.string(),
    status: z.string(),
  }),
);

export const IMessageChannelConfigSchema = z.object({
  hasToken: z.boolean(),
  /** Whether a chat is pinned. Says nothing about delivery health. */
  connected: z.boolean(),
  line: z.string().optional(),
  guardianHandle: z.string().optional(),
});
export type IMessageChannelConfig = z.infer<typeof IMessageChannelConfigSchema>;

export const SaveLinqTokenResultSchema = z.object({
  status: z.enum(["saved", "token_refused", "no_lines"]),
});
export type SaveLinqTokenResult = z.infer<typeof SaveLinqTokenResultSchema>;

export const IMessageLinesResultSchema = z.object({
  status: z.enum(["ok", "token_refused"]),
  lines: z.array(z.string()),
});
export type IMessageLinesResult = z.infer<typeof IMessageLinesResultSchema>;

export const ConnectIMessageResultSchema = z.object({
  status: z.enum([
    "connected",
    "waiting_for_text",
    "not_imessage",
    "invalid_address",
    "address_in_use",
    "token_refused",
  ]),
});
export type ConnectIMessageResult = z.infer<typeof ConnectIMessageResultSchema>;

/** Run a Linq read, turning a refused token into `undefined`. */
async function unlessRefused<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (err) {
    if (!(err instanceof LinqReadError)) {
      throw err;
    }
    if (err.refused) {
      return undefined;
    }
    throw new BadGatewayError("Linq could not be reached");
  }
}

async function requireToken(): Promise<string> {
  const token = await getSecureKeyAsync(TOKEN_KEY);
  if (!token) {
    throw new ConflictError("No Linq API token is stored");
  }
  return token;
}

export async function getIMessageChannelConfig(): Promise<IMessageChannelConfig> {
  const hasToken = Boolean(await getSecureKeyAsync(TOKEN_KEY));
  const pinned = EnabledIMessageConfigSchema.safeParse(
    loadRawConfig().imessage,
  );
  if (!pinned.success) {
    return { hasToken, connected: false };
  }
  const { line, guardianHandle } = pinned.data;
  return {
    hasToken,
    connected: hasToken,
    ...(line ? { line } : {}),
    guardianHandle,
  };
}

/** Check a token against Linq and store it only if it can be used. */
export async function saveLinqToken(
  apiToken: string,
): Promise<SaveLinqTokenResult> {
  const token = apiToken.trim();
  const lines = await unlessRefused(listLinqLines(token));
  if (!lines) {
    return { status: "token_refused" };
  }
  if (lines.length === 0) {
    return { status: "no_lines" };
  }
  if (!(await setSecureKeyAsync(TOKEN_KEY, token))) {
    throw new ServiceUnavailableError(
      "Failed to store the Linq API token in secure storage",
    );
  }
  upsertCredentialMetadata("linq", "api_token", {});
  log.info({ lines: lines.length }, "Linq API token stored");
  return { status: "saved" };
}

export async function listIMessageLines(): Promise<IMessageLinesResult> {
  const lines = await unlessRefused(listLinqLines(await requireToken()));
  return lines
    ? { status: "ok", lines }
    : { status: "token_refused", lines: [] };
}

/**
 * Make the address the guardian's only iMessage identity, tied to the chat.
 *
 * Only call this on the guardian's own request: an address bound here is
 * trusted as the guardian.
 */
async function bindGuardianAddress(
  address: string,
  chatId: string,
): Promise<"bound" | "address_in_use"> {
  const [guardianId, ...others] = await getGuardianContactIds();
  if (!guardianId || others.length > 0) {
    throw new ServiceUnavailableError("The guardian contact is unavailable");
  }

  const owner = z
    .object({ id: z.string() })
    .nullable()
    .parse(
      await ipcCallPersistent("get_contact_by_channel", {
        channelType: "imessage",
        externalUserId: address,
      }),
    );
  if (owner && owner.id !== guardianId) {
    return "address_in_use";
  }

  // The gateway refuses to start with two active addresses, so a replaced one
  // has to go first. Read from the gateway because the assistant's copy of a
  // contact can lag behind it.
  const channels = GuardianChannelsSchema.parse(
    await ipcCallPersistent("get_channels_for_contact", {
      contactId: guardianId,
    }),
  );
  for (const channel of channels) {
    if (
      channel.type === "imessage" &&
      channel.status === "active" &&
      canonicalHandle(channel.address) !== address
    ) {
      const { ok } = MarkChannelRevokedIpcResponseSchema.parse(
        await ipcCallPersistent("mark_channel_revoked", {
          contactChannelId: channel.id,
          reason: "guardian_binding_revoked",
        }),
      );
      if (!ok) {
        throw new ServiceUnavailableError(
          "The previous address could not be replaced",
        );
      }
    }
  }

  const outcome = await activateMemberChannel({
    sourceChannel: "imessage",
    externalUserId: address,
    externalChatId: chatId,
    contactId: guardianId,
    verifiedVia: "manual",
  });
  notifyContactsChanged();
  if (outcome.status !== "activated") {
    throw new ServiceUnavailableError("The address could not be registered");
  }
  return "bound";
}

/**
 * Find the owner's chat with the line and turn the channel on. Safe to repeat
 * while waiting for their first text.
 */
export async function connectIMessageChannel(params: {
  line: string;
  guardianHandle: string;
}): Promise<ConnectIMessageResult> {
  const line = canonicalHandle(params.line);
  const guardianHandle = canonicalHandle(params.guardianHandle);
  if (!line || !guardianHandle || line === guardianHandle) {
    return { status: "invalid_address" };
  }

  const token = await requireToken();
  const chat = await unlessRefused(findOwnerChat(token, line, guardianHandle));
  if (!chat) {
    return { status: "token_refused" };
  }
  if (chat.status !== "found") {
    return { status: chat.status };
  }

  const imessage = EnabledIMessageConfigSchema.safeParse({
    enabled: true,
    line,
    chatId: chat.chatId,
    guardianHandle,
  });
  if (!imessage.success) {
    return { status: "invalid_address" };
  }
  if (
    (await bindGuardianAddress(guardianHandle, chat.chatId)) ===
    "address_in_use"
  ) {
    return { status: "address_in_use" };
  }

  saveRawConfig({ ...loadRawConfig(), imessage: imessage.data });
  invalidateConfigCache();
  log.info("iMessage channel connected");
  return { status: "connected" };
}

/**
 * Clear the token and the pinned chat. The owner's address stays on their
 * contact, so connecting again only needs a token.
 */
export async function clearIMessageChannelConfig(): Promise<IMessageChannelConfig> {
  if ((await deleteSecureKeyAsync(TOKEN_KEY)) === "error") {
    throw new ServiceUnavailableError(
      "Failed to delete the Linq API token from secure storage",
    );
  }
  deleteCredentialMetadata("linq", "api_token");

  const raw = loadRawConfig();
  delete raw.imessage;
  saveRawConfig(raw);
  invalidateConfigCache();
  log.info("iMessage channel disconnected");
  return { hasToken: false, connected: false };
}

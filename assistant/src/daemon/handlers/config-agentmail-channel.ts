/**
 * Connect and disconnect the assistant's AgentMail inbox.
 *
 * Storing the API key is only the first half. The gateway starts the channel
 * once config also names the inbox, and it watches both, so finishing setup
 * needs no restart.
 */

import {
  AgentMailConfigSchema,
  EmailConfigSchema,
} from "@vellumai/service-contracts/channels";
import { z } from "zod";

import {
  invalidateConfigCache,
  loadRawConfig,
  saveRawConfig,
} from "../../config/loader.js";
import {
  type AgentMailConfig,
  AgentMailError,
  getAgentMailInbox,
  listInboxes,
} from "../../email/agentmail.js";
import { getConversation } from "../../persistence/conversation-crud.js";
import {
  BadGatewayError,
  ConflictError,
  NotFoundError,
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

const API_KEY = credentialKey("agentmail", "api_key");

export const AgentMailChannelConfigSchema = z.object({
  hasKey: z.boolean(),
  /** Whether an inbox is chosen. Says nothing about delivery health. */
  connected: z.boolean(),
  address: z.string().optional(),
  conversationId: z.string().optional(),
});
export type AgentMailChannelConfig = z.infer<
  typeof AgentMailChannelConfigSchema
>;

export const SaveAgentMailKeyResultSchema = z.object({
  status: z.enum(["saved", "key_refused", "no_inboxes"]),
});
export type SaveAgentMailKeyResult = z.infer<
  typeof SaveAgentMailKeyResultSchema
>;

const InboxSchema = AgentMailConfigSchema.pick({
  inboxId: true,
  address: true,
});

export const AgentMailInboxesResultSchema = z.object({
  status: z.enum(["ok", "key_refused"]),
  inboxes: z.array(InboxSchema),
});
export type AgentMailInboxesResult = z.infer<
  typeof AgentMailInboxesResultSchema
>;

export const ConnectAgentMailResultSchema = z.object({
  status: z.enum(["connected", "key_refused", "inbox_not_found"]),
});
export type ConnectAgentMailResult = z.infer<
  typeof ConnectAgentMailResultSchema
>;

/** The key's inboxes, or undefined when AgentMail refuses the key. */
async function inboxesUnlessRefused(
  apiKey: string,
): Promise<z.infer<typeof InboxSchema>[] | undefined> {
  try {
    return await listInboxes(apiKey);
  } catch (err) {
    if (err instanceof AgentMailError && err.refused) {
      return undefined;
    }
    log.warn({ err }, "Could not list AgentMail inboxes");
    throw new BadGatewayError("AgentMail could not be reached");
  }
}

async function requireKey(): Promise<string> {
  const apiKey = await getSecureKeyAsync(API_KEY);
  if (!apiKey) {
    throw new ConflictError("No AgentMail API key is stored");
  }
  return apiKey;
}

/** Replace the AgentMail part of the email config, keeping the rest. */
function writeInbox(agentmail: AgentMailConfig | undefined): void {
  const raw = loadRawConfig();
  const { agentmail: _previous, ...email } =
    EmailConfigSchema.loose().safeParse(raw.email).data ?? {};
  saveRawConfig({
    ...raw,
    email: agentmail ? { ...email, agentmail } : email,
  });
  invalidateConfigCache();
}

export async function getAgentMailChannelConfig(): Promise<AgentMailChannelConfig> {
  const hasKey = Boolean(await getSecureKeyAsync(API_KEY));
  const inbox = getAgentMailInbox();
  if (!inbox) {
    return { hasKey, connected: false };
  }
  return {
    hasKey,
    connected: hasKey,
    address: inbox.address,
    ...(inbox.conversationId ? { conversationId: inbox.conversationId } : {}),
  };
}

/** Check a key against AgentMail and store it only if it can be used. */
export async function saveAgentMailKey(
  apiKey: string,
): Promise<SaveAgentMailKeyResult> {
  const key = apiKey.trim();
  const inboxes = await inboxesUnlessRefused(key);
  if (!inboxes) {
    return { status: "key_refused" };
  }
  if (inboxes.length === 0) {
    return { status: "no_inboxes" };
  }
  if (!(await setSecureKeyAsync(API_KEY, key))) {
    throw new ServiceUnavailableError(
      "Failed to store the AgentMail API key in secure storage",
    );
  }
  upsertCredentialMetadata("agentmail", "api_key", {});
  log.info({ inboxes: inboxes.length }, "AgentMail API key stored");
  return { status: "saved" };
}

export async function listAgentMailInboxes(): Promise<AgentMailInboxesResult> {
  const inboxes = await inboxesUnlessRefused(await requireKey());
  return inboxes
    ? { status: "ok", inboxes }
    : { status: "key_refused", inboxes: [] };
}

/** Turn the channel on for one of the stored key's inboxes. */
export async function connectAgentMailInbox(
  inboxId: string,
): Promise<ConnectAgentMailResult> {
  const inboxes = await inboxesUnlessRefused(await requireKey());
  if (!inboxes) {
    return { status: "key_refused" };
  }
  const inbox = inboxes.find((candidate) => candidate.inboxId === inboxId);
  if (!inbox) {
    return { status: "inbox_not_found" };
  }
  const conversationId = getAgentMailInbox()?.conversationId;
  writeInbox({ ...inbox, ...(conversationId ? { conversationId } : {}) });
  log.info("AgentMail inbox connected");
  return { status: "connected" };
}

/** Choose which conversation new mail wakes, or null for one per thread. */
export async function setAgentMailConversation(
  conversationId: string | null,
): Promise<AgentMailChannelConfig> {
  const inbox = getAgentMailInbox();
  if (!inbox) {
    throw new ConflictError("No AgentMail inbox is connected");
  }
  if (conversationId && !getConversation(conversationId)) {
    throw new NotFoundError("That conversation no longer exists");
  }
  const { inboxId, address } = inbox;
  writeInbox({
    inboxId,
    address,
    ...(conversationId ? { conversationId } : {}),
  });
  return getAgentMailChannelConfig();
}

/** Clear the key and the chosen inbox. Mail in AgentMail is untouched. */
export async function clearAgentMailChannelConfig(): Promise<AgentMailChannelConfig> {
  if ((await deleteSecureKeyAsync(API_KEY)) === "error") {
    throw new ServiceUnavailableError(
      "Failed to delete the AgentMail API key from secure storage",
    );
  }
  deleteCredentialMetadata("agentmail", "api_key");
  writeInbox(undefined);
  log.info("AgentMail inbox disconnected");
  return { hasKey: false, connected: false };
}

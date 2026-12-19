/**
 * Route handlers for email setup over AgentMail.
 *
 * GET    /v1/integrations/agentmail/config:       what is set up, never the key
 * POST   /v1/integrations/agentmail/config:       check and store an API key
 * DELETE /v1/integrations/agentmail/config:       disconnect
 * GET    /v1/integrations/agentmail/inboxes:      the stored key's inboxes
 * POST   /v1/integrations/agentmail/connect:      choose the inbox
 * POST   /v1/integrations/agentmail/conversation: choose what new mail wakes
 */

import { z } from "zod";

import {
  AgentMailChannelConfigSchema,
  AgentMailInboxesResultSchema,
  clearAgentMailChannelConfig,
  connectAgentMailInbox,
  ConnectAgentMailResultSchema,
  getAgentMailChannelConfig,
  listAgentMailInboxes,
  saveAgentMailKey,
  SaveAgentMailKeyResultSchema,
  setAgentMailConversation,
} from "../../../daemon/handlers/config-agentmail-channel.js";
import { ACTOR_PRINCIPALS } from "../../auth/route-policy.js";
import { parseBody } from "../parse-body.js";
import type { RouteDefinition } from "../types.js";

const SaveAgentMailKeyBodySchema = z.object({
  apiKey: z.string().trim().min(1).describe("AgentMail API key"),
});

const ConnectAgentMailBodySchema = z.object({
  inboxId: z.string().min(1).describe("One of the stored key's inboxes"),
});

const AgentMailConversationBodySchema = z.object({
  conversationId: z
    .string()
    .min(1)
    .nullable()
    .describe("The conversation to wake, or null for one per email thread"),
});

const READ_POLICY = {
  requiredScopes: ["settings.read"],
  allowedPrincipalTypes: ACTOR_PRINCIPALS,
} satisfies RouteDefinition["policy"];

const WRITE_POLICY = {
  requiredScopes: ["settings.write"],
  allowedPrincipalTypes: ACTOR_PRINCIPALS,
} satisfies RouteDefinition["policy"];

export const ROUTES: RouteDefinition[] = [
  {
    operationId: "integrations_agentmail_config_get",
    endpoint: "integrations/agentmail/config",
    method: "GET",
    policy: READ_POLICY,
    summary: "Get AgentMail config",
    description:
      "Whether an API key is stored and an inbox is chosen, with the " +
      "inbox's address and the conversation new mail wakes. Never returns " +
      "the key.",
    tags: ["integrations"],
    responseBody: AgentMailChannelConfigSchema,
    handler: () => getAgentMailChannelConfig(),
  },
  {
    operationId: "integrations_agentmail_config_post",
    endpoint: "integrations/agentmail/config",
    method: "POST",
    policy: WRITE_POLICY,
    summary: "Save AgentMail key",
    description:
      "Check an AgentMail API key and store it if it can use an inbox. The " +
      "channel stays off until an inbox is connected.",
    tags: ["integrations"],
    requestBody: SaveAgentMailKeyBodySchema,
    responseBody: SaveAgentMailKeyResultSchema,
    handler: ({ body = {} }) =>
      saveAgentMailKey(parseBody(SaveAgentMailKeyBodySchema, body).apiKey),
  },
  {
    operationId: "integrations_agentmail_config_delete",
    endpoint: "integrations/agentmail/config",
    method: "DELETE",
    policy: WRITE_POLICY,
    summary: "Disconnect AgentMail",
    description:
      "Clear the stored API key and the chosen inbox. Mail already in " +
      "AgentMail is untouched.",
    tags: ["integrations"],
    responseBody: AgentMailChannelConfigSchema,
    handler: () => clearAgentMailChannelConfig(),
  },
  {
    operationId: "integrations_agentmail_inboxes_get",
    endpoint: "integrations/agentmail/inboxes",
    method: "GET",
    policy: READ_POLICY,
    summary: "List AgentMail inboxes",
    description: "The inboxes the stored API key can use.",
    tags: ["integrations"],
    responseBody: AgentMailInboxesResultSchema,
    handler: () => listAgentMailInboxes(),
  },
  {
    operationId: "integrations_agentmail_connect_post",
    endpoint: "integrations/agentmail/connect",
    method: "POST",
    policy: WRITE_POLICY,
    summary: "Connect an AgentMail inbox",
    description: "Make one of the key's inboxes the assistant's own address.",
    tags: ["integrations"],
    requestBody: ConnectAgentMailBodySchema,
    responseBody: ConnectAgentMailResultSchema,
    handler: ({ body = {} }) =>
      connectAgentMailInbox(
        parseBody(ConnectAgentMailBodySchema, body).inboxId,
      ),
  },
  {
    operationId: "integrations_agentmail_conversation_post",
    endpoint: "integrations/agentmail/conversation",
    method: "POST",
    policy: WRITE_POLICY,
    summary: "Choose the conversation email wakes",
    description:
      "Send new mail to one conversation, or pass null to give each email " +
      "thread its own.",
    tags: ["integrations"],
    requestBody: AgentMailConversationBodySchema,
    responseBody: AgentMailChannelConfigSchema,
    handler: ({ body = {} }) =>
      setAgentMailConversation(
        parseBody(AgentMailConversationBodySchema, body).conversationId,
      ),
  },
];

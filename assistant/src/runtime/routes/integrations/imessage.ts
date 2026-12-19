/**
 * Route handlers for iMessage channel setup over Linq.
 *
 * GET    /v1/integrations/imessage/config:  what is set up, never the token
 * POST   /v1/integrations/imessage/config:  check and store a Linq API token
 * DELETE /v1/integrations/imessage/config:  disconnect
 * GET    /v1/integrations/imessage/lines:   the stored token's phone lines
 * POST   /v1/integrations/imessage/connect: find the owner's chat and pin it
 */

import { z } from "zod";

import {
  clearIMessageChannelConfig,
  connectIMessageChannel,
  ConnectIMessageResultSchema,
  getIMessageChannelConfig,
  IMessageChannelConfigSchema,
  IMessageLinesResultSchema,
  listIMessageLines,
  saveLinqToken,
  SaveLinqTokenResultSchema,
} from "../../../daemon/handlers/config-imessage-channel.js";
import { ACTOR_PRINCIPALS } from "../../auth/route-policy.js";
import { parseBody } from "../parse-body.js";
import type { RouteDefinition } from "../types.js";

const SaveLinqTokenBodySchema = z.object({
  apiToken: z.string().trim().min(1).describe("Linq API token"),
});

const ConnectIMessageBodySchema = z.object({
  line: z.string().min(1).describe("The Linq phone line, in E.164"),
  guardianHandle: z
    .string()
    .min(1)
    .describe("The phone number or email the owner uses for iMessage"),
});

export const ROUTES: RouteDefinition[] = [
  {
    operationId: "integrations_imessage_config_get",
    endpoint: "integrations/imessage/config",
    method: "GET",
    policy: {
      requiredScopes: ["settings.read"],
      allowedPrincipalTypes: ACTOR_PRINCIPALS,
    },
    summary: "Get iMessage config",
    description:
      "Whether a Linq token is stored and a chat is pinned, with the line " +
      "and the owner's address. Never returns the token.",
    tags: ["integrations"],
    responseBody: IMessageChannelConfigSchema,
    handler: () => getIMessageChannelConfig(),
  },
  {
    operationId: "integrations_imessage_config_post",
    endpoint: "integrations/imessage/config",
    method: "POST",
    policy: {
      requiredScopes: ["settings.write"],
      allowedPrincipalTypes: ACTOR_PRINCIPALS,
    },
    summary: "Save Linq token",
    description:
      "Check a Linq API token and store it if the account has a phone line. " +
      "The channel stays off until a chat is connected.",
    tags: ["integrations"],
    requestBody: SaveLinqTokenBodySchema,
    responseBody: SaveLinqTokenResultSchema,
    handler: ({ body = {} }) =>
      saveLinqToken(parseBody(SaveLinqTokenBodySchema, body).apiToken),
  },
  {
    operationId: "integrations_imessage_config_delete",
    endpoint: "integrations/imessage/config",
    method: "DELETE",
    policy: {
      requiredScopes: ["settings.write"],
      allowedPrincipalTypes: ACTOR_PRINCIPALS,
    },
    summary: "Disconnect iMessage",
    description:
      "Clear the stored Linq token and the pinned chat. The owner's address " +
      "stays on their contact.",
    tags: ["integrations"],
    responseBody: IMessageChannelConfigSchema,
    handler: () => clearIMessageChannelConfig(),
  },
  {
    operationId: "integrations_imessage_lines_get",
    endpoint: "integrations/imessage/lines",
    method: "GET",
    policy: {
      requiredScopes: ["settings.read"],
      allowedPrincipalTypes: ACTOR_PRINCIPALS,
    },
    summary: "List Linq phone lines",
    description: "The phone lines on the stored Linq token's account.",
    tags: ["integrations"],
    responseBody: IMessageLinesResultSchema,
    handler: () => listIMessageLines(),
  },
  {
    operationId: "integrations_imessage_connect_post",
    endpoint: "integrations/imessage/connect",
    method: "POST",
    policy: {
      requiredScopes: ["settings.write"],
      allowedPrincipalTypes: ACTOR_PRINCIPALS,
    },
    // Registers an address that is then trusted as the owner, so the owner has
    // to be the one asking. This also keeps the route off IPC, where the
    // assistant's own commands run.
    requireGuardian: true,
    summary: "Connect the owner's iMessage chat",
    description:
      "Find the one-to-one iMessage chat between the line and the owner's " +
      "address, register that address as theirs, and turn the channel on. " +
      "Repeat it while the status is waiting_for_text.",
    tags: ["integrations"],
    requestBody: ConnectIMessageBodySchema,
    responseBody: ConnectIMessageResultSchema,
    handler: ({ body = {} }) =>
      connectIMessageChannel(parseBody(ConnectIMessageBodySchema, body)),
  },
];

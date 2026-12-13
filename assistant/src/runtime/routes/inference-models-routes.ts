/**
 * Offline inference catalog and explicit runtime model discovery.
 *
 * GET lists code-owned catalog entries for existing clients. The discovery
 * POSTs read the model choices of the Claude and ChatGPT subscriptions
 * without a generation prompt. Subscription-owned IDs are not constrained by
 * the offline catalog.
 */

import { z } from "zod";

import {
  ClaudeSdkDiscoveredModelSchema,
  discoverClaudeSdkModels,
} from "../../agent/claude-sdk/models.js";
import { getConfigReadOnly } from "../../config/loader.js";
import {
  localeFromAcceptLanguage,
  MESSAGE_KEYS,
  type SupportedLocale,
  t,
} from "../../i18n/index.js";
import { getDb } from "../../persistence/db-connection.js";
import { CHATGPT_SUBSCRIPTION_CONNECTION_NAME } from "../../providers/inference/auth.js";
import { getConnection } from "../../providers/inference/connections.js";
import { resolveAuth } from "../../providers/inference/resolve-auth.js";
import { PROVIDER_CATALOG } from "../../providers/model-catalog.js";
import {
  ChatgptDiscoveredModelSchema,
  discoverChatgptModels,
} from "../../providers/openai/codex-model-discovery.js";
import { getSecureKeyResultAsync } from "../../security/secure-keys.js";
import { getSandboxWorkingDir } from "../../util/platform.js";
import { ACTOR_PRINCIPALS } from "../auth/route-policy.js";
import { BadRequestError, FailedDependencyError } from "./errors.js";
import type { RouteDefinition, RouteHandlerArgs } from "./types.js";

const catalogModelSchema = z
  .object({
    provider: z.string(),
    id: z.string(),
    displayName: z.string(),
    contextWindowTokens: z.number().optional(),
    maxOutputTokens: z.number().optional(),
    supportsThinking: z.boolean().optional(),
    supportsVision: z.boolean().optional(),
    supportsToolUse: z.boolean().optional(),
    /** When set, the model is only visible while the named flag is enabled. */
    featureFlag: z.string().optional(),
  })
  .meta({ id: "CatalogModel" });

function handleListModels({ queryParams = {} }: RouteHandlerArgs) {
  const providerFilter = queryParams.provider?.trim();
  if (providerFilter) {
    const known = PROVIDER_CATALOG.some((p) => p.id === providerFilter);
    if (!known) {
      throw new BadRequestError(
        `Unknown provider "${providerFilter}". Known providers: ${PROVIDER_CATALOG.map(
          (p) => p.id,
        ).join(", ")}.`,
      );
    }
  }

  const models = PROVIDER_CATALOG.filter(
    (entry) => !providerFilter || entry.id === providerFilter,
  ).flatMap((entry) =>
    entry.models.map((model) => ({
      provider: entry.id,
      id: model.id,
      displayName: model.displayName,
      ...(model.contextWindowTokens !== undefined
        ? { contextWindowTokens: model.contextWindowTokens }
        : {}),
      ...(model.maxOutputTokens !== undefined
        ? { maxOutputTokens: model.maxOutputTokens }
        : {}),
      ...(model.supportsThinking !== undefined
        ? { supportsThinking: model.supportsThinking }
        : {}),
      ...(model.supportsVision !== undefined
        ? { supportsVision: model.supportsVision }
        : {}),
      ...(model.supportsToolUse !== undefined
        ? { supportsToolUse: model.supportsToolUse }
        : {}),
      ...(model.featureFlag !== undefined
        ? { featureFlag: model.featureFlag }
        : {}),
    })),
  );

  return { models };
}

const discoverModelsRequestSchema = z.object({
  provider: z.literal("claude-agent-sdk"),
  refresh: z.boolean().optional(),
});

async function handleDiscoverModels({ body }: RouteHandlerArgs) {
  const request = discoverModelsRequestSchema.safeParse(body);
  if (!request.success) {
    throw new BadRequestError(
      "Model discovery requires provider claude-agent-sdk and an optional boolean refresh.",
    );
  }
  const executablePath =
    getConfigReadOnly().llm.claudeAgentSdk?.executablePath ??
    Bun.which("claude");
  if (!executablePath) {
    throw new FailedDependencyError(
      "Install Claude Code and sign in on the computer running this assistant to discover Claude subscription models.",
      { reason: "invalid_executable" },
    );
  }
  const result = await discoverClaudeSdkModels({
    executablePath,
    cwd: getSandboxWorkingDir(),
    refresh: request.data.refresh,
  });
  if (!result.ok) {
    throw new FailedDependencyError(result.message, { reason: result.reason });
  }
  return { models: result.models, fetchedAt: result.fetchedAt };
}

const discoverChatgptModelsRequestSchema = z.object({
  refresh: z.boolean().optional(),
});

/**
 * The subscription access token, or null when the user is not signed in.
 * Throws when the credential store cannot be reached, because a token read
 * during an outage comes back empty without meaning the user signed out.
 */
async function chatgptAccessToken(): Promise<string | null> {
  const connection = getConnection(
    getDb(),
    CHATGPT_SUBSCRIPTION_CONNECTION_NAME,
  );
  if (connection?.auth.type !== "oauth_subscription") {
    return null;
  }
  const auth = await resolveAuth(connection.auth, connection.provider);
  if (auth.ok && auth.resolved.kind === "header") {
    const header = auth.resolved.headers.Authorization;
    if (header?.startsWith("Bearer ")) {
      return header.slice("Bearer ".length);
    }
  }
  const stored = await getSecureKeyResultAsync(connection.auth.credential);
  if (stored.unreachable) {
    throw new Error("Credential store unreachable");
  }
  return null;
}

function chatgptDiscoveryError(
  reason: "sign_in_required" | "discovery_failed",
  locale: SupportedLocale,
  credentialsUnavailable = false,
): FailedDependencyError {
  const key =
    reason === "sign_in_required"
      ? MESSAGE_KEYS.CHATGPT_MODELS_SIGN_IN_REQUIRED
      : credentialsUnavailable
        ? MESSAGE_KEYS.CHATGPT_MODELS_CREDENTIALS_UNAVAILABLE
        : MESSAGE_KEYS.CHATGPT_MODELS_DISCOVERY_FAILED;
  return new FailedDependencyError(t(key, locale), { reason });
}

async function handleDiscoverChatgptModels({
  body,
  headers,
}: RouteHandlerArgs) {
  const request = discoverChatgptModelsRequestSchema.safeParse(body ?? {});
  if (!request.success) {
    throw new BadRequestError(
      "ChatGPT model discovery accepts an optional boolean refresh.",
    );
  }
  const locale = localeFromAcceptLanguage(headers?.["accept-language"]);
  const token = await chatgptAccessToken().catch(() => undefined);
  if (token === undefined) {
    throw chatgptDiscoveryError("discovery_failed", locale, true);
  }
  if (token === null) {
    throw chatgptDiscoveryError("sign_in_required", locale);
  }
  const result = await discoverChatgptModels(token, request.data.refresh);
  if (!result.ok) {
    throw chatgptDiscoveryError(result.reason, locale);
  }
  return { models: result.models, fetchedAt: result.fetchedAt };
}

export const ROUTES: RouteDefinition[] = [
  {
    operationId: "inference_models_discover_chatgpt",
    endpoint: "inference/models/discover-chatgpt",
    method: "POST",
    policy: {
      requiredScopes: ["settings.write"],
      allowedPrincipalTypes: ACTOR_PRINCIPALS,
    },
    summary: "Discover ChatGPT subscription models",
    description:
      "Read the models the signed-in ChatGPT subscription offers, as listed for the latest Codex release, without sending a generation prompt. Refresh bypasses the short-lived cache. Availability is checked by OpenAI when a model is used.",
    tags: ["inference"],
    requestBody: discoverChatgptModelsRequestSchema,
    responseBody: z.object({
      models: z.array(ChatgptDiscoveredModelSchema),
      fetchedAt: z.string(),
    }),
    additionalResponses: {
      "400": { description: "Invalid discovery request" },
      "424": {
        description: "ChatGPT sign-in or model discovery failed",
      },
    },
    handler: handleDiscoverChatgptModels,
  },
  {
    operationId: "inference_models_discover",
    endpoint: "inference/models/discover",
    method: "POST",
    policy: {
      requiredScopes: ["settings.write"],
      allowedPrincipalTypes: ACTOR_PRINCIPALS,
    },
    summary: "Discover Claude subscription models",
    description:
      "Initialize the installed Claude Agent SDK to read its supported model choices without sending a generation prompt. Refresh bypasses cached metadata; concurrent requests share initialization. Ordinary requests may reuse a short-lived result. Availability and quotas are checked by Claude when a model is used.",
    tags: ["inference"],
    requestBody: discoverModelsRequestSchema,
    responseBody: z.object({
      models: z.array(ClaudeSdkDiscoveredModelSchema),
      fetchedAt: z.string(),
    }),
    additionalResponses: {
      "400": { description: "Invalid discovery request" },
      "424": {
        description: "Claude setup, authentication, or model discovery failed",
      },
    },
    handler: handleDiscoverModels,
  },
  {
    operationId: "inference_models_list",
    endpoint: "inference/models",
    method: "GET",
    policy: {
      requiredScopes: ["settings.read"],
      allowedPrincipalTypes: ACTOR_PRINCIPALS,
    },
    summary: "List inference catalog models",
    description:
      "Return every model in the code-owned provider catalog, each tagged with its provider. Optionally filter by provider with ?provider=<id>.",
    tags: ["inference"],
    queryParams: [
      {
        name: "provider",
        schema: { type: "string" },
        description: `Filter by provider id. One of: ${PROVIDER_CATALOG.map(
          (p) => p.id,
        ).join(", ")}`,
      },
    ],
    responseBody: z.object({ models: z.array(catalogModelSchema) }),
    additionalResponses: { "400": { description: "Unknown provider filter" } },
    handler: handleListModels,
  },
];

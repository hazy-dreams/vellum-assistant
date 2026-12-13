/**
 * Tests for the inference model-catalog route handler.
 *
 *   GET /v1/inference/models  — list all catalog models, optional ?provider=
 *   POST discovery routes for the Claude and ChatGPT subscriptions.
 */

import { beforeEach, describe, expect, mock, test } from "bun:test";

import { z } from "zod";
const discovery = mock(
  async (_options: unknown): Promise<Record<string, unknown>> => ({
    ok: true,
    models: [
      {
        provider: "claude-agent-sdk",
        id: "new-model",
        displayName: "New Model",
        description: "SDK choice",
        supportsEffort: true,
        supportedEffortLevels: ["high"],
      },
    ],
    fetchedAt: "2026-10-11T00:00:00.000Z",
  }),
);
mock.module("../../../agent/claude-sdk/models.js", () => ({
  ClaudeSdkDiscoveredModelSchema: z.object({ id: z.string() }),
  discoverClaudeSdkModels: discovery,
}));
mock.module("../../../config/loader.js", () => ({
  getConfigReadOnly: () => ({
    llm: { claudeAgentSdk: { executablePath: "/test/claude" } },
  }),
}));
mock.module("../../../util/platform.js", () => ({
  getSandboxWorkingDir: () => "/test/workspace",
}));
mock.module("../../../config/env.js", () => ({
  isHttpAuthDisabled: () => false,
}));

type TestConnection = { provider: string; auth: Record<string, unknown> };
let chatgptConnection: TestConnection | null = null;
const resolveAuth = mock(
  async (): Promise<Record<string, unknown>> => ({
    ok: true,
    resolved: {
      kind: "header",
      headers: { Authorization: "Bearer test-access-token" },
    },
  }),
);
const chatgptDiscovery = mock(
  async (
    _token: string,
    _refresh?: boolean,
  ): Promise<Record<string, unknown>> => ({
    ok: true,
    models: [{ provider: "chatgpt", id: "gpt-new", displayName: "GPT New" }],
    fetchedAt: "2026-12-13T00:00:00.000Z",
  }),
);
mock.module("../../../persistence/db-connection.js", () => ({
  getDb: () => ({}),
}));
const actualConnections =
  await import("../../../providers/inference/connections.js");
mock.module("../../../providers/inference/connections.js", () => ({
  ...actualConnections,
  getConnection: (_db: unknown, name: string) =>
    name === "chatgpt-subscription" ? chatgptConnection : null,
}));
const actualResolveAuth =
  await import("../../../providers/inference/resolve-auth.js");
const realResolveAuth =
  actualResolveAuth.resolveAuth as unknown as () => Promise<
    Record<string, unknown>
  >;
mock.module("../../../providers/inference/resolve-auth.js", () => ({
  ...actualResolveAuth,
  resolveAuth,
}));
let credentialStoreUnreachable = false;
const actualSecureKeys = await import("../../../security/secure-keys.js");
mock.module("../../../security/secure-keys.js", () => ({
  ...actualSecureKeys,
  getSecureKeyResultAsync: async () => ({
    value: undefined,
    unreachable: credentialStoreUnreachable,
  }),
  getSecureKeyAsync: async () => undefined,
}));
mock.module("../../../providers/openai/codex-model-discovery.js", () => ({
  ChatgptDiscoveredModelSchema: z.object({ id: z.string() }),
  discoverChatgptModels: chatgptDiscovery,
}));
beforeEach(() => {
  discovery.mockClear();
  resolveAuth.mockClear();
  chatgptDiscovery.mockClear();
  credentialStoreUnreachable = false;
  chatgptConnection = {
    provider: "chatgpt",
    auth: {
      type: "oauth_subscription",
      credential: "credential/openai-codex/access_token",
    },
  };
});

import { PROVIDER_CATALOG } from "../../../providers/model-catalog.js";
import { enforcePolicy } from "../../auth/route-policy.js";
import type { AuthContext } from "../../auth/types.js";
import { BadRequestError } from "../errors.js";
import { ROUTES } from "../inference-models-routes.js";
import type { RouteDefinition, RouteHandlerArgs } from "../types.js";

function handler(operationId: string): RouteDefinition["handler"] {
  const route = ROUTES.find((r) => r.operationId === operationId);
  if (!route) {
    throw new Error(`Route ${operationId} not found`);
  }
  return route.handler;
}

function call(args: RouteHandlerArgs): {
  models: { provider: string; id: string }[];
} {
  return handler("inference_models_list")(args) as {
    models: { provider: string; id: string }[];
  };
}

describe("GET inference/models", () => {
  test("lists every catalog model tagged with its provider", () => {
    const { models } = call({});
    const expected = PROVIDER_CATALOG.reduce(
      (sum, p) => sum + p.models.length,
      0,
    );
    expect(models.length).toBe(expected);
    expect(models.every((m) => typeof m.provider === "string")).toBe(true);
    expect(models.every((m) => typeof m.id === "string")).toBe(true);
  });

  test("filters by provider", () => {
    const provider = PROVIDER_CATALOG[0]!.id;
    const { models } = call({ queryParams: { provider } });
    expect(models.length).toBe(PROVIDER_CATALOG[0]!.models.length);
    expect(models.every((m) => m.provider === provider)).toBe(true);
  });

  test("400s on an unknown provider filter", () => {
    expect(() => call({ queryParams: { provider: "not-a-provider" } })).toThrow(
      BadRequestError,
    );
  });
});

describe("POST inference/models/discover", () => {
  test("requires settings.write while offline catalog reads require settings.read", () => {
    expect(
      ROUTES.find((route) => route.operationId === "inference_models_discover")
        ?.policy?.requiredScopes,
    ).toEqual(["settings.write"]);
    expect(
      ROUTES.find((route) => route.operationId === "inference_models_list")
        ?.policy?.requiredScopes,
    ).toEqual(["settings.read"]);
  });

  test("denies read-only callers and admits settings writers", () => {
    const route = ROUTES.find(
      (route) => route.operationId === "inference_models_discover",
    )!;
    for (const principalType of ["actor", "svc_gateway"] as const) {
      const reader: AuthContext = {
        subject: "actor:self:test-principal",
        principalType,
        assistantId: "self",
        actorPrincipalId: "test-principal",
        scopeProfile: "actor_client_v1",
        scopes: new Set(["settings.read"]),
        policyEpoch: 0,
      };
      expect(enforcePolicy(route.endpoint, route.policy, reader)?.status).toBe(
        403,
      );
      expect(
        enforcePolicy(route.endpoint, route.policy, {
          ...reader,
          scopes: new Set(["settings.write"]),
        }),
      ).toBeNull();
    }
    expect(discovery).not.toHaveBeenCalled();
  });

  test("forwards runtime configuration and explicit refresh and returns SDK metadata", async () => {
    const result = await handler("inference_models_discover")({
      body: { provider: "claude-agent-sdk", refresh: true },
    });
    expect(discovery).toHaveBeenCalledWith({
      executablePath: "/test/claude",
      cwd: "/test/workspace",
      refresh: true,
    });
    expect(result).toMatchObject({
      models: [{ id: "new-model", supportedEffortLevels: ["high"] }],
      fetchedAt: "2026-10-11T00:00:00.000Z",
    });
  });
  test("ordinary catalog reads never invoke SDK discovery", () => {
    call({});
    call({ queryParams: { provider: "claude-agent-sdk" } });
    call({ queryParams: { provider: "anthropic" } });
    expect(discovery).not.toHaveBeenCalled();
  });
  test("rejects unsupported providers and malformed refresh without discovery", async () => {
    for (const body of [
      { provider: "anthropic" },
      { provider: "claude-agent-sdk", refresh: "yes" },
      {},
    ]) {
      await expect(
        handler("inference_models_discover")({ body }),
      ).rejects.toBeInstanceOf(BadRequestError);
    }
    expect(discovery).not.toHaveBeenCalled();
  });
  test("surfaces setup and initialization failures instead of returning static aliases", async () => {
    discovery.mockResolvedValueOnce({
      ok: false,
      reason: "subscription_required",
      message: "Sign in to Claude Code.",
    });
    await expect(
      handler("inference_models_discover")({
        body: { provider: "claude-agent-sdk" },
      }),
    ).rejects.toMatchObject({
      statusCode: 424,
      message: "Sign in to Claude Code.",
      details: { reason: "subscription_required" },
    });
  });
});

describe("POST inference/models/discover-chatgpt", () => {
  const discoverChatgpt = (body?: Record<string, unknown>) =>
    handler("inference_models_discover_chatgpt")({ body });

  test("requires settings.write", () => {
    expect(
      ROUTES.find(
        (route) => route.operationId === "inference_models_discover_chatgpt",
      )?.policy?.requiredScopes,
    ).toEqual(["settings.write"]);
  });

  test("lists models with the subscription token and forwards refresh", async () => {
    const result = await discoverChatgpt({ refresh: true });
    expect(chatgptDiscovery).toHaveBeenCalledWith("test-access-token", true);
    expect(result).toEqual({
      models: [{ provider: "chatgpt", id: "gpt-new", displayName: "GPT New" }],
      fetchedAt: "2026-12-13T00:00:00.000Z",
    });
  });

  test("accepts the pre-identity row shape stored as provider openai", async () => {
    chatgptConnection = { ...chatgptConnection!, provider: "openai" };
    await discoverChatgpt();
    expect(chatgptDiscovery).toHaveBeenCalledWith(
      "test-access-token",
      undefined,
    );
  });

  test("asks for sign-in when the subscription row is missing or not a subscription", async () => {
    for (const connection of [
      null,
      { provider: "chatgpt", auth: { type: "api_key", credential: "k" } },
    ]) {
      chatgptConnection = connection;
      await expect(discoverChatgpt()).rejects.toMatchObject({
        statusCode: 424,
        details: { reason: "sign_in_required" },
      });
    }
    resolveAuth.mockResolvedValueOnce({
      ok: false,
      error: { code: "credential_not_found" },
    });
    chatgptConnection = {
      provider: "chatgpt",
      auth: { type: "oauth_subscription", credential: "c/access_token" },
    };
    await expect(discoverChatgpt()).rejects.toMatchObject({
      details: { reason: "sign_in_required" },
    });
    expect(chatgptDiscovery).not.toHaveBeenCalled();
  });

  test("reports a credential store outage as a retryable failure, not sign-out", async () => {
    resolveAuth.mockRejectedValueOnce(new Error("store unavailable"));
    await expect(discoverChatgpt()).rejects.toMatchObject({
      statusCode: 424,
      details: { reason: "discovery_failed" },
    });
  });

  test("an unreachable credential store on the real token path is retryable, not sign-out", async () => {
    resolveAuth.mockImplementationOnce(realResolveAuth);
    credentialStoreUnreachable = true;
    await expect(discoverChatgpt()).rejects.toMatchObject({
      statusCode: 424,
      message: "ChatGPT sign-in is temporarily unavailable. Try again.",
      details: { reason: "discovery_failed" },
    });

    resolveAuth.mockImplementationOnce(realResolveAuth);
    credentialStoreUnreachable = false;
    await expect(discoverChatgpt()).rejects.toMatchObject({
      details: { reason: "sign_in_required" },
    });
    expect(chatgptDiscovery).not.toHaveBeenCalled();
  });

  test("resolves failure messages in the caller's locale", async () => {
    chatgptDiscovery.mockResolvedValueOnce({
      ok: false,
      reason: "discovery_failed",
    });
    await expect(
      handler("inference_models_discover_chatgpt")({
        body: {},
        headers: { "accept-language": "es-MX,es;q=0.9" },
      }),
    ).rejects.toMatchObject({
      message:
        "No se pudo cargar la lista de modelos de ChatGPT. Inténtalo de nuevo.",
      details: { reason: "discovery_failed" },
    });
  });

  test("maps upstream failures without leaking upstream detail", async () => {
    chatgptDiscovery.mockResolvedValueOnce({
      ok: false,
      reason: "discovery_failed",
    });
    await expect(discoverChatgpt()).rejects.toMatchObject({
      statusCode: 424,
      message: "Could not load the ChatGPT model list. Try again.",
    });
  });

  test("rejects a malformed refresh without reading credentials", async () => {
    await expect(discoverChatgpt({ refresh: "yes" })).rejects.toBeInstanceOf(
      BadRequestError,
    );
    expect(resolveAuth).not.toHaveBeenCalled();
  });

  test("rejects a malformed refresh in the caller's locale", async () => {
    await expect(
      handler("inference_models_discover_chatgpt")({
        body: { refresh: "yes" },
        headers: { "accept-language": "es-MX,es;q=0.9" },
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      message:
        "La búsqueda de modelos de ChatGPT solo acepta un valor booleano opcional en refresh.",
    });
    await expect(discoverChatgpt({ refresh: "yes" })).rejects.toMatchObject({
      message: "ChatGPT model discovery accepts an optional boolean refresh.",
    });
  });
});

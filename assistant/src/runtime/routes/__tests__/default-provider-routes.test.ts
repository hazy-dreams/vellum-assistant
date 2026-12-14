/**
 * Tests for the default-provider route handlers.
 *
 * Covers:
 *   GET /v1/config/llm/default-provider — availability per provider kind,
 *     connection/credential states, CES-unreachable vs missing-credential
 *   PUT /v1/config/llm/default-provider — strict validation, persistence
 */

import { beforeEach, describe, expect, mock, test } from "bun:test";

// ── Module mocks (must come before imports) ──────────────────────────────────

let managedProxyEnabled = false;
let managedProxyBaseUrl = "https://platform.example";
mock.module("../../../providers/platform-proxy/context.js", () => ({
  resolveManagedProxyContext: async () => ({
    enabled: managedProxyEnabled,
    platformBaseUrl: managedProxyBaseUrl,
    assistantApiKey: managedProxyEnabled ? "key" : "",
  }),
}));

let secureKeyResults: Record<
  string,
  { value: string | undefined; unreachable: boolean }
> = {};
mock.module("../../../security/secure-keys.js", () => ({
  getSecureKeyResultAsync: async (account: string) =>
    secureKeyResults[account] ?? { value: undefined, unreachable: false },
}));

// ── Real imports (after mocks) ────────────────────────────────────────────────

import { setConfig } from "../../../__tests__/helpers/set-config.js";
import { loadRawConfig } from "../../../config/loader.js";
import { getDb } from "../../../persistence/db-connection.js";
import { initializeDb } from "../../../persistence/db-init.js";
import { providerConnections } from "../../../persistence/schema/inference.js";
import { ROUTES } from "../default-provider-routes.js";
import { BadRequestError } from "../errors.js";
import type { RouteDefinition, RouteHandlerArgs } from "../types.js";

/** Read `llm.defaultProvider` back from the real workspace config file. */
function persistedDefaultProvider(): unknown {
  const llm = loadRawConfig().llm as Record<string, unknown> | undefined;
  return llm?.defaultProvider;
}

// ── DB bootstrap ──────────────────────────────────────────────────────────────

await initializeDb();

// ── Helpers ───────────────────────────────────────────────────────────────────

function findRoute(operationId: string): RouteDefinition {
  const route = ROUTES.find((r) => r.operationId === operationId);
  if (!route) {
    throw new Error(`Route ${operationId} not found`);
  }
  return route;
}

async function get(): Promise<Record<string, unknown>> {
  return (await findRoute("llm_default_provider_get").handler({})) as Record<
    string,
    unknown
  >;
}

async function put(body: RouteHandlerArgs["body"]): Promise<unknown> {
  return await findRoute("llm_default_provider_put").handler({ body });
}

function availability(result: Record<string, unknown>): {
  status: string;
  message?: string;
} {
  return result.availability as { status: string; message?: string };
}

function seedConnection(opts: {
  name: string;
  provider: string;
  auth: object;
}): void {
  const now = Date.now();
  getDb()
    .insert(providerConnections)
    .values({
      name: opts.name,
      provider: opts.provider,
      auth: JSON.stringify(opts.auth),
      createdAt: now,
      updatedAt: now,
    })
    .run();
}

// ── Setup ─────────────────────────────────────────────────────────────────────

beforeEach(() => {
  getDb().delete(providerConnections).run();
  setConfig("llm", {});
  managedProxyEnabled = false;
  managedProxyBaseUrl = "https://platform.example";
  secureKeyResults = {};
});

// ── GET ───────────────────────────────────────────────────────────────────────

describe("GET config/llm/default-provider", () => {
  test("no default configured → missing_default", async () => {
    const result = await get();
    expect(result.provider).toBeNull();
    expect(result.resolvedConnectionName).toBeNull();
    expect(availability(result).status).toBe("missing_default");
    expect(availability(result).message).toContain("default provider");
  });

  test("BYOK with stored key → ok, convention-resolved connection", async () => {
    seedConnection({
      name: "anthropic-personal",
      provider: "anthropic",
      auth: { type: "api_key", credential: "credential/anthropic/api_key" },
    });
    secureKeyResults["credential/anthropic/api_key"] = {
      value: "sk-ant",
      unreachable: false,
    };
    setConfig("llm", { defaultProvider: { provider: "anthropic" } });

    const result = await get();
    expect(result.resolvedConnectionName).toBe("anthropic-personal");
    expect(result.connectionName).toBeUndefined();
    expect(availability(result)).toEqual({ status: "ok" });
  });

  test("explicit connectionName wins over convention", async () => {
    seedConnection({
      name: "work-openai",
      provider: "openai",
      auth: { type: "api_key", credential: "credential/openai/api_key" },
    });
    secureKeyResults["credential/openai/api_key"] = {
      value: "sk-oai",
      unreachable: false,
    };
    setConfig("llm", {
      defaultProvider: { provider: "openai", connectionName: "work-openai" },
    });

    const result = await get();
    expect(result.connectionName).toBe("work-openai");
    expect(result.resolvedConnectionName).toBe("work-openai");
    expect(availability(result)).toEqual({ status: "ok" });
  });

  test("no connection row → missing_connection naming connection and provider", async () => {
    setConfig("llm", { defaultProvider: { provider: "openai" } });
    const result = await get();
    expect(availability(result).status).toBe("missing_connection");
    expect(availability(result).message).toContain('"openai-personal"');
    expect(availability(result).message).toContain('"openai"');
  });

  test("api_key connection with no stored key → missing_credential", async () => {
    seedConnection({
      name: "anthropic-personal",
      provider: "anthropic",
      auth: { type: "api_key", credential: "credential/anthropic/api_key" },
    });
    setConfig("llm", { defaultProvider: { provider: "anthropic" } });

    const result = await get();
    expect(availability(result).status).toBe("missing_credential");
    expect(availability(result).message).toContain("API key");
    expect(availability(result).message).toContain('"anthropic-personal"');
  });

  test("credential store unreachable → unknown, never missing_credential", async () => {
    seedConnection({
      name: "anthropic-personal",
      provider: "anthropic",
      auth: { type: "api_key", credential: "credential/anthropic/api_key" },
    });
    secureKeyResults["credential/anthropic/api_key"] = {
      value: undefined,
      unreachable: true,
    };
    setConfig("llm", { defaultProvider: { provider: "anthropic" } });

    const result = await get();
    expect(availability(result).status).toBe("unknown");
    expect(availability(result).message).toContain("unreachable");
  });

  test("none-auth connection on a keyed provider → unsupported_auth", async () => {
    seedConnection({
      name: "openai-personal",
      provider: "openai",
      auth: { type: "none" },
    });
    setConfig("llm", { defaultProvider: { provider: "openai" } });

    const result = await get();
    expect(availability(result).status).toBe("unsupported_auth");
    expect(availability(result).message).toContain("API key");
  });

  test("explicit connectionName for a different provider → provider_mismatch even with credentials", async () => {
    seedConnection({
      name: "anthropic-personal",
      provider: "anthropic",
      auth: { type: "api_key", credential: "credential/anthropic/api_key" },
    });
    secureKeyResults["credential/anthropic/api_key"] = {
      value: "sk-ant",
      unreachable: false,
    };
    setConfig("llm", {
      defaultProvider: {
        provider: "openai",
        connectionName: "anthropic-personal",
      },
    });

    const result = await get();
    expect(availability(result).status).toBe("provider_mismatch");
    expect(availability(result).message).toContain('"anthropic"');
    expect(availability(result).message).toContain('"openai"');
  });

  test("service_account connection with invalid credential → missing_credential", async () => {
    seedConnection({
      name: "gemini-personal",
      provider: "gemini",
      auth: { type: "service_account", credential: "credential/gemini/sa" },
    });
    secureKeyResults["credential/gemini/sa"] = {
      value: "{}",
      unreachable: false,
    };
    setConfig("llm", { defaultProvider: { provider: "gemini" } });

    const result = await get();
    expect(availability(result).status).toBe("missing_credential");
    expect(availability(result).message).toContain("service-account");
  });
});

// ── PUT ───────────────────────────────────────────────────────────────────────

describe("PUT config/llm/default-provider", () => {
  test("valid body persists and returns fresh status", async () => {
    seedConnection({
      name: "openai-personal",
      provider: "openai",
      auth: { type: "api_key", credential: "credential/openai/api_key" },
    });
    secureKeyResults["credential/openai/api_key"] = {
      value: "sk-oai",
      unreachable: false,
    };

    const result = (await put({ provider: "openai" })) as Record<
      string,
      unknown
    >;

    expect(persistedDefaultProvider()).toEqual({ provider: "openai" });
    expect(result.provider).toBe("openai");
    expect(availability(result)).toEqual({ status: "ok" });
  });

  test("chatgpt persists and resolves the canonical subscription row", async () => {
    seedConnection({
      name: "chatgpt-subscription",
      provider: "chatgpt",
      auth: {
        type: "oauth_subscription",
        credential: "credential/chatgpt/access_token",
      },
    });
    secureKeyResults["credential/chatgpt/access_token"] = {
      value: "token",
      unreachable: false,
    };

    const result = (await put({ provider: "chatgpt" })) as Record<
      string,
      unknown
    >;

    expect(persistedDefaultProvider()).toEqual({ provider: "chatgpt" });
    expect(result.provider).toBe("chatgpt");
    expect(result.resolvedConnectionName).toBe("chatgpt-subscription");
    expect(availability(result)).toEqual({ status: "ok" });
  });

  test("persists an explicit connectionName", async () => {
    await put({ provider: "openai", connectionName: "work-openai" });
    expect(persistedDefaultProvider()).toEqual({
      provider: "openai",
      connectionName: "work-openai",
    });
  });

  test("dangling connection is accepted and reported via availability", async () => {
    const result = (await put({ provider: "gemini" })) as Record<
      string,
      unknown
    >;
    expect(persistedDefaultProvider()).toEqual({ provider: "gemini" });
    expect(availability(result).status).toBe("missing_connection");
  });

  test("the canonical pin on a routing identity is accepted", async () => {
    seedConnection({
      name: "chatgpt-subscription",
      provider: "chatgpt",
      auth: {
        type: "oauth_subscription",
        credential: "credential/chatgpt/access_token",
      },
    });
    secureKeyResults["credential/chatgpt/access_token"] = {
      value: "token",
      unreachable: false,
    };

    const result = (await put({
      provider: "chatgpt",
      connectionName: "chatgpt-subscription",
    })) as Record<string, unknown>;

    expect(result.resolvedConnectionName).toBe("chatgpt-subscription");
    expect(availability(result)).toEqual({ status: "ok" });
  });

  test("invalid provider → 400 naming the allowed providers", async () => {
    const err = await put({ provider: "not-a-provider" }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as BadRequestError).message).toContain("anthropic");
    expect(persistedDefaultProvider()).toBeUndefined();
  });

  test("unknown keys are stripped from the persisted value", async () => {
    await put({ provider: "anthropic", extra: "nope" });
    expect(persistedDefaultProvider()).toEqual({ provider: "anthropic" });
  });
});

// ── Route policy ──────────────────────────────────────────────────────────────

describe("route policy", () => {
  test("GET requires settings.read; PUT requires settings.write", () => {
    expect(
      findRoute("llm_default_provider_get").policy?.requiredScopes,
    ).toEqual(["settings.read"]);
    expect(
      findRoute("llm_default_provider_put").policy?.requiredScopes,
    ).toEqual(["settings.write"]);
  });
});

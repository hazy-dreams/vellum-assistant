import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

let connectionsByName: Record<string, unknown> = {};
let secureKeys: Record<string, string | undefined> = {};
let cesUnreachable = false;
let platformLoggedIn = false;

mock.module("../../persistence/db-connection.js", () => ({
  getDb: () => ({}),
}));

mock.module("../inference/connections.js", () => ({
  getConnection: (_db: unknown, name: string) =>
    connectionsByName[name] ?? null,
  listConnections: () => [],
}));

mock.module("../provider-availability.js", () => ({
  checkCredentialPresence: async (account: string) =>
    cesUnreachable
      ? "indeterminate"
      : secureKeys[account] != null
        ? "present"
        : "absent",
}));

mock.module("../platform-proxy/context.js", () => ({
  hasManagedProxyPrereqs: async () => platformLoggedIn,
  resolveManagedProxyContext: async () => ({
    enabled: platformLoggedIn,
    // Base URL configured: an unauthenticated result must come from the
    // credential probe, so CES outages stay distinguishable.
    platformBaseUrl: "https://platform",
    assistantApiKey: platformLoggedIn ? "key" : "",
  }),
}));

import {
  ConnectionResolutionError,
  preflightResolvedConfig,
} from "../connection-resolution.js";

const resolved = (overrides: Partial<Record<string, string>> = {}) => ({
  provider: "anthropic",
  provider_connection: "anthropic-personal",
  model: "claude-opus-4-8",
  ...overrides,
});

async function preflightError(
  config: ReturnType<typeof resolved>,
): Promise<ConnectionResolutionError | undefined> {
  try {
    await preflightResolvedConfig(config, { profileName: "custom-fast" });
    return undefined;
  } catch (err) {
    expect(err).toBeInstanceOf(ConnectionResolutionError);
    return err as ConnectionResolutionError;
  }
}

beforeEach(() => {
  secureKeys = {};
  connectionsByName = {
    "anthropic-personal": {
      name: "anthropic-personal",
      provider: "anthropic",
      auth: {
        type: "api_key",
        credential: "credential/anthropic/api_key",
      },
    },
  };
  secureKeys = { "credential/anthropic/api_key": "sk-ant" };
  cesUnreachable = false;
  platformLoggedIn = false;
  delete process.env.IS_PLATFORM;
});

afterEach(() => {
  delete process.env.IS_PLATFORM;
});

describe("preflightResolvedConfig", () => {
  test("healthy config passes silently", async () => {
    expect(await preflightError(resolved())).toBeUndefined();
  });

  test("no provider_connection on the config is not the preflight's concern", async () => {
    await preflightResolvedConfig(
      { provider: "anthropic", model: "claude-opus-4-8" },
      {},
    );
  });

  test("deleted connection throws not_found naming profile and model", async () => {
    connectionsByName = {};
    const err = await preflightError(resolved());
    expect(err?.reason).toBe("not_found");
    expect(err?.profileName).toBe("custom-fast");
    expect(err?.model).toBe("claude-opus-4-8");
    expect(err?.message).toContain("anthropic-personal");
  });

  test("missing credential throws missing_credential", async () => {
    secureKeys = {};
    const err = await preflightError(resolved());
    expect(err?.reason).toBe("missing_credential");
    expect(err?.message).toContain("API key");
  });

  test("CES-unreachable passes silently — never misreported as a missing credential", async () => {
    secureKeys = {};
    cesUnreachable = true;
    expect(await preflightError(resolved())).toBeUndefined();
  });

  test("provider mismatch throws provider_mismatch", async () => {
    connectionsByName["anthropic-personal"] = {
      name: "anthropic-personal",
      provider: "openai",
      auth: { type: "api_key", credential: "credential/openai/api_key" },
    };
    const err = await preflightError(resolved());
    expect(err?.reason).toBe("provider_mismatch");
  });

  test("a vellum identity preflights through the sentinel row with the derived upstream", async () => {
    connectionsByName["vellum"] = {
      name: "vellum",
      provider: "vellum",
      auth: { type: "platform" },
    };
    platformLoggedIn = true;
    await expect(
      preflightResolvedConfig(
        resolved({ provider: "vellum", provider_connection: "" }),
        {},
      ),
    ).resolves.toBeUndefined();
  });

  test("a chatgpt identity preflights the subscription row's credential", async () => {
    connectionsByName["chatgpt-subscription"] = {
      name: "chatgpt-subscription",
      provider: "openai",
      auth: {
        type: "oauth_subscription",
        credential: "credential/chatgpt/access_token",
      },
    };
    const missing = await preflightError(
      resolved({
        provider: "chatgpt",
        provider_connection: "",
        model: "gpt-5.5",
      }),
    );
    expect(missing?.reason).toBe("missing_credential");

    secureKeys["credential/chatgpt/access_token"] = "tok";
    await expect(
      preflightResolvedConfig(
        resolved({
          provider: "chatgpt",
          provider_connection: "",
          model: "gpt-5.5",
        }),
        {},
      ),
    ).resolves.toBeUndefined();
  });

  test("an explicit connection outranks an entry-name provider, matching dispatch", async () => {
    // A healthy entry row must not mask the row the request actually uses.
    connectionsByName["anthropic-work"] = {
      name: "anthropic-work",
      provider: "anthropic",
      auth: {
        type: "api_key",
        credential: "credential/anthropic-work/api_key",
      },
    };
    secureKeys["credential/anthropic-work/api_key"] = "healthy";

    const err = await preflightError(
      resolved({
        provider: "anthropic-work",
        provider_connection: "deleted-row",
        model: "claude-opus-4-8",
      }),
    );
    expect(err?.reason).toBe("not_found");
    expect(err?.connectionName).toBe("deleted-row");
  });

  test("a chatgpt-identity subscription row preflights the same way", async () => {
    // Migration 366 stamps the row with provider "chatgpt"; preflight judges
    // its subscription credential, not a provider equality with the openai
    // upstream.
    connectionsByName["chatgpt-subscription"] = {
      name: "chatgpt-subscription",
      provider: "chatgpt",
      auth: {
        type: "oauth_subscription",
        credential: "credential/chatgpt/access_token",
      },
    };
    const missing = await preflightError(
      resolved({
        provider: "chatgpt",
        provider_connection: "",
        model: "gpt-5.5",
      }),
    );
    expect(missing?.reason).toBe("missing_credential");

    secureKeys["credential/chatgpt/access_token"] = "tok";
    await expect(
      preflightResolvedConfig(
        resolved({
          provider: "chatgpt",
          provider_connection: "",
          model: "gpt-5.5",
        }),
        {},
      ),
    ).resolves.toBeUndefined();
  });

  test("a chatgpt identity with no subscription row throws not_found", async () => {
    const err = await preflightError(
      resolved({
        provider: "chatgpt",
        provider_connection: "",
        model: "gpt-5.5",
      }),
    );
    expect(err?.reason).toBe("not_found");
  });

  test("a chatgpt identity with an encoded model throws model_incompatible", async () => {
    const err = await preflightError(
      resolved({
        provider: "chatgpt",
        provider_connection: "",
        model: "openai/gpt-5",
      }),
    );
    expect(err?.reason).toBe("model_incompatible");
  });

  test("the vellum managed connection rejects non-managed-routable providers", async () => {
    connectionsByName = {
      vellum: {
        name: "vellum",
        provider: "vellum",
        auth: { type: "platform" },
      },
    };
    platformLoggedIn = true;
    const err = await preflightError(
      resolved({ provider: "openrouter", provider_connection: "vellum" }),
    );
    expect(err?.reason).toBe("provider_mismatch");
  });

  test("a credential-store outage on platform auth passes silently — never reported as logout", async () => {
    connectionsByName["anthropic-personal"] = {
      name: "anthropic-personal",
      provider: "anthropic",
      auth: { type: "platform" },
    };
    cesUnreachable = true;
    expect(await preflightError(resolved())).toBeUndefined();
  });

  test("keyless and unknown auth types pass through to dispatch", async () => {
    connectionsByName["anthropic-personal"] = {
      name: "anthropic-personal",
      provider: "anthropic",
      auth: { type: "none" },
    };
    expect(await preflightError(resolved())).toBeUndefined();
  });
});

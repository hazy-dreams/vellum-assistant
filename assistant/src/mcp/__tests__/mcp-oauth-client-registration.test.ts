/**
 * Reuse and invalidation of the stored dynamic client registration.
 *
 * Dynamic registration writes a record on the authorization server, so
 * registering per attempt leaves records behind that nobody cleans up. The
 * stored registration is therefore reused, and only withheld when it
 * provably no longer applies. Both halves matter: reusing one bound to a
 * stale redirect URI produces authorization requests the server rejects,
 * and re-registering unnecessarily is the accumulation this exists to stop.
 */

import { beforeEach, describe, expect, mock, test } from "bun:test";

import { auth } from "@modelcontextprotocol/client";

const CALLBACK_URL =
  "https://platform.example/v1/gateway/callbacks/abc/webhooks/oauth/callback/";
const PUBLIC_BASE_URL = "https://velay.example/assistant-123";
const DIRECT_CALLBACK_URL = `${PUBLIC_BASE_URL}/webhooks/oauth/callback`;
const CLIENT_METADATA_URL = `${PUBLIC_BASE_URL}/oauth/client-metadata.json`;

let resolvedCallbackUrl = CALLBACK_URL;
let publicBaseUrl: string | undefined = PUBLIC_BASE_URL;

mock.module("../../inbound/platform-callback-registration.js", () => ({
  resolveCallbackUrl: async () => resolvedCallbackUrl,
}));

mock.module("../../inbound/public-ingress-urls.js", () => ({
  getOAuthCallbackUrl: () => `${publicBaseUrl}/webhooks/oauth/callback`,
  getMcpOAuthClientMetadataUrl: () =>
    `${publicBaseUrl}/oauth/client-metadata.json`,
}));

mock.module("../../config/loader.js", () => ({
  loadConfig: () => ({ ingress: { publicBaseUrl } }),
}));

/** In-memory stand-in for the credential store. */
const store = new Map<string, string>();

mock.module("../../security/secure-keys.js", () => ({
  getSecureKeyAsync: async (k: string) => store.get(k) ?? null,
  setSecureKeyAsync: async (k: string, v: string) => {
    store.set(k, v);
    return true;
  },
  deleteSecureKeyAsync: async (k: string) =>
    store.delete(k) ? "deleted" : "not-found",
}));

mock.module("../../daemon/identity-helpers.js", () => ({
  getAssistantName: () => "Jarvis",
}));

mock.module("../../config/env.js", () => ({
  getPlatformAssistantId: () => "019d6d4f-6dbd-779f-91d3-cb273b9429a5",
}));

const { McpOAuthProvider, deleteMcpOAuthCredentials } =
  await import("../mcp-oauth-provider.js");
const { pluginMcpOAuthCredentialTarget } =
  await import("../credential-target.js");

const REGISTRATION = { client_id: "generated-client-id" };

function newProvider() {
  return new McpOAuthProvider(
    "unabyss",
    "https://mcp.unabyss.com",
    /* interactive */ false,
  );
}

/** Seed discovery state the way the SDK would after running discovery. */
async function seedDiscovery(
  provider: InstanceType<typeof McpOAuthProvider>,
  issuer: string,
  clientMetadataDocumentSupported?: boolean,
): Promise<void> {
  await provider.saveDiscoveryState({
    authorizationServerUrl: issuer,
    authorizationServerMetadata: {
      issuer,
      ...(clientMetadataDocumentSupported !== undefined && {
        client_id_metadata_document_supported: clientMetadataDocumentSupported,
      }),
    },
  } as never);
}

/** Run one registration the way a completed flow would. */
async function register(issuer = "https://mcp.unabyss.com"): Promise<void> {
  const provider = newProvider();
  await provider.startCallbackServer();
  await seedDiscovery(provider, issuer);
  await provider.saveClientInformation(REGISTRATION as never);
  provider.stopCallbackServer();
}

beforeEach(() => {
  store.clear();
  resolvedCallbackUrl = CALLBACK_URL;
  publicBaseUrl = PUBLIC_BASE_URL;
});

describe("McpOAuthProvider client registration reuse", () => {
  test("a stored registration is reused on the next flow", async () => {
    await register();

    const next = newProvider();
    await next.startCallbackServer();
    await seedDiscovery(next, "https://mcp.unabyss.com");

    // Returning the stored value is what keeps the server from accruing a
    // fresh client record on every `assistant mcp auth`.
    expect(await next.clientInformation()).toEqual(REGISTRATION as never);
  });

  test("no stored registration means the SDK registers", async () => {
    const provider = newProvider();
    await provider.startCallbackServer();
    expect(await provider.clientInformation()).toBeUndefined();
  });

  test("a changed redirect URI withholds the registration", async () => {
    await register();

    // The assistant moved, so its callback URL moved with it. The stored
    // client is registered for the old one and the server would reject it.
    resolvedCallbackUrl = "https://other.example/webhooks/oauth/callback";
    const next = newProvider();
    await next.startCallbackServer();
    await seedDiscovery(next, "https://mcp.unabyss.com");

    expect(await next.clientInformation()).toBeUndefined();
  });

  test("a changed authorization server withholds the registration", async () => {
    await register("https://auth.unabyss.com");

    const next = newProvider();
    await next.startCallbackServer();
    await seedDiscovery(next, "https://different-auth.example");

    expect(await next.clientInformation()).toBeUndefined();
  });

  test("a stored metadata client is reused while the server advertises support", async () => {
    resolvedCallbackUrl = DIRECT_CALLBACK_URL;
    const first = newProvider();
    await first.startCallbackServer();
    await seedDiscovery(first, "https://mcp.unabyss.com", true);
    await first.saveClientInformation({
      client_id: CLIENT_METADATA_URL,
    } as never);

    const next = newProvider();
    await next.startCallbackServer();
    await seedDiscovery(next, "https://mcp.unabyss.com", true);

    expect(await next.clientInformation()).toEqual({
      client_id: CLIENT_METADATA_URL,
    } as never);
  });

  test("a stored metadata client falls back when the server stops advertising support", async () => {
    resolvedCallbackUrl = DIRECT_CALLBACK_URL;
    const first = newProvider();
    await first.startCallbackServer();
    await seedDiscovery(first, "https://mcp.unabyss.com", true);
    await first.saveClientInformation({
      client_id: CLIENT_METADATA_URL,
    } as never);

    const next = newProvider();
    await next.startCallbackServer();
    await seedDiscovery(next, "https://mcp.unabyss.com", false);

    expect(await next.clientInformation()).toBeUndefined();
  });

  test("a silent reconnect reuses the registration without a redirect URI", async () => {
    await register();

    // `McpClient.connect` never prepares a callback, so `_redirectUrl` is
    // unset. Treating that as a mismatch would turn every background
    // reconnect into a registration.
    const silent = newProvider();
    await seedDiscovery(silent, "https://mcp.unabyss.com");

    expect(await silent.clientInformation()).toEqual(REGISTRATION as never);
  });

  test("a registration stored before bindings existed is kept", async () => {
    // Upgrading must not invalidate every existing registration at once.
    store.set(
      "mcp:unabyss:client_info",
      JSON.stringify({ client_id: "legacy" }),
    );

    const provider = newProvider();
    await provider.startCallbackServer();
    await seedDiscovery(provider, "https://mcp.unabyss.com");

    expect(await provider.clientInformation()).toEqual({
      client_id: "legacy",
    } as never);
  });

  test("invalidating the client drops its binding too", async () => {
    await register();
    expect(store.has("mcp:unabyss:client_binding")).toBe(true);

    const provider = newProvider();
    await provider.invalidateCredentials("client");

    expect(store.has("mcp:unabyss:client_info")).toBe(false);
    // A surviving binding would let the next registration inherit the
    // previous one's issuer and redirect URI.
    expect(store.has("mcp:unabyss:client_binding")).toBe(false);
  });
});

describe("McpOAuthProvider client metadata", () => {
  test("registers under the assistant's own name", async () => {
    const provider = newProvider();
    expect(provider.clientMetadata.client_name).toEqual("Jarvis");
  });

  test("carries the assistant id as software_id", async () => {
    const provider = newProvider();
    expect(provider.clientMetadata.software_id).toEqual(
      "019d6d4f-6dbd-779f-91d3-cb273b9429a5",
    );
  });

  test("presents an anonymously fetchable logo", async () => {
    // The consent screen loads this without credentials, so it cannot be
    // the assistant's own avatar, which is served behind authentication.
    const provider = newProvider();
    expect(provider.clientMetadata.logo_uri).toEqual(
      "https://www.vellum.ai/favicon.svg",
    );
  });

  test("registers the resolved callback URL as the redirect URI", async () => {
    const provider = newProvider();
    await provider.startCallbackServer();
    expect(provider.clientMetadata.redirect_uris).toEqual([CALLBACK_URL]);
  });

  test("advertises a URL-based client id for a direct HTTPS callback", async () => {
    resolvedCallbackUrl = DIRECT_CALLBACK_URL;
    const provider = newProvider();

    await provider.startCallbackServer();

    expect(provider.clientMetadataUrl).toBe(CLIENT_METADATA_URL);
  });

  test("preserves DCR fallback for a platform-relayed callback", async () => {
    const provider = newProvider();

    await provider.startCallbackServer();

    expect(provider.clientMetadataUrl).toBeUndefined();
  });

  test("preserves DCR fallback when direct ingress is not HTTPS", async () => {
    publicBaseUrl = "http://localhost:8501/assistant-123";
    resolvedCallbackUrl = `${publicBaseUrl}/webhooks/oauth/callback`;
    const provider = newProvider();

    await provider.startCallbackServer();

    expect(provider.clientMetadataUrl).toBeUndefined();
  });
});

describe("MCP SDK URL-based client selection", () => {
  test("uses the metadata URL as client_id without calling DCR", async () => {
    resolvedCallbackUrl = DIRECT_CALLBACK_URL;
    let authorizationUrl: URL | undefined;
    const provider = new McpOAuthProvider(
      "upwork",
      "https://mcp.upwork.test/mcp",
      false,
      {
        onAuthorizationUrl: (url) => {
          authorizationUrl = new URL(url);
        },
      },
    );
    await provider.startCallbackServer();
    await provider.saveDiscoveryState({
      authorizationServerUrl: "https://www.upwork.test",
      authorizationServerMetadata: {
        issuer: "https://www.upwork.test",
        authorization_endpoint: "https://www.upwork.test/authorize",
        token_endpoint: "https://www.upwork.test/token",
        registration_endpoint: "https://www.upwork.test/register",
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        client_id_metadata_document_supported: true,
      },
    });

    const requests: Array<{ method: string; url: string }> = [];
    const fetchFn = mock(
      async (input: string | URL | Request, init?: RequestInit) => {
        requests.push({
          method: init?.method ?? "GET",
          url:
            input instanceof Request
              ? input.url
              : input instanceof URL
                ? input.toString()
                : input,
        });
        return new Response("not found", { status: 404 });
      },
    );

    await expect(
      auth(provider, {
        serverUrl: "https://mcp.upwork.test/mcp",
        fetchFn,
      }),
    ).resolves.toBe("REDIRECT");

    expect(
      requests.some(
        ({ method, url }) => method === "POST" || url.endsWith("/register"),
      ),
    ).toBe(false);
    expect(authorizationUrl?.searchParams.get("client_id")).toBe(
      CLIENT_METADATA_URL,
    );
    expect(JSON.parse(store.get("mcp:upwork:client_info") ?? "null")).toEqual({
      client_id: CLIENT_METADATA_URL,
      issuer: "https://www.upwork.test",
    });
  });
});

describe("pre-registered client", () => {
  // Shaped like Google's authorization server: no registration endpoint and
  // no client metadata documents, so a client registered ahead of time is
  // the only one the flow can use.
  const ISSUER = "https://accounts.example";
  const METADATA = {
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/auth`,
    token_endpoint: `${ISSUER}/token`,
    response_types_supported: ["code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: [
      "client_secret_post",
      "client_secret_basic",
    ],
  };
  const SERVER_URL = "https://mcp.unabyss.com";
  const PREREGISTERED = {
    client_id: "preregistered-id",
    client_secret: "preregistered-secret",
    scope: "scope.read offline_access",
    issuer: ISSUER,
  };

  function seedPreregistered(value: unknown = PREREGISTERED): void {
    store.set("mcp:unabyss:oauth_client", JSON.stringify(value));
  }

  interface Recorded {
    method: string;
    url: string;
    headers: Headers;
    body: string;
  }

  async function startFlow() {
    let authorizationUrl: URL | undefined;
    const provider = new McpOAuthProvider("unabyss", SERVER_URL, false, {
      onAuthorizationUrl: (url) => {
        authorizationUrl = new URL(url);
      },
    });
    await provider.startCallbackServer();
    await provider.saveDiscoveryState({
      authorizationServerUrl: ISSUER,
      authorizationServerMetadata: METADATA,
    });
    const requests: Recorded[] = [];
    const fetchFn = mock(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        requests.push({
          method: init?.method ?? "GET",
          url,
          headers: new Headers(init?.headers),
          body: String(init?.body ?? ""),
        });
        if (url === METADATA.token_endpoint) {
          return Response.json({
            access_token: "access-1",
            refresh_token: "refresh-1",
            token_type: "Bearer",
          });
        }
        return new Response("not found", { status: 404 });
      },
    );
    const outcome = await auth(provider, {
      serverUrl: SERVER_URL,
      scope: PREREGISTERED.scope,
      fetchFn,
    });
    return { provider, outcome, requests, fetchFn, authorizationUrl };
  }

  test("is used for authorization without registering a client", async () => {
    seedPreregistered();

    const { outcome, requests, authorizationUrl } = await startFlow();

    expect(outcome).toBe("REDIRECT");
    expect(requests.some(({ method }) => method === "POST")).toBe(false);
    expect(authorizationUrl?.searchParams.get("client_id")).toBe(
      "preregistered-id",
    );
    expect(authorizationUrl?.searchParams.get("scope")).toBe(
      "scope.read offline_access",
    );
    // Not a registration, so nothing is cached as one.
    expect(store.has("mcp:unabyss:client_info")).toBe(false);
  });

  test("is never presented to a different authorization server", async () => {
    seedPreregistered({ ...PREREGISTERED, issuer: "https://other.example" });

    await expect(startFlow()).rejects.toThrow();

    expect(store.has("mcp:unabyss:client_info")).toBe(false);
  });

  test("a record that names no authorization server is ignored", async () => {
    const { issuer: _issuer, ...unbound } = PREREGISTERED;
    seedPreregistered(unbound);
    const provider = newProvider();

    expect(await provider.preregisteredClient()).toBeUndefined();
  });

  test("authenticates the code exchange with its secret", async () => {
    seedPreregistered();
    const { provider, requests, fetchFn } = await startFlow();

    await expect(
      auth(provider, {
        serverUrl: SERVER_URL,
        authorizationCode: "code-1",
        fetchFn,
      }),
    ).resolves.toBe("AUTHORIZED");

    const exchange = requests.find(
      ({ url }) => url === METADATA.token_endpoint,
    );
    expect(exchange?.headers.get("authorization")).toBe(
      `Basic ${btoa("preregistered-id:preregistered-secret")}`,
    );
    expect(JSON.parse(store.get("mcp:unabyss:tokens") ?? "null")).toMatchObject(
      { access_token: "access-1", refresh_token: "refresh-1" },
    );
  });

  test("outlives the SDK discarding a rejected client", async () => {
    seedPreregistered();
    const provider = newProvider();

    await provider.invalidateCredentials("all");

    expect(await provider.clientInformation()).toEqual({
      client_id: "preregistered-id",
      client_secret: "preregistered-secret",
      issuer: ISSUER,
    });
  });

  test("outlives revoking the server's sign-in", async () => {
    seedPreregistered();

    await deleteMcpOAuthCredentials("unabyss");

    expect(store.has("mcp:unabyss:oauth_client")).toBe(true);
  });

  test("is never read for a plugin server", async () => {
    seedPreregistered();
    const provider = new McpOAuthProvider("unabyss", SERVER_URL, false, {
      credentialTarget: pluginMcpOAuthCredentialTarget(
        "some-plugin",
        "unabyss",
        {
          type: "streamable-http",
          url: SERVER_URL,
        },
      ),
    });

    expect(await provider.preregisteredClient()).toBeUndefined();
    expect(await provider.clientInformation()).toBeUndefined();
  });

  test("an unreadable record falls back to client selection", async () => {
    seedPreregistered({ client_id: 42 });
    const provider = newProvider();

    expect(await provider.preregisteredClient()).toBeUndefined();
    expect(await provider.clientInformation()).toBeUndefined();
  });
});

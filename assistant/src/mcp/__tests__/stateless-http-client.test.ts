import { describe, expect, test } from "bun:test";

import {
  type OAuthClientProvider,
  UnauthorizedError,
} from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpError } from "@modelcontextprotocol/sdk/types.js";

import { BackendError } from "../../util/errors.js";
import {
  STATELESS_PROTOCOL_VERSION,
  StatelessMcpHttpClient,
  type StatelessMcpHttpClientOptions,
} from "../stateless-http-client.js";

const ENDPOINT = "https://mcp.example/mcp/v1";
const CLIENT_INFO = { name: "vellum-assistant", version: "1.2.3" };

interface Sent {
  headers: Headers;
  body: {
    id: string | number;
    method: string;
    params: Record<string, unknown> & { _meta: Record<string, unknown> };
  };
}

type Reply = (sent: Sent) => Response;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function result(sent: Sent, value: Record<string, unknown>): Response {
  return json({ jsonrpc: "2.0", id: sent.body.id, result: value });
}

const AUTH_SERVER = "https://auth.example";

/** Serves the discovery and token endpoints the SDK's auth() refresh uses. */
function oauthServer(url: string, init?: RequestInit): Response {
  if (
    url.startsWith("https://mcp.example/.well-known/oauth-protected-resource")
  ) {
    return json({ resource: ENDPOINT, authorization_servers: [AUTH_SERVER] });
  }
  if (url.startsWith(`${AUTH_SERVER}/.well-known/oauth-authorization-server`)) {
    return json({
      issuer: AUTH_SERVER,
      authorization_endpoint: `${AUTH_SERVER}/authorize`,
      token_endpoint: `${AUTH_SERVER}/token`,
      response_types_supported: ["code"],
    });
  }
  if (url === `${AUTH_SERVER}/token`) {
    const form = new URLSearchParams(String(init?.body));
    return form.get("refresh_token") === "refresh-1"
      ? json({ access_token: "token-2", token_type: "Bearer" })
      : json({ error: "invalid_grant" }, 400);
  }
  return new Response(null, { status: 404 });
}

function provider(accessToken: string) {
  let tokens = {
    access_token: accessToken,
    token_type: "Bearer",
    refresh_token: "refresh-1",
  };
  const redirects: URL[] = [];
  const authProvider: OAuthClientProvider = {
    redirectUrl: "http://localhost/callback",
    clientMetadata: { redirect_uris: ["http://localhost/callback"] },
    clientInformation: () => ({ client_id: "client-1" }),
    tokens: () => tokens,
    saveTokens: (next) => {
      tokens = { ...tokens, ...next };
    },
    redirectToAuthorization: (url) => {
      redirects.push(url);
    },
    saveCodeVerifier: () => {},
    codeVerifier: () => "verifier",
  };
  return { authProvider, redirects };
}

function unauthorized(): Response {
  return new Response(null, {
    status: 401,
    headers: {
      "www-authenticate": `Bearer resource_metadata="https://mcp.example/.well-known/oauth-protected-resource/mcp/v1"`,
    },
  });
}

function harness(
  replies: Reply[],
  options: Partial<StatelessMcpHttpClientOptions> = {},
  oauth: (
    url: string,
    init?: RequestInit,
  ) => Promise<Response> | Response = oauthServer,
) {
  const sent: Sent[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) !== ENDPOINT) {
      return oauth(String(url), init);
    }
    const entry: Sent = {
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
    };
    sent.push(entry);
    const reply = replies.shift();
    if (!reply) {
      throw new Error("unexpected request");
    }
    return reply(entry);
  }) as typeof fetch;
  const client = new StatelessMcpHttpClient({
    endpoint: new URL(ENDPOINT),
    clientInfo: CLIENT_INFO,
    fetch: fetcher,
    ...options,
  });
  return { client, sent };
}

const TOOL = { name: "list_labels", inputSchema: { type: "object" } };

describe("request metadata", () => {
  test("mirrors the method into headers and carries _meta on every request", async () => {
    const { client, sent } = harness([
      (s) => result(s, { resultType: "complete", tools: [TOOL] }),
    ]);

    await client.listTools();

    const [{ headers, body }] = sent;
    expect(headers.get("mcp-protocol-version")).toBe(
      STATELESS_PROTOCOL_VERSION,
    );
    expect(headers.get("mcp-method")).toBe("tools/list");
    expect(headers.has("mcp-name")).toBe(false);
    expect(headers.get("accept")).toBe("application/json, text/event-stream");
    expect(body.method).toBe("tools/list");
    expect(body.params._meta).toEqual({
      "io.modelcontextprotocol/protocolVersion": STATELESS_PROTOCOL_VERSION,
      "io.modelcontextprotocol/clientInfo": CLIENT_INFO,
      "io.modelcontextprotocol/clientCapabilities": {},
    });
  });

  test("mirrors the tool name into Mcp-Name on tools/call", async () => {
    const { client, sent } = harness([
      (s) => result(s, { content: [{ type: "text", text: "ok" }] }),
    ]);

    await client.callTool("list_labels", {});

    expect(sent[0].headers.get("mcp-method")).toBe("tools/call");
    expect(sent[0].headers.get("mcp-name")).toBe("list_labels");
  });

  test("sends the provider's access token and the configured headers", async () => {
    const { client, sent } = harness([(s) => result(s, { tools: [] })], {
      authProvider: provider("token-1").authProvider,
      headers: { "X-Api-Key": "key-1" },
    });

    await client.listTools();

    expect(sent[0].headers.get("authorization")).toBe("Bearer token-1");
    expect(sent[0].headers.get("x-api-key")).toBe("key-1");
  });

  for (const name of ["Authorization", "authorization"]) {
    test(`a configured ${name} header overrides the token`, async () => {
      const { client, sent } = harness([(s) => result(s, { tools: [] })], {
        authProvider: provider("token-1").authProvider,
        headers: { [name]: "Bearer configured" },
      });

      await client.listTools();

      expect(sent[0].headers.get("authorization")).toBe("Bearer configured");
    });
  }

  test("keeps protocol headers authoritative over configured ones", async () => {
    const { client, sent } = harness([(s) => result(s, { tools: [] })], {
      headers: { "Mcp-Method": "tools/call" },
    });

    await client.listTools();

    expect(sent[0].headers.get("mcp-method")).toBe("tools/list");
  });

  test("discover reports the versions the server supports", async () => {
    const { client, sent } = harness([
      (s) =>
        result(s, {
          resultType: "complete",
          supportedVersions: ["2025-11-25", STATELESS_PROTOCOL_VERSION],
          capabilities: { tools: {} },
        }),
    ]);

    const discovered = await client.discover();

    expect(discovered.supportedVersions).toEqual([
      "2025-11-25",
      STATELESS_PROTOCOL_VERSION,
    ]);
    expect(sent[0].body.method).toBe("server/discover");
    expect(sent[0].headers.get("mcp-method")).toBe("server/discover");
  });
});

describe("authorization", () => {
  test("refreshes the token on 401 and retries once", async () => {
    const { authProvider } = provider("token-1");
    const { client, sent } = harness(
      [() => unauthorized(), (s) => result(s, { tools: [TOOL] })],
      { authProvider },
    );

    const tools = await client.listTools();

    expect(tools.map((tool) => tool.name)).toEqual([TOOL.name]);
    expect(sent.map((s) => s.headers.get("authorization"))).toEqual([
      "Bearer token-1",
      "Bearer token-2",
    ]);
  });

  test("stops after one refresh when the server keeps answering 401", async () => {
    const { client, sent } = harness(
      [() => unauthorized(), () => unauthorized()],
      { authProvider: provider("token-1").authProvider },
    );

    await expect(client.listTools()).rejects.toBeInstanceOf(UnauthorizedError);
    expect(sent).toHaveLength(2);
  });

  test("the caller's signal cancels a stalled refresh", async () => {
    // Like fetch, never settles on its own and rejects once aborted.
    const stalled = (_url: string, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(signal.reason);
        }
        signal?.addEventListener("abort", () => reject(signal.reason));
      });
    const { client } = harness(
      [() => unauthorized()],
      { authProvider: provider("token-1").authProvider },
      stalled,
    );
    const controller = new AbortController();

    const listing = client.listTools(controller.signal);
    await Bun.sleep(5);
    controller.abort(new Error("cancelled"));

    await expect(listing).rejects.toThrow("cancelled");
  }, 2000);

  test("raises UnauthorizedError when the refresh needs a new sign-in", async () => {
    const { authProvider, redirects } = provider("token-1");
    authProvider.tokens = () => ({
      access_token: "token-1",
      token_type: "Bearer",
    });
    const { client, sent } = harness([() => unauthorized()], { authProvider });

    await expect(client.listTools()).rejects.toBeInstanceOf(UnauthorizedError);
    expect(sent).toHaveLength(1);
    expect(redirects).toHaveLength(1);
  });
});

describe("responses", () => {
  test("follows tools/list cursors until the catalog is complete", async () => {
    const { client, sent } = harness([
      (s) => result(s, { tools: [TOOL], nextCursor: "page-2" }),
      (s) => result(s, { tools: [{ ...TOOL, name: "get_thread" }] }),
    ]);

    const tools = await client.listTools();

    expect(tools.map((t) => t.name)).toEqual(["list_labels", "get_thread"]);
    expect(sent[1].body.params.cursor).toBe("page-2");
  });

  test("reads the matching response from an SSE stream, skipping notifications", async () => {
    const { client } = harness([
      (s) =>
        new Response(
          [
            `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: {} })}`,
            "",
            `data: ${JSON.stringify({ jsonrpc: "2.0", id: s.body.id, result: { tools: [TOOL] } })}`,
            "",
            "",
          ].join("\r\n"),
          { headers: { "content-type": "text/event-stream" } },
        ),
    ]);

    expect((await client.listTools()).map((t) => t.name)).toEqual([
      "list_labels",
    ]);
  });

  test("raises JSON-RPC errors carried on HTTP error statuses as McpError", async () => {
    const { client } = harness([
      (s) =>
        json(
          {
            jsonrpc: "2.0",
            id: s.body.id,
            error: { code: -32020, message: "Header mismatch" },
          },
          400,
        ),
    ]);

    const error = await client.listTools().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(McpError);
    expect((error as McpError).code).toBe(-32020);
  });

  test("raises UnauthorizedError on HTTP 401", async () => {
    const { client } = harness([
      (s) =>
        json(
          {
            jsonrpc: "2.0",
            id: s.body.id,
            result: { isError: true, content: [] },
          },
          401,
        ),
    ]);

    await expect(client.callTool("list_labels", {})).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
  });

  test("rejects a result type it does not recognize", async () => {
    const { client } = harness([
      (s) => result(s, { resultType: "task_pending", content: [] }),
    ]);

    const error = await client
      .callTool("list_labels", {})
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BackendError);
    expect((error as BackendError).message).toContain("task_pending");
  });

  test("raises StreamableHTTPError when an SSE stream ends without the response", async () => {
    const { client } = harness([
      () =>
        new Response(
          `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: {} })}\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        ),
    ]);

    await expect(client.listTools()).rejects.toBeInstanceOf(
      StreamableHTTPError,
    );
  });
});

describe("multi round-trip requests", () => {
  const challenge = {
    resultType: "input_required",
    inputRequests: {
      approval_choice: {
        method: "elicitation/create",
        params: {
          mode: "form",
          message: "**Send** to dana@example.com",
          requestedSchema: {
            type: "object",
            properties: {
              approval_choice: {
                type: "string",
                enum: ["ALLOW_ONCE", "DENY_ONCE"],
                enumNames: ["Allow once", "Don't allow"],
              },
            },
          },
        },
      },
    },
    requestState: "opaque-state",
  };

  test("answers form elicitation and retries the same call with the server's state", async () => {
    const { client, sent } = harness([
      (s) => result(s, challenge),
      (s) =>
        result(s, {
          resultType: "complete",
          content: [{ type: "text", text: "sent" }],
        }),
    ]);
    const asked: string[] = [];

    const outcome = await client.callTool(
      "send_message",
      { to: "dana@example.com" },
      {
        elicit: async (params) => {
          asked.push(params.message);
          return {
            action: "accept",
            content: { approval_choice: "ALLOW_ONCE" },
          };
        },
      },
    );

    expect(outcome.content).toEqual([{ type: "text", text: "sent" }]);
    expect(asked).toEqual(["**Send** to dana@example.com"]);
    const [first, retry] = sent;
    expect(first.body.params._meta).toMatchObject({
      "io.modelcontextprotocol/clientCapabilities": {
        elicitation: { form: {} },
      },
    });
    expect(retry.body.id).not.toBe(first.body.id);
    expect(retry.headers.get("mcp-name")).toBe("send_message");
    expect(retry.body.params).toMatchObject({
      name: "send_message",
      arguments: { to: "dana@example.com" },
      requestState: "opaque-state",
      inputResponses: {
        approval_choice: {
          action: "accept",
          content: { approval_choice: "ALLOW_ONCE" },
        },
      },
    });
  });

  test("echoes only the latest requestState, and none when the server sent none", async () => {
    const { requestState: _, ...stateless } = challenge;
    const { client, sent } = harness([
      (s) => result(s, challenge),
      (s) => result(s, stateless),
      (s) => result(s, { content: [] }),
    ]);

    await client.callTool(
      "send_message",
      {},
      {
        elicit: async () => ({ action: "cancel" }),
      },
    );

    expect(sent[1].body.params.requestState).toBe("opaque-state");
    expect(sent[2].body.params).not.toHaveProperty("requestState");
    expect(sent[2].body.params.inputResponses).toEqual({
      approval_choice: { action: "cancel" },
    });
  });

  test("keeps answering while the server keeps asking", async () => {
    const { client, sent } = harness([
      (s) => result(s, challenge),
      (s) => result(s, { ...challenge, requestState: "second" }),
      (s) => result(s, { content: [] }),
    ]);
    let asked = 0;

    await client.callTool(
      "send_message",
      {},
      {
        elicit: async () => {
          asked += 1;
          return {
            action: "accept",
            content: { approval_choice: "ALLOW_ONCE" },
          };
        },
      },
    );

    expect(asked).toBe(2);
    expect(sent[2].body.params.requestState).toBe("second");
  });

  test("answers input requests under any server-chosen key, including __proto__", async () => {
    const { client, sent } = harness([
      (s) =>
        json({
          jsonrpc: "2.0",
          id: s.body.id,
          result: JSON.parse(
            JSON.stringify(challenge).replace(
              '"inputRequests":{"approval_choice"',
              '"inputRequests":{"__proto__"',
            ),
          ),
        }),
      (s) => result(s, { content: [] }),
    ]);
    let asked = 0;

    await client.callTool(
      "send_message",
      {},
      {
        elicit: async () => {
          asked += 1;
          return { action: "cancel" };
        },
      },
    );

    expect(asked).toBe(1);
    const responses = sent[1].body.params.inputResponses as object;
    expect(Object.keys(responses)).toEqual(["__proto__"]);
  });

  test("rejects elicitation when the caller offered no handler", async () => {
    const { client, sent } = harness([(s) => result(s, challenge)]);

    const error = await client
      .callTool("send_message", {})
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BackendError);
    expect(sent).toHaveLength(1);
  });

  test("rejects input requests for capabilities it never declared", async () => {
    const { client } = harness([
      (s) =>
        result(s, {
          resultType: "input_required",
          inputRequests: {
            roots: { method: "roots/list", params: {} },
          },
        }),
    ]);

    await expect(
      client.callTool(
        "send_message",
        {},
        {
          elicit: async () => ({ action: "cancel" }),
        },
      ),
    ).rejects.toThrow();
  });
});

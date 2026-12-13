import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, jest, mock, test } from "bun:test";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const storedSecrets = new Map<string, string>();
mock.module("../../security/secure-keys.js", () => ({
  getSecureKeyAsync: jest.fn(async (key: string) => storedSecrets.get(key)),
  setSecureKeyAsync: jest.fn(async () => true),
  deleteSecureKeyAsync: jest.fn(async () => "deleted"),
}));

const { McpClient } = await import("../client.js");

const MODERN = "2026-07-28";

interface Seen {
  method: string;
  headers: Headers;
}

const stops: (() => void)[] = [];
afterEach(() => {
  storedSecrets.clear();
  for (const stop of stops.splice(0)) {
    stop();
  }
});

const RequestSchema = z.object({
  id: z.union([z.string(), z.number()]),
  method: z.string(),
  params: z
    .object({ arguments: z.object({ text: z.string() }).partial().optional() })
    .optional(),
});

const MessageSchema = z.object({ method: z.string() });

function rpcResult(id: unknown, result: Record<string, unknown>): Response {
  return Response.json({ jsonrpc: "2.0", id, result });
}

/** A server that speaks only the given modern protocol versions. */
function modernServer(supportedVersions = [MODERN]) {
  const seen: Seen[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const parsed = RequestSchema.safeParse(await request.json());
      if (!parsed.success) {
        return new Response(null, { status: 400 });
      }
      const body = parsed.data;
      seen.push({ method: body.method, headers: request.headers });
      switch (body.method) {
        case "server/discover":
          return rpcResult(body.id, {
            _meta: {
              "io.modelcontextprotocol/serverInfo": {
                name: "modern",
                version: "1.0.0",
              },
            },
            resultType: "complete",
            supportedVersions,
            capabilities: { tools: {} },
          });
        case "tools/list":
          return rpcResult(body.id, {
            resultType: "complete",
            ttlMs: 0,
            cacheScope: "private",
            tools: [{ name: "echo", inputSchema: { type: "object" } }],
          });
        case "tools/call":
          return rpcResult(body.id, {
            resultType: "complete",
            content: [
              { type: "text", text: `echo:${body.params?.arguments?.text}` },
            ],
          });
        default:
          return Response.json(
            {
              jsonrpc: "2.0",
              id: body.id,
              error: {
                code: -32022,
                message: "Unsupported protocol version",
                data: { supported: supportedVersions },
              },
            },
            { status: 400 },
          );
      }
    },
  });
  stops.push(() => server.stop(true));
  return { url: `http://localhost:${server.port}/mcp`, seen };
}

function echoServer(): McpServer {
  const server = new McpServer({ name: "legacy", version: "1.0.0" });
  server.registerTool(
    "echo",
    { inputSchema: { text: z.string() } },
    async ({ text }) => ({ content: [{ type: "text", text: `echo:${text}` }] }),
  );
  return server;
}

/** The SDK's own pre-2026 server, with or without sessions. */
async function legacyServer(sessions: boolean) {
  const methods: string[] = [];
  const shared = sessions
    ? new StreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
      })
    : null;
  if (shared) {
    await echoServer().connect(shared);
  }
  const server: Server = createServer(async (req, res) => {
    let body: unknown;
    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      body = JSON.parse(Buffer.concat(chunks).toString());
      const parsed = MessageSchema.safeParse(body);
      if (!parsed.success) {
        res.writeHead(400).end();
        return;
      }
      methods.push(parsed.data.method);
    }
    let transport = shared;
    if (!transport) {
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });
      await echoServer().connect(transport);
    }
    await transport.handleRequest(req, res, body);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  stops.push(() => server.close());
  const { port } = server.address() as AddressInfo;
  return { url: `http://localhost:${port}/mcp`, methods };
}

describe("McpClient protocol era", () => {
  test("speaks 2026-07-28 to a server that supports it, without initialize", async () => {
    const { url, seen } = modernServer();
    const client = new McpClient("modern");

    await client.connect({
      type: "streamable-http",
      url,
      headers: { "X-Api-Key": "key-1" },
    });
    const tools = await client.listTools();
    const result = await client.callTool("echo", { text: "hi" });

    expect(client.isConnected).toBe(true);
    expect(tools.map((tool) => tool.name)).toEqual(["echo"]);
    expect(result).toEqual({ content: "echo:hi", isError: false });
    expect(seen.map((s) => s.method)).toEqual([
      "server/discover",
      "tools/list",
      "tools/call",
    ]);
    expect(seen.every((s) => s.headers.get("x-api-key") === "key-1")).toBe(
      true,
    );
  });

  test("sends the stored OAuth token to a 2026-07-28 server", async () => {
    const { url, seen } = modernServer();
    storedSecrets.set(
      "mcp:modern:tokens",
      JSON.stringify({ access_token: "token-1", token_type: "Bearer" }),
    );
    const client = new McpClient("modern");

    await client.connect({ type: "streamable-http", url });
    await client.listTools();

    expect(seen.map((s) => s.headers.get("authorization"))).toEqual([
      "Bearer token-1",
      "Bearer token-1",
    ]);
  });

  for (const sessions of [true, false]) {
    test(`falls back to initialize for a legacy server (sessions: ${sessions})`, async () => {
      const { url, methods } = await legacyServer(sessions);
      const client = new McpClient("legacy");

      await client.connect({ type: "streamable-http", url });
      const tools = await client.listTools();
      const result = await client.callTool("echo", { text: "hi" });
      await client.disconnect();

      expect(client.lastError).toBeNull();
      expect(tools.map((tool) => tool.name)).toEqual(["echo"]);
      expect(result).toEqual({ content: "echo:hi", isError: false });
      expect(methods.slice(0, 2)).toEqual(["server/discover", "initialize"]);
    });
  }

  test("uses initialize when discover does not list 2026-07-28", async () => {
    const { url, seen } = modernServer(["2099-01-01"]);
    const client = new McpClient("future");

    await client.connect({ type: "streamable-http", url });

    expect(client.isConnected).toBe(false);
    expect(seen.map((s) => s.method)).toEqual([
      "server/discover",
      "initialize",
    ]);
  });

  test("disconnect ends a 2026-07-28 connection", async () => {
    const { url } = modernServer();
    const client = new McpClient("modern");
    await client.connect({ type: "streamable-http", url });
    expect(client.isConnected).toBe(true);

    await client.disconnect();

    expect(client.isConnected).toBe(false);
    await expect(client.listTools()).rejects.toThrow("is not connected");
  });
});

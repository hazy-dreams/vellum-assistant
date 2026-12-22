import { randomBytes } from "node:crypto";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const MCP_PATH = "/mcp";
const RESPONSES_PATH = "/responses";

const CallMetaSchema = z.object({ callId: z.string().min(1) });

const ModelRequestSchema = z.looseObject({
  model: z.string(),
  input: z.array(z.looseObject({ type: z.string() })),
});

export type ModelRequestBody = z.infer<typeof ModelRequestSchema>;

/** One model request Codex is waiting on. */
export interface ModelRequest {
  body: ModelRequestBody;
  headers: Headers;
  /** Hands Codex the whole reply at once, so it never records part of one. */
  reply: (events: Array<{ type: string }>) => void;
  /** Fails Codex's turn, leaving its session as it was before the request. */
  fail: () => void;
}

function eventStream(events: Array<{ type: string }>): Response {
  return new Response(
    events
      .map(
        (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
      )
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function badRequest(message: string): Response {
  return Response.json({ error: { message } }, { status: 400 });
}

export interface GatewaySession {
  tools: Tool[];
  /** Resolves with the result Vellum's agent loop produced for the call. */
  callTool: (callId: string) => Promise<CallToolResult>;
  onModelRequest: (request: ModelRequest) => void;
}

export interface GatewayRegistration {
  token: string;
  /** Codex appends `/responses` to this. */
  relayUrl: string;
  mcpUrl: string;
  close: () => void;
}

type SessionHandler = (request: Request) => Promise<Response>;

const sessions = new Map<string, SessionHandler>();
let server: ReturnType<typeof Bun.serve> | undefined;

function gatewayUrl(): string {
  server ??= Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // Tool calls stay open for as long as a tool or its approval takes.
    idleTimeout: 0,
    maxRequestBodySize: Number.MAX_SAFE_INTEGER,
    fetch: async (request) => {
      const token = request.headers
        .get("authorization")
        ?.replace(/^Bearer /, "");
      const handler = token ? sessions.get(token) : undefined;
      return handler
        ? handler(request)
        : new Response("Unauthorized", { status: 401 });
    },
  });
  server.unref();
  return `http://127.0.0.1:${server.port}`;
}

async function createMcpTransport(
  session: GatewaySession,
): Promise<WebStandardStreamableHTTPServerTransport> {
  const mcp = new Server(
    { name: "vellum", version: "1" },
    { capabilities: { tools: {} } },
  );
  mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: session.tools,
  }));
  mcp.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const meta = CallMetaSchema.safeParse(params._meta);
    if (!meta.success) {
      throw new Error("Tool call is missing its call ID");
    }
    return session.callTool(meta.data.callId);
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: () => crypto.randomUUID(),
    enableJsonResponse: true,
  });
  await mcp.connect(transport);
  return transport;
}

/**
 * Opens the loopback endpoints one Codex process uses: Vellum's tools over
 * MCP, and a relay for its model requests. The process's own token guards both.
 */
export async function openGateway(
  session: GatewaySession,
): Promise<GatewayRegistration> {
  const url = gatewayUrl();
  const token = randomBytes(32).toString("base64url");
  const transport = await createMcpTransport(session);
  sessions.set(token, async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === MCP_PATH) {
      return transport.handleRequest(request);
    }
    if (pathname !== RESPONSES_PATH || request.method !== "POST") {
      return new Response("Not found", { status: 404 });
    }
    const body = ModelRequestSchema.safeParse(
      await request.json().catch(() => undefined),
    );
    if (!body.success) {
      return badRequest("Unreadable model request");
    }
    const { promise, resolve } = Promise.withResolvers<Response>();
    session.onModelRequest({
      body: body.data,
      headers: request.headers,
      reply: (events) => resolve(eventStream(events)),
      fail: () => resolve(badRequest("The model request failed")),
    });
    return promise;
  });
  return {
    token,
    relayUrl: url,
    mcpUrl: `${url}${MCP_PATH}`,
    close: () => {
      sessions.delete(token);
      void transport.close();
    },
  };
}

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, jest, mock, test } from "bun:test";

import type {
  ElicitRequestFormParams,
  ElicitResult,
} from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const actualKeys = await import("../../security/secure-keys.js");
mock.module("../../security/secure-keys.js", () => ({
  ...actualKeys,
  getSecureKeyAsync: jest.fn(async () => undefined),
  setSecureKeyAsync: jest.fn(async () => true),
  deleteSecureKeyAsync: jest.fn(async () => "deleted"),
}));

const { McpClient } = await import("../client.js");

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) {
    stop();
  }
});

const CallSchema = z.object({
  id: z.union([z.string(), z.number()]),
  method: z.string(),
  params: z
    .object({
      arguments: z.object({ text: z.string() }).partial().optional(),
      requestState: z.string().optional(),
      inputResponses: z.record(z.string(), z.unknown()).optional(),
      _meta: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
});

function approvalRequest(text: string) {
  return {
    method: "elicitation/create",
    params: {
      mode: "form",
      message: `Send ${text}?`,
      requestedSchema: {
        type: "object",
        properties: {
          approval_choice: {
            type: "string",
            enum: ["ALLOW_ONCE", "ALLOW_AUDIENCE_ALWAYS", "DENY_ONCE"],
            enumNames: [
              "Allow once",
              "Always allow for these recipients",
              "Don't allow",
            ],
          },
        },
        required: ["approval_choice"],
      },
    },
  };
}

/**
 * A 2026-07-28 server whose `send` tool asks for approval through
 * `input_required` and reports the answer it got on the retry.
 */
function modernApprovalServer() {
  const capabilities: unknown[] = [];
  let retries = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const body = CallSchema.parse(await request.json());
      const result = (r: Record<string, unknown>) =>
        Response.json({ jsonrpc: "2.0", id: body.id, result: r });
      if (body.method === "server/discover") {
        return result({
          resultType: "complete",
          supportedVersions: ["2026-07-28"],
          capabilities: { tools: {} },
          _meta: {
            "io.modelcontextprotocol/serverInfo": {
              name: "modern",
              version: "1.0.0",
            },
          },
        });
      }
      const params = body.params ?? {};
      const text = params.arguments?.text ?? "";
      capabilities.push(
        params._meta?.["io.modelcontextprotocol/clientCapabilities"],
      );
      if (!params.requestState) {
        return result({
          resultType: "input_required",
          inputRequests: { approval_choice: approvalRequest(text) },
          requestState: `state:${text}`,
        });
      }
      retries++;
      return result({
        resultType: "complete",
        content: [
          {
            type: "text",
            text: `${params.requestState} ${JSON.stringify(params.inputResponses)}`,
          },
        ],
      });
    },
  });
  stops.push(() => server.stop(true));
  return {
    url: `http://localhost:${server.port}/mcp`,
    capabilities,
    retries: () => retries,
  };
}

/**
 * The SDK's own pre-2026 server, whose `send` tool elicits on the stream of
 * the call that raised it.
 */
async function legacyApprovalServer() {
  const mcp = new McpServer({ name: "legacy", version: "1.0.0" });
  mcp.registerTool(
    "send",
    { inputSchema: { text: z.string() } },
    async ({ text }, extra) => {
      const answer = await mcp.server.elicitInput(
        approvalRequest(text).params as Parameters<
          typeof mcp.server.elicitInput
        >[0],
        { relatedRequestId: extra.requestId },
      );
      return { content: [{ type: "text", text: JSON.stringify(answer) }] };
    },
  );
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => crypto.randomUUID(),
  });
  await mcp.connect(transport);
  const server = createServer(async (req, res) => {
    let body: unknown;
    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      body = JSON.parse(Buffer.concat(chunks).toString());
    }
    await transport.handleRequest(req, res, body);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  stops.push(() => server.close());
  const { port } = server.address() as AddressInfo;
  return { url: `http://localhost:${port}/mcp` };
}

function answering(result: ElicitResult) {
  const seen: ElicitRequestFormParams[] = [];
  const handler = async (params: ElicitRequestFormParams) => {
    seen.push(params);
    return result;
  };
  return { handler, seen };
}

const allowOnce: ElicitResult = {
  action: "accept",
  content: { approval_choice: "ALLOW_ONCE" },
};

describe("McpClient elicitation", () => {
  test("answers a 2026-07-28 approval with the call's handler and retries", async () => {
    const { url, capabilities } = modernApprovalServer();
    const client = new McpClient("modern");
    await client.connect({ type: "streamable-http", url });
    const { handler, seen } = answering(allowOnce);

    const result = await client.callTool(
      "send",
      { text: "hi" },
      undefined,
      handler,
    );

    expect(seen.map((p) => p.message)).toEqual(["Send hi?"]);
    expect(result.content).toBe(
      'state:hi {"approval_choice":{"action":"accept","content":{"approval_choice":"ALLOW_ONCE"}}}',
    );
    expect(capabilities[0]).toEqual({ elicitation: { form: {} } });
  });

  test("routes concurrent calls to their own handlers", async () => {
    const { url } = modernApprovalServer();
    const client = new McpClient("modern");
    await client.connect({ type: "streamable-http", url });
    const first = answering(allowOnce);
    const second = answering({
      action: "accept",
      content: { approval_choice: "ALLOW_AUDIENCE_ALWAYS" },
    });

    const [a, b] = await Promise.all([
      client.callTool("send", { text: "a" }, undefined, first.handler),
      client.callTool("send", { text: "b" }, undefined, second.handler),
    ]);

    expect(first.seen.map((p) => p.message)).toEqual(["Send a?"]);
    expect(second.seen.map((p) => p.message)).toEqual(["Send b?"]);
    expect(a.content).toContain("ALLOW_ONCE");
    expect(b.content).toContain("ALLOW_AUDIENCE_ALWAYS");
  });

  test("cancels an approval raised by a call without a handler", async () => {
    const { url } = modernApprovalServer();
    const client = new McpClient("modern");
    await client.connect({ type: "streamable-http", url });

    const result = await client.callTool("send", { text: "hi" });

    expect(result.content).toBe(
      'state:hi {"approval_choice":{"action":"cancel"}}',
    );
  });

  test("a surface without an approval route never retries the call", async () => {
    const { url, retries } = modernApprovalServer();
    const client = new McpClient("modern");
    await client.connect({ type: "streamable-http", url });
    await expect(
      client.callTool("send", { text: "hi" }, undefined, async () => {
        throw new Error("Ask again in the Vellum app");
      }),
    ).rejects.toThrow("Ask again in the Vellum app");
    expect(retries()).toBe(0);
  });

  test("cancels legacy session elicitations without invoking the prompt", async () => {
    const { url } = await legacyApprovalServer();
    const client = new McpClient("legacy");
    await client.connect({ type: "streamable-http", url });
    const { handler, seen } = answering(allowOnce);

    const result = await client.callTool(
      "send",
      { text: "hi" },
      undefined,
      handler,
    );
    await client.disconnect();

    expect(seen).toEqual([]);
    expect(JSON.parse(result.content)).toEqual({ action: "cancel" });
  });
});

import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  type CallToolResult,
  CallToolResultSchema,
  type ElicitRequestFormParams,
  ElicitRequestFormParamsSchema,
  type ElicitResult,
  type Implementation,
  JSONRPCResponseSchema,
  ListToolsResultSchema,
  McpError,
  ResultSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { EventSourceParserStream } from "eventsource-parser/stream";
import { z } from "zod";

export const STATELESS_PROTOCOL_VERSION = "2026-07-28";

export type FormElicitationHandler = (
  params: ElicitRequestFormParams,
  signal?: AbortSignal,
) => Promise<ElicitResult>;

export interface StatelessMcpHttpClientOptions {
  endpoint: URL;
  clientInfo: Implementation;
  getAccessToken?: () => Promise<string | undefined>;
  fetch?: typeof fetch;
}

const InputRequestSchema = z.object({
  method: z.literal("elicitation/create"),
  params: ElicitRequestFormParamsSchema,
});

const InputRequiredResultSchema = ResultSchema.extend({
  resultType: z.literal("input_required"),
  // Entries are validated one by one in callTool: z.record silently drops a
  // "__proto__" key, and servers may choose any string as a key.
  inputRequests: z
    .custom<
      Record<string, unknown>
    >((value) => typeof value === "object" && value !== null && !Array.isArray(value))
    .optional(),
  requestState: z.string().optional(),
});

/**
 * Client for the stateless Streamable HTTP binding of MCP 2026-07-28: no
 * initialize session, per-request `_meta`, mirrored request headers, and
 * server input collected through multi round-trip requests.
 */
export class StatelessMcpHttpClient {
  private readonly fetch: typeof fetch;

  constructor(private readonly options: StatelessMcpHttpClientOptions) {
    this.fetch = options.fetch ?? fetch;
  }

  async listTools(signal?: AbortSignal): Promise<Tool[]> {
    const tools: Tool[] = [];
    let cursor: string | undefined;
    do {
      const page = ListToolsResultSchema.parse(
        complete(
          await this.request(
            "tools/list",
            cursor === undefined ? {} : { cursor },
            { signal },
          ),
        ),
      );
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    return tools;
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    options: { signal?: AbortSignal; elicit?: FormElicitationHandler } = {},
  ): Promise<CallToolResult> {
    const { signal, elicit } = options;
    let retry: Record<string, unknown> = {};
    for (;;) {
      const result = await this.request(
        "tools/call",
        { name, arguments: args, ...retry },
        { signal, elicitation: elicit !== undefined },
      );
      if (result.resultType !== "input_required") {
        return CallToolResultSchema.parse(complete(result));
      }
      const { inputRequests = {}, requestState } =
        InputRequiredResultSchema.parse(result);
      const answers: [string, ElicitResult][] = [];
      for (const [key, value] of Object.entries(inputRequests)) {
        const request = InputRequestSchema.parse(value);
        if (!elicit) {
          throw new Error(
            `MCP server requested elicitation for ${name}, which this client did not declare`,
          );
        }
        answers.push([key, await elicit(request.params, signal)]);
      }
      retry = {
        ...(requestState !== undefined && { requestState }),
        ...(answers.length > 0 && {
          inputResponses: Object.fromEntries(answers),
        }),
      };
    }
  }

  private async request(
    method: string,
    params: Record<string, unknown>,
    {
      signal,
      elicitation = false,
    }: { signal?: AbortSignal; elicitation?: boolean },
  ): Promise<Record<string, unknown>> {
    const id = crypto.randomUUID();
    const headers = new Headers({
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
      "MCP-Protocol-Version": STATELESS_PROTOCOL_VERSION,
      "Mcp-Method": method,
    });
    if (method === "tools/call") {
      headers.set("Mcp-Name", String(params.name));
    }
    const token = await this.options.getAccessToken?.();
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }

    const response = await this.fetch(this.options.endpoint, {
      method: "POST",
      headers,
      signal,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion":
              STATELESS_PROTOCOL_VERSION,
            "io.modelcontextprotocol/clientInfo": this.options.clientInfo,
            "io.modelcontextprotocol/clientCapabilities": elicitation
              ? { elicitation: { form: {} } }
              : {},
          },
        },
      }),
    });
    if (response.status === 401) {
      await response.body?.cancel();
      throw new UnauthorizedError();
    }

    const message = await readMessage(response, id);
    if (message === undefined) {
      throw new StreamableHTTPError(
        response.status,
        `${method} returned no JSON-RPC response`,
      );
    }
    const reply = JSONRPCResponseSchema.parse(message);
    if ("error" in reply) {
      throw McpError.fromError(
        reply.error.code,
        reply.error.message,
        reply.error.data,
      );
    }
    if (reply.id !== id || !response.ok) {
      throw new StreamableHTTPError(
        response.status,
        `${method} returned an unexpected response`,
      );
    }
    return reply.result;
  }
}

function complete(result: Record<string, unknown>) {
  const type = result.resultType ?? "complete";
  if (type !== "complete") {
    throw new Error(`Unsupported MCP result type "${String(type)}"`);
  }
  return result;
}

async function readMessage(response: Response, id: string): Promise<unknown> {
  const type = response.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (type === "application/json") {
    return response.json();
  }
  if (type !== "text/event-stream" || !response.body) {
    await response.body?.cancel();
    return undefined;
  }
  const events = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream());
  for await (const event of events) {
    const message: unknown = JSON.parse(event.data);
    if (
      typeof message === "object" &&
      message !== null &&
      "id" in message &&
      message.id === id
    ) {
      return message;
    }
  }
  return undefined;
}

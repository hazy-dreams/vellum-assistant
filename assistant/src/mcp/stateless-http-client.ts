import {
  auth,
  extractWWWAuthenticateParams,
  type OAuthClientProvider,
  UnauthorizedError,
} from "@modelcontextprotocol/sdk/client/auth.js";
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

import { BackendError } from "../util/errors.js";

export const STATELESS_PROTOCOL_VERSION = "2026-07-28";

export type FormElicitationHandler = (
  params: ElicitRequestFormParams,
  signal?: AbortSignal,
) => Promise<ElicitResult>;

export interface StatelessMcpHttpClientOptions {
  endpoint: URL;
  clientInfo: Implementation;
  authProvider?: OAuthClientProvider;
  headers?: Record<string, string>;
  fetch?: typeof fetch;
}

const DiscoverResultSchema = ResultSchema.extend({
  supportedVersions: z.array(z.string()),
});

const InputRequestSchema = z.object({
  method: z.literal("elicitation/create"),
  params: ElicitRequestFormParamsSchema,
});

const InputRequiredResultSchema = ResultSchema.extend({
  resultType: z.literal("input_required"),
  // Validated as entries: servers may use any string as a key, and parsing
  // the map as a Zod record or object would silently drop "__proto__".
  inputRequests: z
    .preprocess(
      (value) =>
        typeof value === "object" && value !== null && !Array.isArray(value)
          ? Object.entries(value)
          : value,
      z.array(z.tuple([z.string(), InputRequestSchema])),
    )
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

  async discover(
    signal?: AbortSignal,
  ): Promise<z.infer<typeof DiscoverResultSchema>> {
    return DiscoverResultSchema.parse(
      complete(await this.request("server/discover", {}, { signal })),
    );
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
      const { inputRequests = [], requestState } =
        InputRequiredResultSchema.parse(result);
      const answers: [string, ElicitResult][] = [];
      for (const [key, request] of inputRequests) {
        if (!elicit) {
          throw new BackendError(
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
      refreshed = false,
    }: { signal?: AbortSignal; elicitation?: boolean; refreshed?: boolean },
  ): Promise<Record<string, unknown>> {
    const { authProvider } = this.options;
    const id = crypto.randomUUID();
    // Configured headers override the token, as in the SDK's transports.
    const token = (await authProvider?.tokens())?.access_token;
    const headers = new Headers();
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    for (const [name, value] of Object.entries(this.options.headers ?? {})) {
      headers.set(name, value);
    }
    headers.set("Accept", "application/json, text/event-stream");
    headers.set("Content-Type", "application/json");
    headers.set("MCP-Protocol-Version", STATELESS_PROTOCOL_VERSION);
    headers.set("Mcp-Method", method);
    if (method === "tools/call") {
      headers.set("Mcp-Name", String(params.name));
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
      if (!authProvider || refreshed) {
        throw new UnauthorizedError();
      }
      const { resourceMetadataUrl, scope } =
        extractWWWAuthenticateParams(response);
      const outcome = await auth(authProvider, {
        serverUrl: this.options.endpoint,
        resourceMetadataUrl,
        scope,
        fetchFn: (url, init) => this.fetch(url, { ...init, signal }),
      });
      if (outcome !== "AUTHORIZED") {
        throw new UnauthorizedError();
      }
      return this.request(method, params, {
        signal,
        elicitation,
        refreshed: true,
      });
    }

    const reply = JSONRPCResponseSchema.parse(
      await readMessage(response, id, method),
    );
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
    throw new BackendError(`Unsupported MCP result type "${String(type)}"`);
  }
  return result;
}

async function readMessage(
  response: Response,
  id: string,
  method: string,
): Promise<unknown> {
  const type = response.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (type === "application/json") {
    return response.json();
  }
  if (type === "text/event-stream" && response.body) {
    const events = response.body
      .pipeThrough(new TextDecoderStream())
      .pipeThrough(new EventSourceParserStream());
    for await (const event of events) {
      const message = JSONRPCResponseSchema.safeParse(JSON.parse(event.data));
      if (message.success && message.data.id === id) {
        return message.data;
      }
    }
  } else {
    await response.body?.cancel();
  }
  throw new StreamableHTTPError(
    response.status,
    `${method} returned no JSON-RPC response`,
  );
}

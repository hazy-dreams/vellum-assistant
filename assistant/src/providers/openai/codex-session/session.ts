import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { ProviderError } from "../../../util/errors.js";
import type {
  Message,
  ProviderEvent,
  ProviderResponse,
  SendMessageConfig,
  ToolDefinition,
} from "../../types.js";
import {
  mapNeutralToolChoiceForResponses,
  type OpenAIResponsesProvider,
  type ResponsesInputItem,
  type ResponsesStreamEvent,
} from "../responses-provider.js";
import { CodexAppServer } from "./app-server.js";
import {
  type GatewayRegistration,
  type ModelRequest,
  openGateway,
} from "./gateway.js";
import { codexHome, prepareCodexLaunch } from "./launch.js";
import {
  fromCodexItems,
  MCP_SERVER_NAME,
  toCodexItem,
  toMcpTools,
} from "./tools.js";

const SETTLE_GRACE_MS = 2_000;
const TOOL_TIMEOUT_SECONDS = 24 * 60 * 60;

const ThreadSchema = z.object({
  thread: z.object({ id: z.string().min(1), path: z.string().min(1) }),
});
const TurnSchema = z.object({ turn: z.object({ id: z.string().min(1) }) });
const TokenUsageSchema = z.object({
  tokenUsage: z.object({ last: z.object({ totalTokens: z.number() }) }),
});
const TurnCompletedSchema = z.object({
  turn: z.object({
    status: z.string(),
    error: z.object({ message: z.string() }).nullish(),
  }),
});
const ExitedSchema = z.object({ message: z.string() });

/** What one model call sends on top of the session. */
export interface CodexCall {
  systemPrompt: string | undefined;
  tools: ToolDefinition[];
  config: SendMessageConfig;
  onEvent?: (event: ProviderEvent) => void;
  signal?: AbortSignal;
}

interface SavedSession {
  threadId: string;
  contextTokens: number;
  /** A record to fork from, instead of resuming `threadId`. */
  forkFrom: string | undefined;
}

export interface CodexSessionOptions {
  provider: OpenAIResponsesProvider;
  executable: string;
  model: string;
  contextWindow: number;
  tools: ToolDefinition[];
  /** The session to continue, or undefined to start one. */
  saved: SavedSession | undefined;
}

type Deferred<T> = ReturnType<typeof Promise.withResolvers<T>>;

type SessionEvent =
  | { type: "model_request"; request: ModelRequest }
  | { type: "turn_completed"; status: string; message: string | undefined }
  | { type: "exited"; message: string };

function sumUsage(
  first: ProviderResponse["usage"],
  second: ProviderResponse["usage"],
): ProviderResponse["usage"] {
  const sum = (key: keyof ProviderResponse["usage"]) =>
    (first[key] ?? 0) + (second[key] ?? 0);
  return {
    inputTokens: sum("inputTokens"),
    outputTokens: sum("outputTokens"),
    cacheCreationInputTokens: sum("cacheCreationInputTokens"),
    cacheReadInputTokens: sum("cacheReadInputTokens"),
    reasoningTokens: sum("reasoningTokens"),
  };
}

function isCompaction({ body }: ModelRequest): boolean {
  return body.input.some(({ type }) => type === "compaction_trigger");
}

/** Codex's own routing headers, without its loopback credentials. */
function routingHeaders(headers: Headers): Record<string, string> {
  return Object.fromEntries(
    [...headers].filter(
      ([name]) =>
        name.startsWith("x-codex-") ||
        name === "session-id" ||
        name === "thread-id",
    ),
  );
}

/** A conversation's Codex session, running in its own process. */
export class CodexSession {
  private readonly events: SessionEvent[] = [];
  private wake: (() => void) | undefined;
  private readonly toolResults = new Map<string, Deferred<CallToolResult>>();
  private readonly startedCalls = new Set<string>();
  private turnId = "";
  private gateway!: GatewayRegistration;
  private server!: CodexAppServer;
  private thread!: { id: string; path: string };
  /** Tool calls Codex is waiting on. */
  awaitedCalls: string[] = [];
  contextTokens: number;
  /** The model's response to the latest compaction. */
  compaction: ProviderResponse | undefined;

  private constructor(private readonly options: CodexSessionOptions) {
    this.contextTokens = options.saved?.contextTokens ?? 0;
  }

  static async open(options: CodexSessionOptions): Promise<CodexSession> {
    const session = new CodexSession(options);
    session.gateway = await openGateway({
      tools: toMcpTools(options.tools),
      callTool: (callId) => {
        session.startedCalls.add(callId);
        session.wake?.();
        return session.toolResult(callId).promise;
      },
      onModelRequest: (request) =>
        session.push({ type: "model_request", request }),
    });
    try {
      session.server = await CodexAppServer.start({
        executable: options.executable,
        args: prepareCodexLaunch({
          model: options.model,
          contextWindow: options.contextWindow,
          relayUrl: session.gateway.relayUrl,
        }),
        relayToken: session.gateway.token,
        onNotification: (method, params) => session.notify(method, params),
      });
      session.thread = await session.openThread();
    } catch (error) {
      await session.kill();
      throw error;
    }
    return session;
  }

  get threadId(): string {
    return this.thread.id;
  }

  get recordPath(): string {
    return this.thread.path;
  }

  /** Whether this process can take a call for `model` and `tools` as it is. */
  serves(options: Omit<CodexSessionOptions, "saved">): boolean {
    return (
      this.options.executable === options.executable &&
      this.options.model === options.model &&
      this.options.contextWindow === options.contextWindow &&
      this.options.tools.length === options.tools.length &&
      this.options.tools.every(
        ({ name }, index) => name === options.tools[index]!.name,
      )
    );
  }

  /** Adds `messages` to the session without asking the model anything. */
  async add(messages: Message[]): Promise<void> {
    const items = await this.options.provider.toResponsesInput(
      messages,
      messages.flatMap(({ content }) =>
        content.flatMap((block) =>
          // guard:allow-tool-result-only: only these answer a separate call.
          block.type === "tool_result" ? [block.tool_use_id] : [],
        ),
      ),
    );
    if (items.length > 0) {
      await this.server.request(
        "thread/inject_items",
        { threadId: this.threadId, items: items.map(toCodexItem) },
        z.unknown(),
      );
    }
  }

  async startTurn(): Promise<void> {
    const { turn } = await this.server.request(
      "turn/start",
      { threadId: this.threadId, input: [] },
      TurnSchema,
    );
    this.turnId = turn.id;
  }

  async startCompaction(): Promise<void> {
    await this.server.request(
      "thread/compact/start",
      { threadId: this.threadId },
      z.unknown(),
    );
  }

  /**
   * Answers the tool calls the model is waiting on, along with anything else
   * `messages` holds. Returns false when they do not answer every call.
   */
  async continueTurn(messages: Message[]): Promise<boolean> {
    const items = await this.options.provider.toResponsesInput(
      messages,
      this.awaitedCalls,
    );
    const outputs = new Map(
      items.flatMap((item) =>
        item.type === "function_call_output"
          ? [[item.call_id!, item.output!] as const]
          : [],
      ),
    );
    const rest = items.filter(({ type }) => type !== "function_call_output");
    if (
      this.awaitedCalls.length === 0 ||
      !this.awaitedCalls.every((callId) => outputs.has(callId)) ||
      rest.some(({ role }) => role !== "user")
    ) {
      return false;
    }
    const input = rest.flatMap(({ content }) => content ?? []).map(toUserInput);
    if (input.length > 0) {
      // Goes first: once the last tool is answered, Codex asks the model again.
      await this.server.request(
        "turn/steer",
        { threadId: this.threadId, expectedTurnId: this.turnId, input },
        z.unknown(),
      );
    }
    for (const [callId, text] of outputs) {
      this.toolResult(callId).resolve({ content: [{ type: "text", text }] });
    }
    this.awaitedCalls = [];
    return true;
  }

  /**
   * Relays the turn's model requests until the model calls tools or finishes.
   * `onAsked` runs once the session holds everything it was sent.
   */
  async receive(
    call: CodexCall,
    onAsked: () => void,
  ): Promise<ProviderResponse | undefined> {
    let reply: ProviderResponse | undefined;
    for (;;) {
      const event = await this.next(call.signal);
      if (event.type === "exited") {
        throw this.failure(event.message);
      }
      if (event.type === "turn_completed") {
        if (event.status !== "completed") {
          throw this.failure(event.message ?? `turn ${event.status}`);
        }
        return reply;
      }
      if (isCompaction(event.request)) {
        await this.relayCompaction(event.request, call);
        continue;
      }
      onAsked();
      const next = await this.relay(event.request, call, call.onEvent);
      reply = reply
        ? {
            ...next,
            content: [...reply.content, ...next.content],
            usage: sumUsage(reply.usage, next.usage),
          }
        : next;
      this.awaitedCalls = next.content.flatMap((block) =>
        block.type === "tool_use" ? [block.id] : [],
      );
      if (this.awaitedCalls.length > 0) {
        this.contextTokens = next.usage.inputTokens + next.usage.outputTokens;
        return reply;
      }
    }
  }

  /** Ends the process once Codex has saved the session. */
  async close(): Promise<void> {
    await this.server.close();
    this.gateway.close();
  }

  /**
   * Ends the process without finishing its turn, once the tool calls it waits
   * on are in its saved session. Codex saves a reply before starting its tools.
   */
  async kill(): Promise<void> {
    await this.until(
      () =>
        this.events.length > 0 ||
        this.awaitedCalls.every((callId) => this.startedCalls.has(callId)),
      AbortSignal.timeout(SETTLE_GRACE_MS),
    ).catch(() => {});
    this.server?.kill();
    await this.server?.exited;
    this.gateway.close();
  }

  private async openThread(): Promise<{ id: string; path: string }> {
    const { saved, model } = this.options;
    const settings = {
      model,
      cwd: codexHome(),
      approvalPolicy: "never",
      sandbox: "read-only",
      environments: [],
      baseInstructions: "",
      config: {
        mcp_servers: {
          [MCP_SERVER_NAME]: {
            url: this.gateway.mcpUrl,
            http_headers: { Authorization: `Bearer ${this.gateway.token}` },
            required: true,
            supports_parallel_tool_calls: true,
            // Vellum's agent loop already approved whatever it runs.
            default_tools_approval_mode: "approve",
            tool_timeout_sec: TOOL_TIMEOUT_SECONDS,
          },
        },
      },
    };
    if (!saved) {
      const { thread } = await this.server.request(
        "thread/start",
        // Keeps the whole session in one file, which Vellum can copy and cut.
        { ...settings, historyMode: "legacy" },
        ThreadSchema,
      );
      return thread;
    }
    const { threadId, forkFrom } = saved;
    const { thread } = await this.server.request(
      forkFrom ? "thread/fork" : "thread/resume",
      { ...settings, threadId, path: forkFrom, excludeTurns: true },
      ThreadSchema,
    );
    return thread;
  }

  /** Sends Codex's request to the model as Vellum's own, and its reply back. */
  private async relay(
    { body, headers, reply, fail }: ModelRequest,
    { systemPrompt, tools, config, signal }: CodexCall,
    onEvent: CodexCall["onEvent"],
  ): Promise<ProviderResponse> {
    const { provider } = this.options;
    const events: Array<{ type: string }> = [];
    const {
      reasoning: _reasoning,
      text: _text,
      tools: _tools,
      tool_choice: _toolChoice,
      ...rest
    } = body;
    try {
      const response = await provider.streamResponse(
        {
          ...rest,
          instructions: provider.toInstructions(systemPrompt ?? ""),
          // Codex adds its own developer notes, such as one on a model switch.
          input: fromCodexItems(
            body.input.filter(({ role }) => role !== "developer"),
            tools,
          ),
          ...(tools.length > 0
            ? {
                tools: provider.toResponsesTools(tools),
                tool_choice:
                  mapNeutralToolChoiceForResponses(config.tool_choice) ??
                  "auto",
              }
            : {}),
          ...provider.outputControls(
            body.model,
            { effort: config.effort, verbosity: config.verbosity },
            { reasoningSummary: true },
          ),
        },
        {
          onEvent,
          signal,
          headers: routingHeaders(headers),
          onStreamEvent: (event) => {
            const forwarded = toCodexEvent(event);
            if (forwarded) {
              events.push(forwarded);
            }
          },
        },
      );
      reply(events);
      return response;
    } catch (error) {
      fail();
      await this.turnEnd();
      throw error;
    }
  }

  private async relayCompaction(
    request: ModelRequest,
    call: CodexCall,
  ): Promise<void> {
    call.onEvent?.({ type: "context_compacting" });
    this.compaction = await this.relay(request, call, undefined);
    call.onEvent?.({ type: "context_compacted", response: this.compaction });
  }

  private toolResult(callId: string): Deferred<CallToolResult> {
    let result = this.toolResults.get(callId);
    if (!result) {
      result = Promise.withResolvers();
      this.toolResults.set(callId, result);
    }
    return result;
  }

  private failure(message: string): ProviderError {
    return new ProviderError(
      `Codex stopped: ${message}`,
      this.options.provider.name,
    );
  }

  private notify(method: string, params: unknown): void {
    if (method === "exited") {
      const { message } = ExitedSchema.parse(params);
      this.push({ type: "exited", message });
    } else if (method === "thread/tokenUsage/updated") {
      const usage = TokenUsageSchema.safeParse(params);
      if (usage.success) {
        this.contextTokens = usage.data.tokenUsage.last.totalTokens;
      }
    } else if (method === "turn/completed") {
      const completed = TurnCompletedSchema.safeParse(params);
      this.push({
        type: "turn_completed",
        status: completed.data?.turn.status ?? "unreadable",
        message: completed.data?.turn.error?.message,
      });
    }
  }

  private push(event: SessionEvent): void {
    this.events.push(event);
    this.wake?.();
  }

  private async next(signal?: AbortSignal): Promise<SessionEvent> {
    await this.until(() => this.events.length > 0, signal);
    return this.events.shift()!;
  }

  /** Waits for `ready`, checking again whenever Codex does something. */
  private async until(
    ready: () => boolean,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    while (!ready()) {
      signal?.throwIfAborted();
      const { promise, resolve } = Promise.withResolvers<void>();
      const wake = () => resolve();
      this.wake = wake;
      signal?.addEventListener("abort", wake, { once: true });
      await promise;
      signal?.removeEventListener("abort", wake);
    }
  }

  private async turnEnd(): Promise<void> {
    await this.until(
      () => this.events.some(({ type }) => type !== "model_request"),
      AbortSignal.timeout(SETTLE_GRACE_MS),
    ).catch(() => {});
  }
}

/** Only what Codex records. An unfinished reply still counts as a reply. */
function toCodexEvent(
  event: ResponsesStreamEvent,
): { type: string } | undefined {
  switch (event.type) {
    case "response.created":
      return event;
    case "response.output_item.done":
      return { ...event, ...(event.item && { item: toCodexItem(event.item) }) };
    case "response.completed":
    case "response.incomplete":
      return { ...event, type: "response.completed" };
    default:
      return undefined;
  }
}

function toUserInput(
  part: NonNullable<ResponsesInputItem["content"]>[number],
): Record<string, unknown> {
  return part.type === "input_image"
    ? { type: "image", url: part.image_url }
    : { type: "text", text: part.text, text_elements: [] };
}

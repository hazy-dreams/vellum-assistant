import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";

import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { getConfig } from "../../config/loader.js";
import type { Message } from "../../providers/types.js";
import {
  compactClaudeSession,
  type CompactClaudeSessionOptions,
} from "./compact.js";
import { ClaudeSdkSessionStore } from "./session.js";
import {
  CLAUDE_CACHE_MS,
  rememberSessionPrefix,
  type SessionPrefix,
} from "./session-prefix.js";

function user(text: string): Message {
  return { role: "user", content: [{ type: "text", text }] };
}

function assistant(text: string): Message {
  return { role: "assistant", content: [{ type: "text", text }] };
}

const exists = async (): Promise<boolean> => true;

interface Call {
  prompt: string[];
  options: Options;
}

/** Claude's side of `/compact`: the compaction events, then the PostCompact hook. */
function fakeClaude(
  outcome: { summary: string } | { error: string },
  calls: Call[],
): NonNullable<CompactClaudeSessionOptions["query"]> {
  return ({ prompt, options }) => {
    const call: Call = { prompt: [], options };
    calls.push(call);
    async function* events(): AsyncGenerator<SDKMessage> {
      for await (const message of prompt) {
        call.prompt.push(message.message.content);
      }
      yield {
        type: "system",
        subtype: "status",
        status: "compacting",
      } as unknown as SDKMessage;
      if ("error" in outcome) {
        yield {
          type: "system",
          subtype: "status",
          status: null,
          compact_result: "failed",
          compact_error: outcome.error,
        } as unknown as SDKMessage;
      } else {
        const hook = options.hooks?.PostCompact?.[0]?.hooks[0];
        await hook?.(
          {
            hook_event_name: "PostCompact",
            compact_summary: outcome.summary,
          } as never,
          undefined,
          { signal: new AbortController().signal },
        );
        yield {
          type: "system",
          subtype: "compact_boundary",
          compact_metadata: { trigger: "manual", pre_tokens: 100 },
        } as unknown as SDKMessage;
      }
      yield {
        type: "result",
        subtype: "success",
        is_error: false,
      } as unknown as SDKMessage;
    }
    return Object.assign(events(), { close: () => {} });
  };
}

let directory: string;
let previousSettings: ReturnType<typeof getConfig>["llm"]["claudeAgentSdk"];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "claude-compact-test-"));
  previousSettings = getConfig().llm.claudeAgentSdk;
  // An absolute fake executable; preflight is mocked, so nothing launches.
  getConfig().llm.claudeAgentSdk = {
    executablePath: "/tmp/claude-compact-fixture",
  };
});

afterEach(async () => {
  setSystemTime();
  getConfig().llm.claudeAgentSdk = previousSettings;
  await rm(directory, { recursive: true, force: true });
});

/** A conversation whose Claude session has seen `seen`. */
async function savedSession(seen: Message[]): Promise<string> {
  const store = new ClaudeSdkSessionStore(directory);
  const turn = await store.begin({
    requestId: "request",
    messages: seen.slice(0, -1),
    sessionExists: exists,
  });
  await store.complete(turn, seen);
  return turn.sessionId;
}

function run(
  messages: Message[],
  calls: Call[],
  overrides: Partial<CompactClaudeSessionOptions> = {},
) {
  return compactClaudeSession({
    conversationDir: directory,
    messages,
    model: "claude-model",
    query: fakeClaude({ summary: "Claude's summary" }, calls),
    preflight: async ({ executablePath }) => ({
      ok: true,
      executablePath,
      env: {},
    }),
    sessionExists: exists,
    ...overrides,
  });
}

describe("compactClaudeSession", () => {
  test("runs Claude's /compact on the saved session and returns its summary", async () => {
    const history = [
      user("One"),
      assistant("First answer"),
      user("Two"),
      assistant("Second answer"),
    ];
    const sessionId = await savedSession(history);
    const calls: Call[] = [];

    const result = await run([...history, user("/compact")], calls, {
      instructions: "Focus on the second answer.",
    });

    expect(result).toEqual({ summary: "Claude's summary", keepFrom: 3 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.prompt).toEqual(["/compact Focus on the second answer."]);
    expect(calls[0]!.options).toMatchObject({
      resume: sessionId,
      model: "claude-model",
      tools: [],
      verbatimPrompts: false,
      systemPrompt: { type: "custom", prompt: "", snapshot: false },
    });
  });

  const livePrefix: SessionPrefix = {
    model: "claude-model",
    effort: "high",
    systemPrompt: "Assistant instructions",
    tools: [
      {
        name: "example_tool",
        description: "Example",
        input_schema: { type: "object", properties: {} },
      },
    ],
  };

  test("repeats the last turn's prompt and tools so Claude rereads its cache", async () => {
    const history = [user("One"), assistant("Answer")];
    rememberSessionPrefix(await savedSession(history), livePrefix);
    const calls: Call[] = [];

    await run(history, calls);

    expect(calls[0]!.options).toMatchObject({
      model: "claude-model",
      effort: "high",
      systemPrompt: {
        type: "custom",
        prompt: "Assistant instructions",
        snapshot: false,
      },
      toolAliases: { example_tool: "mcp__vellum__example_tool" },
    });
  });

  test("lists the tools but never runs one", async () => {
    const history = [user("One"), assistant("Answer")];
    rememberSessionPrefix(await savedSession(history), livePrefix);
    const compact = fakeClaude({ summary: "Claude's summary" }, []);
    let listed: string[] = [];
    let outcome: unknown;

    await run(history, [], {
      query: ({ prompt, options }) => {
        const inner = compact({ prompt, options });
        async function* events(): AsyncGenerator<SDKMessage> {
          const server = options.mcpServers?.vellum;
          if (server?.type !== "sdk") {
            throw new Error("Missing tool server");
          }
          const client = new Client({ name: "compact-test", version: "1.0.0" });
          const [near, far] = InMemoryTransport.createLinkedPair();
          await Promise.all([
            server.instance.connect(far),
            client.connect(near),
          ]);
          listed = (await client.listTools()).tools.map(({ name }) => name);
          outcome = await client.callTool({
            name: "example_tool",
            arguments: {},
            _meta: { "claudecode/toolUseId": "call-1" },
          });
          yield* inner;
        }
        return Object.assign(events(), { close: () => {} });
      },
    });

    expect(listed).toEqual(["example_tool"]);
    expect(outcome).toMatchObject({ isError: true });
  });

  test("sends no prompt or tools when there is no cache left to match", async () => {
    const history = [user("One"), assistant("Answer")];
    const sessionId = await savedSession(history);
    const calls: Call[] = [];

    // The cache belongs to the model that wrote it.
    rememberSessionPrefix(sessionId, livePrefix);
    await run(history, calls, { model: "other-model" });

    setSystemTime(Date.now() + CLAUDE_CACHE_MS);
    await run(history, calls);

    expect(calls.map(({ options }) => options.model)).toEqual([
      "other-model",
      "claude-model",
    ]);
    for (const { options } of calls) {
      expect(options.systemPrompt).toMatchObject({ prompt: "" });
      expect(options.toolAliases).toEqual({});
      expect(options.effort).toBeUndefined();
    }
  });

  test("keeps everything Claude has not seen yet", async () => {
    const seen = [user("One"), assistant("Claude answered")];
    await savedSession(seen);
    const calls: Call[] = [];

    const result = await run(
      [
        ...seen,
        user("Asked another model"),
        assistant("Another model answered"),
        user("/compact"),
      ],
      calls,
    );

    // Starts at Claude's last message, not the other model's answer, so the
    // next turn still sends Claude the turns it missed.
    expect(result?.keepFrom).toBe(1);
  });

  test("keeps the caller's tail when it starts earlier", async () => {
    const history = [
      user("One"),
      assistant("First answer"),
      user("Two"),
      assistant("Second answer"),
    ];
    await savedSession(history);

    const result = await run(history, [], { keepFrom: 2 });

    expect(result?.keepFrom).toBe(2);
  });

  test("has nothing to compact before Claude starts a session", async () => {
    const calls: Call[] = [];

    expect(await run([user("Hello")], calls)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  test("has nothing to compact once Claude's transcript is gone", async () => {
    await savedSession([user("One"), assistant("Answer")]);
    const calls: Call[] = [];

    const result = await run([user("One"), assistant("Answer")], calls, {
      sessionExists: async () => false,
    });

    expect(result).toBeNull();
    expect(calls).toHaveLength(0);
  });

  test("leaves history to Vellum's compactor once Claude's last block is gone", async () => {
    await savedSession([user("One"), assistant("Claude answered")]);
    const calls: Call[] = [];

    // Another model's compaction summarized Claude's last reply away, so
    // Claude's summary could not say what it covers.
    const result = await run(
      [user("Summary of earlier turns"), assistant("Another model answered")],
      calls,
    );

    expect(result).toBeNull();
    expect(calls).toHaveLength(0);
  });

  test("reports Claude's compaction error", async () => {
    const history = [user("One"), assistant("Answer")];
    await savedSession(history);

    await expect(
      run(history, [], {
        query: fakeClaude({ error: "Not enough messages to compact." }, []),
      }),
    ).rejects.toThrow(
      "Claude could not compact this conversation: Not enough messages to compact.",
    );
  });

  test("reports a failed sign-in check without running Claude", async () => {
    const history = [user("One"), assistant("Answer")];
    await savedSession(history);
    const calls: Call[] = [];

    await expect(
      run(history, calls, {
        preflight: async () => ({
          ok: false,
          reason: "subscription_required",
          message: "Sign in to Claude Code.",
        }),
      }),
    ).rejects.toThrow("Sign in to Claude Code.");
    expect(calls).toHaveLength(0);
  });
});

import type {
  Options,
  Query,
  SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";

import { getConfig } from "../../config/loader.js";
import type { Message } from "../../providers/types.js";
import { ProviderError } from "../../util/errors.js";
import { getSandboxWorkingDir } from "../../util/platform.js";
import { harnessTailStart } from "../harness-compaction.js";
import { preflightClaudeSdkAuth } from "./auth.js";
import {
  claudeSdkIsolationOptions,
  claudeSessionExists,
  resolveClaudeExecutable,
} from "./launch.js";
import { ClaudeSdkSessionStore } from "./session.js";
import { cachedSessionPrefix, sessionPrefixOptions } from "./session-prefix.js";
import { claudeSdkTimeoutEnvironment } from "./timeout.js";
import { createClaudeSdkToolBridge } from "./tools.js";

export interface ClaudeSessionCompaction {
  /** Claude's summary of its session. */
  summary: string;
  /**
   * First message Vellum keeps verbatim: never past the last block Claude
   * saw, so the next turn still finds it and sends only what came after.
   */
  keepFrom: number;
}

export interface CompactClaudeSessionOptions {
  conversationDir: string;
  messages: Message[];
  model: string;
  /** What Claude's summary should focus on, as with `/compact <instructions>`. */
  instructions?: string;
  /** The first message the caller wants kept verbatim. Defaults to the last exchange. */
  keepFrom?: number;
  signal?: AbortSignal;
  /** Injectable transport for tests; production uses the pinned SDK. */
  query?: (params: {
    prompt: AsyncIterable<{
      type: "user";
      message: { role: "user"; content: string };
      parent_tool_use_id: null;
    }>;
    options: Options;
  }) => Pick<Query, "close"> & AsyncIterable<SDKMessage>;
  preflight?: typeof preflightClaudeSdkAuth;
  sessionExists?: (sessionId: string, cwd: string) => Promise<boolean>;
}

const NO_TOOLS = "Compaction runs no tools.";

const failed = (message: string): ProviderError =>
  new ProviderError(message, "claude-agent-sdk");

/**
 * Runs Claude's own `/compact` on the conversation's Claude session, which
 * owns the history Claude continues from. Returns null when there is nothing
 * of Claude's to save: Claude has no session for the conversation, or the
 * last block it saw is gone from history (another model's compaction
 * summarized it away), so it is unknown which messages Claude's summary
 * would cover.
 */
export async function compactClaudeSession(
  options: CompactClaudeSessionOptions,
): Promise<ClaudeSessionCompaction | null> {
  const cwd = getSandboxWorkingDir();
  const saved = await new ClaudeSdkSessionStore(
    options.conversationDir,
  ).savedSession(options.messages);
  if (
    saved?.lastSeenMessage === undefined ||
    !(await (options.sessionExists ?? claudeSessionExists)(
      saved.sessionId,
      cwd,
    ))
  ) {
    return null;
  }
  const executablePath = resolveClaudeExecutable();
  if (!executablePath) {
    throw failed(
      "Install Claude Code and sign in on the computer running this assistant, then select Claude subscription again.",
    );
  }
  const controller = new AbortController();
  const abort = (): void => controller.abort(options.signal?.reason);
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) {
    abort();
  }
  const prefix = cachedSessionPrefix(saved.sessionId, options.model) ?? {
    model: options.model,
    systemPrompt: "",
    tools: [],
  };
  // The tools are listed only because the cache covers them.
  const bridge = createClaudeSdkToolBridge({
    tools: prefix.tools,
    toolExecutor: async () => ({ content: NO_TOOLS, isError: true }),
    signal: controller.signal,
  });
  try {
    const auth = await (options.preflight ?? preflightClaudeSdkAuth)({
      executablePath,
      cwd,
      signal: controller.signal,
    });
    if (!auth.ok) {
      throw failed(auth.message);
    }
    const command = ["/compact", options.instructions?.trim()]
      .filter(Boolean)
      .join(" ");
    let summary: string | undefined;
    let error: string | undefined;
    const sdk =
      options.query ?? (await import("@anthropic-ai/claude-agent-sdk")).query;
    const query = sdk({
      prompt: (async function* () {
        yield {
          type: "user" as const,
          message: { role: "user" as const, content: command },
          parent_tool_use_id: null,
        };
      })(),
      options: {
        pathToClaudeCodeExecutable: auth.executablePath,
        cwd,
        env: {
          ...auth.env,
          ...claudeSdkTimeoutEnvironment(
            getConfig().timeouts.providerStreamTimeoutSec * 1000,
          ),
        },
        abortController: controller,
        resume: saved.sessionId,
        ...sessionPrefixOptions(prefix, bridge),
        ...claudeSdkIsolationOptions(),
        // `/compact` is a Claude Code command, so it must not be sent verbatim.
        verbatimPrompts: false,
        permissionMode: "default",
        canUseTool: async () => ({
          behavior: "deny",
          message: NO_TOOLS,
        }),
        hooks: {
          PostCompact: [
            {
              hooks: [
                async (input) => {
                  if (input.hook_event_name === "PostCompact") {
                    summary = input.compact_summary;
                  }
                  return {};
                },
              ],
            },
          ],
        },
      },
    });
    try {
      for await (const event of query) {
        if (
          event.type === "system" &&
          event.subtype === "status" &&
          event.compact_result === "failed"
        ) {
          error = event.compact_error;
        } else if (event.type === "result" && event.is_error) {
          error ??= event.subtype;
        }
      }
    } finally {
      query.close();
    }
    if (controller.signal.aborted) {
      throw failed("Compaction cancelled.");
    }
    if (!summary?.trim()) {
      throw failed(
        `Claude could not compact this conversation${error ? `: ${error}` : "."}`,
      );
    }
    return {
      summary,
      keepFrom: Math.min(
        options.keepFrom ?? harnessTailStart(options.messages),
        saved.lastSeenMessage,
      ),
    };
  } finally {
    await bridge.dispose();
    options.signal?.removeEventListener("abort", abort);
  }
}

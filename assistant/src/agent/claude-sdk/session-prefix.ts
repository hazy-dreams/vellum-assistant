import type { Options } from "@anthropic-ai/claude-agent-sdk";

import type { ToolDefinition } from "../../providers/types.js";
import { resolveClaudeSdkInferenceOptions } from "./inference-options.js";
import {
  CLAUDE_SDK_MCP_SERVER_NAME,
  type ClaudeSdkToolBridge,
} from "./tools.js";

/** How long Claude can reread a conversation from its cache after a request. */
export const CLAUDE_CACHE_MS = 60 * 60 * 1000;

/**
 * What a Claude request sends ahead of the conversation. Claude's cache only
 * matches a request that repeats all of it exactly.
 */
export interface SessionPrefix {
  model: string;
  effort?: unknown;
  thinking?: unknown;
  systemPrompt: string;
  tools: ToolDefinition[];
}

const prefixes = new Map<string, { prefix: SessionPrefix; sentAt: number }>();

const isCached = (sentAt: number): boolean =>
  Date.now() - sentAt < CLAUDE_CACHE_MS;

/** Keeps what the session's last turn sent for as long as Claude caches it. */
export function rememberSessionPrefix(
  sessionId: string,
  prefix: SessionPrefix,
): void {
  for (const [id, { sentAt }] of prefixes) {
    if (!isCached(sentAt)) {
      prefixes.delete(id);
    }
  }
  prefixes.set(sessionId, { prefix, sentAt: Date.now() });
}

/** The prefix `model` can still reread the session from cache with, if any. */
export function cachedSessionPrefix(
  sessionId: string,
  model: string,
): SessionPrefix | undefined {
  const last = prefixes.get(sessionId);
  return last && isCached(last.sentAt) && last.prefix.model === model
    ? last.prefix
    : undefined;
}

/** The query options that make up `prefix`, with its tools served by `bridge`. */
export function sessionPrefixOptions(
  prefix: SessionPrefix,
  bridge: ClaudeSdkToolBridge,
): Pick<
  Options,
  | "model"
  | "effort"
  | "thinking"
  | "systemPrompt"
  | "tools"
  | "toolAliases"
  | "mcpServers"
> {
  return {
    model: prefix.model,
    ...resolveClaudeSdkInferenceOptions(prefix),
    // Never record a prompt for the session: each turn sends Vellum's own.
    systemPrompt: {
      type: "custom",
      prompt: prefix.systemPrompt,
      snapshot: false,
    },
    tools: [],
    toolAliases: Object.fromEntries(
      prefix.tools.flatMap(({ name }) => {
        const sdkName = bridge.toSdkName(name);
        return sdkName ? [[name, sdkName]] : [];
      }),
    ),
    mcpServers: { [CLAUDE_SDK_MCP_SERVER_NAME]: bridge.server },
  };
}

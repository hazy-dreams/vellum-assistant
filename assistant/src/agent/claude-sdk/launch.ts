import type { Options } from "@anthropic-ai/claude-agent-sdk";

import { getConfig } from "../../config/loader.js";

/** The configured Claude Code executable, else `claude` on PATH. */
export function resolveClaudeExecutable(): string | null {
  return getConfig().llm.claudeAgentSdk?.executablePath ?? Bun.which("claude");
}

/** Whether Claude still has the session's transcript. */
export async function claudeSessionExists(
  sessionId: string,
  cwd: string,
): Promise<boolean> {
  const { getSessionInfo } = await import("@anthropic-ai/claude-agent-sdk");
  return (await getSessionInfo(sessionId, { dir: cwd })) !== undefined;
}

/** Window range Claude Code accepts for `autoCompactWindow`. */
const MIN_AUTO_COMPACT_WINDOW = 100_000;
const MAX_AUTO_COMPACT_WINDOW = 1_000_000;
/** Claude sessions hold conversation history, so they outlive Claude's 30-day default. */
const TRANSCRIPT_RETENTION_DAYS = 36_500;

/**
 * Keeps Claude Code from loading settings, MCP servers, hooks, skills, plugins
 * or auto memory that Vellum did not pass it. With `contextBudget`, Claude
 * compacts its session when it fills that many input tokens.
 */
export function claudeSdkIsolationOptions(
  contextBudget?: number,
): Pick<
  Options,
  "strictMcpConfig" | "settingSources" | "settings" | "skills" | "plugins"
> {
  return {
    strictMcpConfig: true,
    settingSources: [],
    settings: {
      disableAllHooks: true,
      autoMemoryEnabled: false,
      cleanupPeriodDays: TRANSCRIPT_RETENTION_DAYS,
      ...(contextBudget !== undefined
        ? {
            autoCompactEnabled: true,
            autoCompactWindow: Math.min(
              MAX_AUTO_COMPACT_WINDOW,
              Math.max(MIN_AUTO_COMPACT_WINDOW, Math.floor(contextBudget)),
            ),
          }
        : {}),
    },
    skills: [],
    plugins: [],
  };
}

import type { Options } from "@anthropic-ai/claude-agent-sdk";

import { getConfig } from "../../config/loader.js";

/** The configured Claude Code executable, else `claude` on PATH. */
export function resolveClaudeExecutable(): string | null {
  return getConfig().llm.claudeAgentSdk?.executablePath ?? Bun.which("claude");
}

/**
 * Keeps Claude Code from loading settings, MCP servers, hooks, skills, plugins
 * or auto memory that Vellum did not pass it.
 */
export function claudeSdkIsolationOptions(): Pick<
  Options,
  "strictMcpConfig" | "settingSources" | "settings" | "skills" | "plugins"
> {
  return {
    strictMcpConfig: true,
    settingSources: [],
    settings: { disableAllHooks: true, autoMemoryEnabled: false },
    skills: [],
    plugins: [],
  };
}

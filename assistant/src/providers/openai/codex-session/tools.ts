import type { Tool } from "@modelcontextprotocol/sdk/types.js";

import { hash } from "../../../agent/session-anchor.js";
import type { ToolDefinition } from "../../types.js";
import type { ResponsesInputItem } from "../responses-provider.js";

export const MCP_SERVER_NAME = "vellum";
const NAMESPACE = `mcp__${MCP_SERVER_NAME}`;

/** Codex rewrites longer names, or names with other characters. */
const CODEX_NAME = /^[A-Za-z0-9_]{1,48}$/;

/** The name Codex knows a Vellum tool by. The model only sees Vellum's. */
function codexToolName(name: string): string {
  return CODEX_NAME.test(name)
    ? name
    : `${name.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 36)}_${hash(name).slice(0, 10)}`;
}

/**
 * Tools for Codex to route calls by. The model gets Vellum's own definitions,
 * so these carry nothing else.
 */
export function toMcpTools(tools: ToolDefinition[]): Tool[] {
  return tools.map(({ name }) => ({
    name: codexToolName(name),
    inputSchema: { type: "object" as const },
  }));
}

/** Points a model tool call at Vellum's tools inside Codex. */
export function toCodexItem<T extends { type?: string; name?: unknown }>(
  item: T,
): T {
  return item.type === "function_call" && typeof item.name === "string"
    ? { ...item, name: codexToolName(item.name), namespace: NAMESPACE }
    : item;
}

/** Undoes {@link toCodexItem} for the tools the model is offered. */
export function fromCodexItems(
  items: Array<{ type: string } & Record<string, unknown>>,
  tools: ToolDefinition[],
): ResponsesInputItem[] {
  const names = new Map(tools.map(({ name }) => [codexToolName(name), name]));
  return items.map(({ namespace, ...item }) =>
    namespace === NAMESPACE && typeof item.name === "string"
      ? { ...item, name: names.get(item.name) ?? item.name }
      : namespace === undefined
        ? item
        : { ...item, namespace },
  );
}

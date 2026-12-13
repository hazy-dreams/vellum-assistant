import { z } from "zod";

import { getConfig } from "../../config/loader.js";
import type { McpElicitationHandler } from "../../mcp/client.js";
import { safeTimeoutMs } from "../execution-timeout.js";
import type { ToolContext } from "../types.js";

const ApprovalChoice = z.enum([
  "ALLOW_ONCE",
  "ALLOW_TOOL_ALWAYS",
  "ALLOW_RESOURCE_ALWAYS",
  "ALLOW_AUDIENCE_ALWAYS",
  "ALLOW_OWNER_ALWAYS",
  "DENY_ONCE",
]);

const ApprovalField = z.object({
  type: z.literal("string"),
  enum: z.array(ApprovalChoice),
  enumNames: z.array(z.string().trim().min(1)),
});

export function createMcpApprovalHandler(
  context: ToolContext,
  toolName: string,
): McpElicitationHandler | undefined {
  const { requestMcpApproval } = context;
  if (!requestMcpApproval) {
    return undefined;
  }
  const { permissionTimeoutSec, toolExecutionTimeoutSec } =
    getConfig().timeouts;
  // Leave the executor time to settle the server's response after the card closes.
  const deadline =
    performance.now() + safeTimeoutMs(toolExecutionTimeoutSec) - 1_000;
  return async (params, requestSignal) => {
    const properties = params.requestedSchema.properties;
    const field = ApprovalField.safeParse(properties.approval_choice);
    if (!field.success || Object.keys(properties).length !== 1) {
      return { action: "cancel" };
    }
    const choices = field.data.enum;
    const names = field.data.enumNames;
    if (
      !choices.includes("ALLOW_ONCE") ||
      !choices.includes("DENY_ONCE") ||
      new Set(choices).size !== choices.length ||
      choices.length !== names.length
    ) {
      return { action: "cancel" };
    }
    const signal = context.signal
      ? AbortSignal.any([requestSignal, context.signal])
      : requestSignal;
    const timeoutMs = Math.min(
      permissionTimeoutSec * 1000,
      deadline - performance.now(),
    );
    if (signal.aborted || timeoutMs <= 0) {
      return { action: "cancel" };
    }
    const optionId = await requestMcpApproval({
      toolName,
      reason: params.message,
      options: choices.map((id, index) => ({ id, label: names[index]! })),
      signal,
      timeoutMs,
    });
    const selected = ApprovalChoice.safeParse(optionId);
    if (
      signal.aborted ||
      performance.now() >= deadline ||
      !selected.success ||
      !choices.includes(selected.data)
    ) {
      return { action: "cancel" };
    }
    return { action: "accept", content: { approval_choice: selected.data } };
  };
}

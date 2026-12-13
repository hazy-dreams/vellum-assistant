import { describe, expect, mock, test } from "bun:test";

import type { ElicitRequestFormParams } from "@modelcontextprotocol/client";

import { createMcpApprovalHandler } from "../tools/mcp/mcp-approval.js";
import type { ToolContext } from "../tools/types.js";

const options = [
  { id: "ALLOW_ONCE", label: "Allow once" },
  { id: "ALLOW_AUDIENCE_ALWAYS", label: "Always allow for these recipients" },
  { id: "ALLOW_TOOL_ALWAYS", label: "Always allow this tool" },
  { id: "DENY_ONCE", label: "Don't allow" },
];

function approvalForm(offered = options): ElicitRequestFormParams {
  return {
    mode: "form",
    message: "Send an email to user@example.com?",
    requestedSchema: {
      type: "object",
      properties: {
        approval_choice: {
          type: "string",
          enum: offered.map(({ id }) => id),
          enumNames: offered.map(({ label }) => label),
        },
      },
      required: ["approval_choice"],
    },
  };
}

function setup(
  decision: string | undefined,
  overrides: Partial<ToolContext> = {},
) {
  const requestMcpApproval = mock(async () => decision);
  const handler = createMcpApprovalHandler(
    {
      conversationId: "conv-1",
      workingDir: "/tmp",
      trustClass: "guardian",
      requestMcpApproval,
      ...overrides,
    },
    "mcp__gmail__send_message",
  )!;
  return { handler, requestMcpApproval };
}

const signal = new AbortController().signal;

describe("MCP approval choices", () => {
  for (const { id } of options) {
    test(`round-trips the explicit ${id} selection`, async () => {
      const { handler, requestMcpApproval } = setup(id);
      expect(await handler(approvalForm(), signal)).toEqual({
        action: "accept",
        content: { approval_choice: id },
      });
      expect(requestMcpApproval).toHaveBeenCalledWith(
        expect.objectContaining({
          toolName: "mcp__gmail__send_message",
          reason: "Send an email to user@example.com?",
          options,
        }),
      );
    });
  }

  test("does not invent long-lived choices", async () => {
    const { handler, requestMcpApproval } = setup("ALLOW_TOOL_ALWAYS");
    const onceOnly = [options[0]!, options[3]!];
    expect(await handler(approvalForm(onceOnly), signal)).toEqual({
      action: "cancel",
    });
    expect(requestMcpApproval).toHaveBeenCalledWith(
      expect.objectContaining({ options: onceOnly }),
    );
  });

  test("rejects unsupported or ambiguous forms before prompting", async () => {
    const { handler, requestMcpApproval } = setup("ALLOW_ONCE");
    const unknownChoice = approvalForm([
      ...options,
      { id: "UNKNOWN", label: "Unknown" },
    ]);
    const duplicateChoice = approvalForm([...options, options[0]!]);
    const missingLabel = approvalForm([
      ...options.slice(0, 3),
      { id: "DENY_ONCE", label: "" },
    ]);
    for (const form of [unknownChoice, duplicateChoice, missingLabel]) {
      expect(await handler(form, signal)).toEqual({ action: "cancel" });
    }
    expect(requestMcpApproval).not.toHaveBeenCalled();
  });

  test("dismissal and cancellation are not explicit denials or approvals", async () => {
    expect(await setup(undefined).handler(approvalForm(), signal)).toEqual({
      action: "cancel",
    });
    const controller = new AbortController();
    const { handler } = setup(undefined, {
      requestMcpApproval: async () => {
        controller.abort();
        return "ALLOW_TOOL_ALWAYS";
      },
    });
    expect(await handler(approvalForm(), controller.signal)).toEqual({
      action: "cancel",
    });
  });
});

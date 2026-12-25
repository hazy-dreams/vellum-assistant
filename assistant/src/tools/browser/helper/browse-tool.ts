/** Hands a web task to a browsing helper that works in the background. */

import { RiskLevel } from "../../../permissions/types.js";
import { resolveScheduleTimezone } from "../../../schedule/schedule-timezone.js";
import { SUBAGENT_ROLE_REGISTRY } from "../../../subagent/types.js";
import { truncate } from "../../../util/truncate.js";
import { isAbortLikeError, throwIfCancelled } from "../../shared/abort.js";
import {
  invalidToolInputResult,
  toToolInputSchema,
} from "../../shared/zod-tool-schema.js";
import type {
  ToolContext,
  ToolDefinition,
  ToolExecutionResult,
} from "../../types.js";
import {
  closeUnusedHelperPages,
  createHelperPage,
  holdHelperPage,
  releaseHelperPage,
} from "./helper-pages.js";
import { browseInputSchema } from "./input-schemas.js";

const MAX_LABEL_CHARS = 60;

function describeToday(): string {
  const timeZone = resolveScheduleTimezone(null) ?? undefined;
  const format = new Intl.DateTimeFormat("en-US", {
    dateStyle: "full",
    timeZone,
  });
  return `Today is ${format.format()} (${format.resolvedOptions().timeZone}).`;
}

export const browseTool = {
  name: "browse",
  description:
    "Hand a web task to a browsing helper: finding something out on live sites, comparing products or flights, filling a cart or a form. It works in the background in its own browser, without the user's logins, and stops before paying or placing an order. You are told when it finishes and get a reference to the page it left open, so you can check the result there before reporting it. Use this by default when a task needs a real browser; use web_search and web_fetch when reading a page is enough, and `assistant browser` when you need the user's own browser or a saved login.",
  category: "browser",
  executionTarget: "sandbox",
  defaultRiskLevel: RiskLevel.Low,
  input_schema: toToolInputSchema(browseInputSchema, {
    advertiseRequired: ["task", "activity"],
  }),

  async execute(
    input: Record<string, unknown>,
    context: ToolContext,
  ): Promise<ToolExecutionResult> {
    const parsed = browseInputSchema.safeParse(input);
    if (!parsed.success) {
      return invalidToolInputResult("browse", parsed.error);
    }
    const task = parsed.data.task?.trim();
    if (!task) {
      return { content: '"task" is required.', isError: true };
    }
    if (context.trustClass !== "guardian") {
      return {
        content:
          "Browsing helpers only work for the assistant's owner. This request came from someone else.",
        isError: true,
      };
    }
    const { sendToClient } = context;
    if (!sendToClient) {
      return {
        content: "No client connected, so no helper can be started.",
        isError: true,
      };
    }
    throwIfCancelled(context);

    const existing = parsed.data.page?.trim();
    if (existing) {
      const state = holdHelperPage(existing);
      if (state !== "open") {
        return {
          content:
            state === "busy"
              ? `A helper is still working on page "${existing}". Wait for it to finish, or stop it first.`
              : `Page "${existing}" is no longer open. Start again without "page".`,
          isError: true,
        };
      }
    }
    const page = existing || createHelperPage();
    const label = truncate(task.replace(/\s+/g, " "), MAX_LABEL_CHARS);

    // Loaded here because the subagent manager itself loads the tool list.
    const { getSubagentManager, SubagentSpawnCancelledError } =
      await import("../../../subagent/index.js");
    try {
      await closeUnusedHelperPages();
      const subagentId = await getSubagentManager().spawn(
        {
          parentConversationId: context.conversationId,
          label,
          objective: task,
          requestText: [
            describeToday(),
            ...(existing
              ? [
                  "The page is already open where an earlier helper left it. Start with extract or snapshot.",
                ]
              : []),
            "",
            task,
          ].join("\n"),
          role: "browser",
          systemPromptOverride:
            SUBAGENT_ROLE_REGISTRY.browser.systemPromptPreamble,
          sendResultToUser: false,
          browserPage: page,
          ...(context.cronRunId ? { cronRunId: context.cronRunId } : {}),
          ...(context.toolUseId ? { parentToolUseId: context.toolUseId } : {}),
        },
        sendToClient,
        context.signal ? { signal: context.signal } : undefined,
      );
      return {
        content: JSON.stringify({
          subagentId,
          label,
          page,
          status: "pending",
          message:
            "A browsing helper is on it. You will be notified when it finishes, so do not poll for it. Carry on with anything else.",
        }),
        isError: false,
      };
    } catch (err) {
      releaseHelperPage(page);
      if (err instanceof SubagentSpawnCancelledError) {
        return {
          content: "No helper was started: this turn was stopped first.",
          isError: false,
        };
      }
      if (isAbortLikeError(err)) {
        throw err;
      }
      return {
        content: `Could not start a browsing helper: ${err instanceof Error ? err.message : String(err)}`,
        isError: true,
      };
    }
  },
} satisfies ToolDefinition;

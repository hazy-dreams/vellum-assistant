import { describe, expect, mock, test } from "bun:test";

import type { ChannelId } from "../channels/types.js";
import type { Conversation } from "../daemon/conversation.js";
import type { ChannelCapabilities } from "../daemon/conversation-runtime-assembly.js";
import type { PermissionPrompter } from "../permissions/prompter.js";
import type { SecretPrompter } from "../permissions/secret-prompter.js";
import * as pending from "../runtime/pending-interactions.js";
import { resolvePendingQuestion } from "../runtime/question-resolution.js";
import type { ToolExecutor } from "../tools/executor.js";
import type { ToolContext, ToolExecutionResult } from "../tools/types.js";

const actualHub = await import("../runtime/assistant-event-hub.js");
mock.module("../runtime/assistant-event-hub.js", () => ({
  ...actualHub,
  broadcastMessage: mock(() => {}),
}));

mock.module("../daemon/conversation-surfaces.js", () => ({
  refreshSurfacesForApp: mock(() => {}),
  surfaceProxyResolver: mock(() =>
    Promise.resolve({ content: "", isError: false }),
  ),
}));

mock.module("../services/published-app-updater.js", () => ({
  updatePublishedAppDeployment: mock(() => Promise.resolve()),
}));

mock.module("../tools/browser/browser-screencast.js", () => ({
  registerConversationSender: mock(() => {}),
}));

mock.module("../apps/app-store.js", () => ({
  getApp: mock(() => null),
  getAppDirPath: mock(() => "/tmp/test-apps/dummy"),
  getAppsDir: mock(() => "/tmp/test-apps"),
  resolveAppIdByDirName: mock(() => null),
  resolveAppIdFromPath: mock(() => null),
}));

const actualBindings =
  await import("../persistence/external-conversation-store.js");
mock.module("../persistence/external-conversation-store.js", () => ({
  ...actualBindings,
  getBindingByConversation: () => null,
}));

import { createSurfaceMutex } from "../daemon/conversation-surfaces.js";
import { createToolExecutor } from "../daemon/conversation-tool-setup.js";
import { asConversation } from "./helpers/mock-conversation.js";

/** Build a minimal Conversation stub. */
function makeCtx(overrides: Partial<Conversation> = {}): Conversation {
  return asConversation({
    conversationId: "conv-test",
    currentRequestId: "req-1",
    workingDir: "/tmp/test",
    getTurnActorPrincipalId: () => undefined,
    abortController: null,
    emit: mock(() => {}),
    pendingSurfaceActions: new Map(),
    lastSurfaceAction: new Map(),
    surfaceState: new Map(),
    surfaceUndoStacks: new Map(),
    accumulatedSurfaceState: new Map(),
    surfaceActionRequestIds: new Set<string>(),
    currentTurnSurfaces: [],
    isProcessing: () => false,
    enqueueMessage: () => ({ queued: false, requestId: "r" }),
    getQueueDepth: () => 0,
    processMessage: async () => "",
    withSurface: createSurfaceMutex(),
    ...overrides,
  });
}

async function contextFor(
  channel: ChannelId = "vellum",
  trustClass: "guardian" | "trusted_contact" = "guardian",
  isInteractive = true,
) {
  let captured: ToolContext | undefined;
  const executor = {
    execute: async (
      _name: string,
      _input: Record<string, unknown>,
      context: ToolContext,
    ): Promise<ToolExecutionResult> => {
      captured = context;
      return { content: "ok", isError: false };
    },
  } as unknown as ToolExecutor;
  const caps: ChannelCapabilities = {
    channel,
    dashboardCapable: false,
    supportsDynamicUi: channel === "vellum",
    supportsVoiceInput: false,
  };
  const ctx = makeCtx({
    currentTurnChannelCapabilities: caps,
    currentTurnIsNonInteractive: !isInteractive,
    getTurnOrRestingTrust: () => ({ sourceChannel: channel, trustClass }),
  });
  const run = createToolExecutor(
    executor,
    {} as PermissionPrompter,
    {} as SecretPrompter,
    ctx,
  );
  await run("mcp__gmail__send_message", {}, undefined, "tu-1");
  return captured!;
}

const request = {
  toolName: "mcp__gmail__send_message",
  reason: "Send an email to user@example.com?",
  options: [
    { id: "ALLOW_ONCE", label: "Allow once" },
    { id: "ALLOW_TOOL_ALWAYS", label: "Always allow this tool" },
    { id: "DENY_ONCE", label: "Don't allow" },
  ],
  signal: new AbortController().signal,
  timeoutMs: 1000,
};

function parkedRequest() {
  const parked = pending.getByConversation("conv-test");
  expect(parked).toHaveLength(1);
  return parked[0]!;
}

describe("ToolContext.requestMcpApproval", () => {
  test("parks an in-app prompt and accepts only a submitted option", async () => {
    const context = await contextFor();
    const promise = context.requestMcpApproval!(request);
    const parked = parkedRequest();
    expect(parked.toolUseId).toBe("tu-1");
    expect(parked.questionDetails?.entries[0]).toMatchObject({
      question: request.toolName,
      description: request.reason,
      options: request.options,
    });
    expect(
      resolvePendingQuestion(parked.requestId, {
        kind: "submit",
        submissions: [
          { questionId: "q1", kind: "option", optionId: "NOT_OFFERED" },
        ],
      }).status,
    ).toBe("invalid");
    expect(
      resolvePendingQuestion(parked.requestId, {
        kind: "submit",
        submissions: [
          { questionId: "q1", kind: "option", optionId: "ALLOW_TOOL_ALWAYS" },
        ],
      }).status,
    ).toBe("resolved");
    expect(await promise).toBe("ALLOW_TOOL_ALWAYS");
  });

  test("does not treat a chat reply as an approval, even if it names an option", async () => {
    const context = await contextFor();
    const promise = context.requestMcpApproval!(request);
    resolvePendingQuestion(parkedRequest().requestId, {
      kind: "chat_reply",
      text: "ALLOW_TOOL_ALWAYS",
    });
    expect(await promise).toBeUndefined();
  });

  test("a channel with question cards parks the reason as the question", async () => {
    const context = await contextFor("imessage");
    const promise = context.requestMcpApproval!(request);
    const parked = parkedRequest();
    expect(parked.questionDetails?.entries[0]).toMatchObject({
      question: request.reason,
      options: request.options,
    });
    expect(
      resolvePendingQuestion(parked.requestId, {
        kind: "submit",
        submissions: [
          { questionId: "q1", kind: "option", optionId: "ALLOW_ONCE" },
        ],
      }).status,
    ).toBe("resolved");
    expect(await promise).toBe("ALLOW_ONCE");
  });

  test("a free-text answer on a channel is not an approval", async () => {
    const context = await contextFor("imessage");
    const promise = context.requestMcpApproval!(request);
    resolvePendingQuestion(parkedRequest().requestId, {
      kind: "submit",
      submissions: [{ questionId: "q1", kind: "free_text", text: "yes" }],
    });
    expect(await promise).toBeUndefined();
  });

  test("channels without question cards and non-interactive turns return a retry instruction without parking", async () => {
    const whatsapp = await contextFor("whatsapp");
    const background = await contextFor("vellum", "guardian", false);
    for (const context of [whatsapp, background]) {
      await expect(context.requestMcpApproval!(request)).rejects.toThrow(
        "Ask again in the Vellum app",
      );
    }
    expect(pending.getByConversation("conv-test")).toHaveLength(0);
  });

  test("a non-guardian cannot start an approval even on an interactive app turn", async () => {
    const context = await contextFor("vellum", "trusted_contact");
    expect(await context.requestMcpApproval!(request)).toBeUndefined();
    expect(pending.getByConversation("conv-test")).toHaveLength(0);
  });

  test("turn abort and a short prompt deadline both clear the card without a grant", async () => {
    const context = await contextFor();
    const controller = new AbortController();
    const promise = context.requestMcpApproval!({
      ...request,
      signal: controller.signal,
    });
    const { requestId } = parkedRequest();
    controller.abort();
    expect(await promise).toBeUndefined();
    expect(pending.get(requestId)).toBeUndefined();
    expect(
      await context.requestMcpApproval!({ ...request, timeoutMs: 5 }),
    ).toBeUndefined();
    expect(pending.getByConversation("conv-test")).toHaveLength(0);
  });
});

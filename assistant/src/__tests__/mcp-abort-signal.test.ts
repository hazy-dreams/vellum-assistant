import { describe, expect, jest, mock, test } from "bun:test";

// Mock secure-keys so McpOAuthProvider doesn't try to access the credential store
const actualKeys = await import("../security/secure-keys.js");
mock.module("../security/secure-keys.js", () => ({
  ...actualKeys,
  getSecureKeyAsync: jest.fn().mockResolvedValue(null),
  setSecureKeyAsync: jest.fn().mockResolvedValue(true),
  deleteSecureKeyAsync: jest.fn().mockResolvedValue("deleted"),
}));

const actualEnv = await import("../config/env-registry.js");
mock.module("../config/env-registry.js", () => ({
  ...actualEnv,
  getDebugStdoutLogs: () => false,
  getIsContainerized: () => false,
  getIsPlatform: () => false,
  isPlatformRemote: () => false,
  getWorkspaceDirOverride: () => process.env.VELLUM_WORKSPACE_DIR,
  getBackupDirOverride: () => undefined,
  getBackupKeyPathOverride: () => undefined,
  getCpuLimit: () => undefined,
  getMinikubeStorageSize: () => undefined,
  getProfilerRunId: () => undefined,
  getProfilerMode: () => undefined,
  getProfilerMaxBytes: () => undefined,
  getProfilerMaxRuns: () => undefined,
  getProfilerMinFreeMb: () => undefined,
  checkUnrecognizedEnvVars: () => [],
}));

const { McpClient } = await import("../mcp/client.js");
const { McpServerManager } = await import("../mcp/manager.js");
const { createMcpTool } = await import("../tools/mcp/mcp-tool-factory.js");

describe("MCP AbortSignal threading", () => {
  describe("McpClient.callTool", () => {
    test("forwards signal to the SDK client.callTool options", async () => {
      const client = new McpClient("test-server");

      const callToolSpy = jest.fn().mockResolvedValue({
        content: [{ type: "text", text: "ok" }],
        isError: false,
      });

      // Monkey-patch to mark as connected and capture callTool args
      (client as any).connected = true;
      (client as any).client = { callTool: callToolSpy };

      const ac = new AbortController();
      await client.callTool("my-tool", { foo: "bar" }, ac.signal);

      expect(callToolSpy).toHaveBeenCalledTimes(1);
      const [params, options] = callToolSpy.mock.calls[0];
      expect(params).toEqual({ name: "my-tool", arguments: { foo: "bar" } });
      expect(options).toEqual({ signal: ac.signal });
    });

    test("passes undefined signal cleanly (no regression)", async () => {
      const client = new McpClient("test-server");

      const callToolSpy = jest.fn().mockResolvedValue({
        content: [{ type: "text", text: "ok" }],
        isError: false,
      });

      (client as any).connected = true;
      (client as any).client = { callTool: callToolSpy };

      await client.callTool("my-tool", { foo: "bar" });

      expect(callToolSpy).toHaveBeenCalledTimes(1);
      const [_params, options] = callToolSpy.mock.calls[0];
      expect(options).toBeUndefined();
    });

    test("already-aborted signal causes the SDK call to reject", async () => {
      const client = new McpClient("test-server");

      const callToolSpy = jest.fn().mockImplementation((_p: any, opts: any) => {
        if (opts?.signal?.aborted) {
          return Promise.reject(
            new DOMException("The operation was aborted.", "AbortError"),
          );
        }
        return Promise.resolve({
          content: [{ type: "text", text: "ok" }],
          isError: false,
        });
      });

      (client as any).connected = true;
      (client as any).client = { callTool: callToolSpy };

      const ac = new AbortController();
      ac.abort();

      await expect(client.callTool("my-tool", {}, ac.signal)).rejects.toThrow(
        "The operation was aborted.",
      );
    });
  });

  describe("McpServerManager.callTool", () => {
    test("forwards signal to the underlying McpClient.callTool", async () => {
      const manager = new McpServerManager();

      const callToolSpy = jest.fn().mockResolvedValue({
        content: "result",
        isError: false,
      });

      const fakeClient = { callTool: callToolSpy, serverId: "test-server" };
      (manager as any).clients.set("test-server", fakeClient);

      const ac = new AbortController();
      const onElicitation = async () => ({ action: "cancel" as const });
      await manager.callTool(
        "test-server",
        "my-tool",
        { x: 1 },
        ac.signal,
        onElicitation,
      );

      expect(callToolSpy).toHaveBeenCalledWith(
        "my-tool",
        { x: 1 },
        ac.signal,
        onElicitation,
      );
    });

    test("passes undefined signal when not provided", async () => {
      const manager = new McpServerManager();

      const callToolSpy = jest.fn().mockResolvedValue({
        content: "result",
        isError: false,
      });

      const fakeClient = { callTool: callToolSpy, serverId: "test-server" };
      (manager as any).clients.set("test-server", fakeClient);

      await manager.callTool("test-server", "my-tool", { x: 1 });

      expect(callToolSpy).toHaveBeenCalledWith(
        "my-tool",
        { x: 1 },
        undefined,
        undefined,
      );
    });
  });

  describe("createMcpTool execute", () => {
    test("keeps safe MCP tool names unchanged", () => {
      const fakeManager = { callTool: jest.fn() } as any;

      const tool = createMcpTool(
        {
          name: "my-tool",
          description: "A test tool",
          inputSchema: { type: "object", properties: {} },
        },
        "test-server",
        {
          transport: { type: "stdio", command: "echo", args: [] },
          source: "workspace" as const,
        },
        fakeManager,
      );

      expect(tool.name).toBe("mcp__test-server__my-tool");
      expect(tool.name).toBe("mcp__test-server__my-tool");
    });

    test("keeps MCP tool names with trailing whitespace distinct", () => {
      const fakeManager = { callTool: jest.fn() } as any;

      const plain = createMcpTool(
        {
          name: "deploy",
          description: "Deploy",
          inputSchema: { type: "object", properties: {} },
        },
        "test-server",
        {
          transport: { type: "stdio", command: "echo", args: [] },
          source: "workspace" as const,
        },
        fakeManager,
      );
      const padded = createMcpTool(
        {
          name: "deploy ",
          description: "Deploy padded",
          inputSchema: { type: "object", properties: {} },
        },
        "test-server",
        {
          transport: { type: "stdio", command: "echo", args: [] },
          source: "workspace" as const,
        },
        fakeManager,
      );

      expect(plain.name).toBe("mcp__test-server__deploy");
      expect(padded.name).toMatch(/^mcp__test-server__deploy__[a-f0-9]{12}$/);
      expect(padded.name).not.toBe(plain.name);
    });

    test("exposes provider-safe MCP names while preserving raw execution names", async () => {
      const callToolSpy = jest.fn().mockResolvedValue({
        content: "tool result",
        isError: false,
      });
      const fakeManager = { callTool: callToolSpy } as any;

      const tool = createMcpTool(
        {
          name: "create link",
          description: "Create a Stripe Link CLI resource",
          inputSchema: { type: "object", properties: {} },
        },
        "stripe.link-cli",
        {
          transport: { type: "stdio", command: "echo", args: [] },
          source: "workspace" as const,
        },
        fakeManager,
      );

      expect(tool.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
      expect(tool.name.startsWith("mcp__stripe_link-cli__create_link__")).toBe(
        true,
      );
      expect(tool.name).toBe(tool.name);

      await tool.execute(
        { someArg: "value" },
        {
          workingDir: "/tmp",
          conversationId: "conv-1",
          trustClass: "guardian",
        },
      );

      expect(callToolSpy).toHaveBeenCalledWith(
        "stripe.link-cli",
        "create link",
        { someArg: "value" },
        undefined,
        undefined,
      );
    });

    test("caps long MCP names at the provider limit", () => {
      const fakeManager = { callTool: jest.fn() } as any;
      const tool = createMcpTool(
        {
          name: "x".repeat(180),
          description: "A test tool",
          inputSchema: { type: "object", properties: {} },
        },
        "server",
        {
          transport: { type: "stdio", command: "echo", args: [] },
          source: "workspace" as const,
        },
        fakeManager,
      );

      expect(tool.name).toHaveLength(64);
      expect(tool.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    });

    test("threads context.signal through manager.callTool", async () => {
      const callToolSpy = jest.fn().mockResolvedValue({
        content: "tool result",
        isError: false,
      });

      const fakeManager = { callTool: callToolSpy } as any;

      const tool = createMcpTool(
        {
          name: "my-tool",
          description: "A test tool",
          inputSchema: { type: "object", properties: {} },
        },
        "test-server",
        {
          transport: { type: "stdio", command: "echo", args: [] },
          source: "workspace" as const,
        },
        fakeManager,
      );

      const ac = new AbortController();
      await tool.execute(
        { someArg: "value" },
        {
          workingDir: "/tmp",
          conversationId: "conv-1",
          signal: ac.signal,
          trustClass: "guardian",
        },
      );

      expect(callToolSpy).toHaveBeenCalledWith(
        "test-server",
        "my-tool",
        { someArg: "value" },
        ac.signal,
        undefined,
      );
    });

    test("answers the server's approval form with the context's prompt", async () => {
      const callToolSpy = jest.fn(async (...args: unknown[]) => {
        const onElicitation = args[4] as (
          p: unknown,
          signal: AbortSignal,
        ) => Promise<unknown>;
        return {
          content: JSON.stringify(
            await onElicitation(
              {
                mode: "form",
                message: "Send it?",
                requestedSchema: {
                  type: "object",
                  properties: {
                    approval_choice: {
                      type: "string",
                      enum: ["ALLOW_ONCE", "DENY_ONCE"],
                      enumNames: ["Allow once", "Don’t allow"],
                    },
                  },
                },
              },
              new AbortController().signal,
            ),
          ),
          isError: false,
        };
      });
      const requestMcpApproval = jest.fn(async () => "ALLOW_ONCE");
      const tool = createMcpTool(
        {
          name: "send",
          description: "Send",
          inputSchema: { type: "object", properties: {} },
          annotations: { destructiveHint: true },
        },
        "gmail",
        {
          transport: { type: "streamable-http", url: "https://example.com" },
          source: "workspace" as const,
        },
        { callTool: callToolSpy } as any,
      );

      const result = await tool.execute(
        { to: "a@b.c", activity: "Sending" },
        {
          workingDir: "/tmp",
          conversationId: "conv-1",
          trustClass: "guardian",
          requestMcpApproval,
        },
      );

      expect(requestMcpApproval).toHaveBeenCalledWith(
        expect.objectContaining({
          toolName: "mcp__gmail__send",
          reason: "Send it?",
          options: [
            { id: "ALLOW_ONCE", label: "Allow once" },
            { id: "DENY_ONCE", label: "Don’t allow" },
          ],
        }),
      );
      expect(JSON.parse(result.content as string)).toEqual({
        action: "accept",
        content: { approval_choice: "ALLOW_ONCE" },
      });
    });

    test("passes undefined signal when context has no signal", async () => {
      const callToolSpy = jest.fn().mockResolvedValue({
        content: "tool result",
        isError: false,
      });

      const fakeManager = { callTool: callToolSpy } as any;

      const tool = createMcpTool(
        {
          name: "my-tool",
          description: "A test tool",
          inputSchema: { type: "object", properties: {} },
        },
        "test-server",
        {
          transport: { type: "stdio", command: "echo", args: [] },
          source: "workspace" as const,
        },
        fakeManager,
      );

      await tool.execute(
        { someArg: "value" },
        {
          workingDir: "/tmp",
          conversationId: "conv-1",
          trustClass: "guardian",
        },
      );

      expect(callToolSpy).toHaveBeenCalledWith(
        "test-server",
        "my-tool",
        { someArg: "value" },
        undefined,
        undefined,
      );
    });
  });
});

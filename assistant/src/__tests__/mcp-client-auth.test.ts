import { describe, expect, jest, mock, test } from "bun:test";

// Mock secure-keys so McpOAuthProvider doesn't try to access the credential store
mock.module("../security/secure-keys.js", () => ({
  getSecureKeyAsync: jest.fn().mockResolvedValue(null),
  setSecureKeyAsync: jest.fn().mockResolvedValue(true),
  deleteSecureKeyAsync: jest.fn().mockResolvedValue("deleted"),
}));

mock.module("../config/env-registry.js", () => ({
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

const { SdkErrorCode, SdkHttpError, SseError } =
  await import("@modelcontextprotocol/client");
const { McpClient } = await import("../mcp/client.js");
const { McpOAuthProvider } = await import("../mcp/mcp-oauth-provider.js");

function httpError(status: number, message: string) {
  return new SdkHttpError(SdkErrorCode.ClientHttpNotImplemented, message, {
    status,
  });
}

const httpTransport = {
  type: "streamable-http" as const,
  url: "https://example.com/mcp",
};

describe("McpClient auth error detection", () => {
  function failingConnect(error: Error) {
    const client = new McpClient("test-server");
    (client as any).createTransport = () => ({});
    (client as any).client = {
      connect: () => {
        throw error;
      },
      close: async () => {},
      setVersionNegotiation: () => {},
    };
    return client;
  }

  // An auth failure means the server needs `assistant mcp auth`, so it is
  // not recorded as a connection error. Neither kind propagates.
  for (const status of [401, 403]) {
    test(`treats an HTTP ${status} as an auth error`, async () => {
      const client = failingConnect(httpError(status, "Error POSTing"));

      await client.connect(httpTransport);

      expect(client.isConnected).toBe(false);
      expect(client.lastError).toBeNull();
    });

    test(`treats an SSE ${status} as an auth error`, async () => {
      const client = failingConnect(
        new SseError(status, "Error POSTing", new Event("error") as ErrorEvent),
      );

      await client.connect(httpTransport);

      expect(client.lastError).toBeNull();
    });
  }

  test("records a non-auth HTTP error as a connection failure", async () => {
    const client = failingConnect(httpError(500, "Internal Server Error"));

    await client.connect(httpTransport);

    expect(client.isConnected).toBe(false);
    expect(client.lastError?.message).toBe("Internal Server Error");
  });

  test("treats error message containing 'unauthorized' as auth error", async () => {
    const client = new McpClient("test-server");

    (client as any).createTransport = () => ({});
    (client as any).client = {
      connect: () => {
        throw new Error("unauthorized request");
      },
      close: async () => {},
      setVersionNegotiation: () => {},
    };

    await client.connect(httpTransport);
    expect(client.isConnected).toBe(false);
  });

  test("treats SDK fetchToken 'authorizationCode is required' error as auth error", async () => {
    const client = new McpClient("test-server");

    (client as any).createTransport = () => ({});
    (client as any).client = {
      connect: () => {
        throw new Error(
          "Either provider.prepareTokenRequest() or authorizationCode is required",
        );
      },
      close: async () => {},
      setVersionNegotiation: () => {},
    };

    await client.connect(httpTransport);
    expect(client.isConnected).toBe(false);
  });
});

describe("McpClient protocol negotiation", () => {
  test("probes only Streamable HTTP servers for MCP 2026-07-28", async () => {
    const modes: Record<string, unknown> = {};
    for (const transport of [
      httpTransport,
      { type: "sse" as const, url: "http://127.0.0.1:1/sse" },
      { type: "stdio" as const, command: "true", args: [] },
    ]) {
      const client = new McpClient("test-server");
      (client as any).createTransport = () => ({});
      (client as any).client = {
        connect: async () => {},
        close: async () => {},
        setVersionNegotiation: (options: unknown) => {
          modes[transport.type] = options;
        },
      };
      await client.connect(transport);
    }

    expect(modes).toEqual({
      "streamable-http": { mode: "auto" },
      sse: undefined,
      stdio: undefined,
    });
  });
});

describe("McpClient connection lifecycle", () => {
  test("a close during connect cannot restore a stale connected state", async () => {
    const onUnexpectedClose = jest.fn();
    const client = new McpClient("test-server", "workspace", onUnexpectedClose);
    let finishConnect: (() => void) | undefined;
    (client as any).createTransport = () => ({});
    (client as any).client.connect = () =>
      new Promise<void>((resolve) => {
        finishConnect = resolve;
      });

    const connecting = client.connect(httpTransport);
    while (!finishConnect) {
      await Promise.resolve();
    }
    (client as any).client.onclose();
    finishConnect!();
    await connecting;

    expect(client.isConnected).toBe(false);
    expect(client.lastError?.message).toContain("closed during initialization");
    expect(onUnexpectedClose).not.toHaveBeenCalled();
  });

  test("reports an unexpected close after connecting", async () => {
    const onUnexpectedClose = jest.fn();
    const client = new McpClient("test-server", "workspace", onUnexpectedClose);
    (client as any).createTransport = () => ({});
    (client as any).client.connect = async () => {};

    await client.connect(httpTransport);
    (client as any).client.onclose();

    expect(client.isConnected).toBe(false);
    expect(onUnexpectedClose).toHaveBeenCalledTimes(1);
  });

  test("does not report an intentional disconnect as a transport failure", async () => {
    const onUnexpectedClose = jest.fn();
    const client = new McpClient("test-server", "workspace", onUnexpectedClose);
    (client as any).createTransport = () => ({});
    (client as any).client.connect = async () => {};
    (client as any).client.close = async () => {
      (client as any).client.onclose();
    };

    await client.connect(httpTransport);
    await client.disconnect();

    expect(client.isConnected).toBe(false);
    expect(onUnexpectedClose).not.toHaveBeenCalled();
  });
});

describe("McpOAuthProvider redirectUrl", () => {
  test("redirectUrl is undefined until startCallbackServer() is called", () => {
    const nonInteractive = new McpOAuthProvider(
      "test-server",
      "https://example.com/mcp",
      /* interactive */ false,
    );
    expect(nonInteractive.redirectUrl).toBeUndefined();

    const interactive = new McpOAuthProvider(
      "test-server",
      "https://example.com/mcp",
      /* interactive */ true,
    );
    expect(interactive.redirectUrl).toBeUndefined();
  });
});

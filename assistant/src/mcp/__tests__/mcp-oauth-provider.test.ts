import { describe, expect, mock, test } from "bun:test";

// ── Module mocks (must precede SUT import) ────────────────────────────────────
// startGatewayCallback() dynamically imports these to resolve the public
// callback URL. Stub them so the gateway flow runs without platform infra.

mock.module("../../inbound/platform-callback-registration.js", () => ({
  resolveCallbackUrl: async () =>
    "https://platform.example/v1/gateway/callbacks/abc/webhooks/oauth/callback/",
}));

mock.module("../../inbound/public-ingress-urls.js", () => ({
  getOAuthCallbackUrl: () =>
    "https://platform.example/v1/gateway/callbacks/abc/webhooks/oauth/callback/",
  getMcpOAuthClientMetadataUrl: () =>
    "http://localhost/oauth/client-metadata.json",
}));

mock.module("../../config/loader.js", () => ({
  loadConfig: () => ({}),
  // `clientMetadata` reads the assistant's name, which pulls the persona
  // resolver into the provider's import graph, and that reads config.
  getConfig: () => ({}),
}));

// ── Import SUT after mocks ────────────────────────────────────────────────────

const { McpOAuthProvider } = await import("../mcp-oauth-provider.js");

function newProvider() {
  return new McpOAuthProvider(
    "comms",
    "https://comms.example/mcp",
    /* interactive */ false,
  );
}

describe("McpOAuthProvider callback", () => {
  test("stopCallbackServer() before a consumer attaches does not emit an unhandled rejection", async () => {
    // stopCallbackServer() rejects the deferred code promise. When no consumer
    // is attached, that rejection must stay observed so it does not surface as
    // an unhandled rejection, which the daemon treats as fatal.
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const provider = newProvider();

      // Intentionally do NOT consume the returned codePromise — this mirrors the
      // early-exit paths where connect() throws before the OAuth tail is wired up.
      await provider.startCallbackServer();
      provider.stopCallbackServer();

      // Drain the queue so any unhandled rejection has a chance to fire.
      await new Promise<void>((resolve) => setTimeout(resolve, 50));

      const cancelRejections = unhandled.filter(
        (r) =>
          r instanceof Error &&
          r.message.includes("MCP OAuth callback cancelled"),
      );
      expect(cancelRejections).toHaveLength(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("delivers the callback's code and issuer to the waiting flow", async () => {
    const provider = newProvider();
    await provider.startCallbackServer();
    const state = "a".repeat(32);
    await provider.redirectToAuthorization(
      new URL(`https://auth.example.com/authorize?state=${state}`),
    );
    const { consumeCallback } =
      await import("../../security/oauth-callback-registry.js");

    consumeCallback(state, "auth-code-1", "https://auth.example.com");

    expect(await provider.waitForCode()).toEqual({
      code: "auth-code-1",
      iss: "https://auth.example.com",
    });
  });

  test("stopCallbackServer() still rejects a consumer that is awaiting the code", async () => {
    const provider = newProvider();
    await provider.startCallbackServer();

    const codePromise = provider.waitForCode();
    provider.stopCallbackServer();

    await expect(codePromise).rejects.toThrow("MCP OAuth callback cancelled");
  });
});

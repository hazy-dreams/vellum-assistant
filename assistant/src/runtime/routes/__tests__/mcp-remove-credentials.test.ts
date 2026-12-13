/**
 * Removing a workspace MCP server deletes every secret stored for it, so
 * nothing outlives the server it belonged to.
 */

import { beforeEach, describe, expect, mock, test } from "bun:test";

const store = new Map<string, string>();

const actualSecureKeys = await import("../../../security/secure-keys.js");
mock.module("../../../security/secure-keys.js", () => ({
  ...actualSecureKeys,
  getSecureKeyAsync: async (k: string) => store.get(k) ?? null,
  setSecureKeyAsync: async (k: string, v: string) => {
    store.set(k, v);
    return true;
  },
  deleteSecureKeyAsync: async (k: string) =>
    store.delete(k) ? "deleted" : "not-found",
}));

mock.module("../../../daemon/mcp-reload-service.js", () => ({
  reloadMcpServers: async () => ({ ok: true, reloaded: 0, servers: [] }),
}));

const { setWorkspaceMcp } =
  await import("../../../__tests__/helpers/set-workspace-mcp.js");
const { ROUTES } = await import("../mcp-auth-routes.js");

const remove = ROUTES.find((r) => r.operationId === "internal_mcp_remove");

beforeEach(() => {
  store.clear();
  setWorkspaceMcp({
    "google-mail": {
      transport: {
        type: "streamable-http",
        url: "https://mcp.example/mcp/v1",
      },
    },
  });
});

describe("internal_mcp_remove", () => {
  test("deletes the server's pre-registered OAuth client with its other secrets", async () => {
    store.set("mcp:google-mail:oauth_client", '{"client_id":"id"}');
    store.set("mcp:google-mail:tokens", '{"access_token":"a"}');
    store.set("mcp:google-mail:headers", '{"X-Key":"k"}');
    store.set("mcp:other:oauth_client", '{"client_id":"other"}');

    await remove!.handler({ body: { name: "google-mail" } });

    expect([...store.keys()]).toEqual(["mcp:other:oauth_client"]);
  });
});

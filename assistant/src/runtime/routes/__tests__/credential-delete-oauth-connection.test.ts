/**
 * Deleting a credential disconnects an OAuth provider only when the provider's
 * connection runs on that credential. A credential that merely shares the
 * provider's service name must leave the connection and its tokens alone.
 */

import { beforeEach, describe, expect, test } from "bun:test";

import { ensureManualTokenConnection } from "../../../oauth/manual-token-connection.js";
import {
  createConnection,
  deleteConnection,
  getConnection,
  getConnectionByProvider,
  listConnections,
  upsertApp,
} from "../../../oauth/oauth-store.js";
import { seedOAuthProviders } from "../../../oauth/seed-providers.js";
import { initializeDb } from "../../../persistence/db-init.js";
import { credentialKey } from "../../../security/credential-key.js";
import {
  getSecureKeyAsync,
  setSecureKeyAsync,
} from "../../../security/secure-keys.js";
import { ROUTES } from "../credential-routes.js";

await initializeDb();
seedOAuthProviders();

const deleteCredential = ROUTES.find(
  (route) => route.operationId === "credentials_delete",
)!.handler;

/** Connect GitHub through an app whose client secret lives at `secretPath`. */
async function connectGithub(clientId: string, secretPath: string) {
  await setSecureKeyAsync(secretPath, "app-secret");
  const app = await upsertApp("github", clientId, {
    clientSecretCredentialPath: secretPath,
  });
  const connection = createConnection({
    oauthAppId: app.id,
    provider: "github",
    grantedScopes: [],
    hasRefreshToken: false,
  });
  const tokenPath = `oauth_connection/${connection.id}/access_token`;
  await setSecureKeyAsync(tokenPath, "access-token");
  return { id: connection.id, tokenPath };
}

beforeEach(() => {
  for (const connection of listConnections()) {
    deleteConnection(connection.id);
  }
});

describe("credential delete and OAuth connections", () => {
  test("keeps a connection that runs on a different secret", async () => {
    // GIVEN a connection whose app secret is stored under another service name
    const connection = await connectGithub(
      "client-other",
      credentialKey("github_laptop", "client_secret"),
    );

    // AND an unrelated credential stored under the provider's own name
    const unrelated = credentialKey("github", "client_secret");
    await setSecureKeyAsync(unrelated, "unrelated");

    // WHEN the unrelated credential is deleted
    await deleteCredential({
      body: { service: "github", field: "client_secret" },
    });

    // THEN only that credential is gone
    expect(await getSecureKeyAsync(unrelated)).toBeUndefined();
    expect(getConnection(connection.id)?.status).toBe("active");
    expect(await getSecureKeyAsync(connection.tokenPath)).toBe("access-token");
  });

  test("disconnects the connection that runs on the deleted secret", async () => {
    // GIVEN a connection that runs on the credential
    const affected = await connectGithub(
      "client-own",
      credentialKey("github", "client_secret"),
    );

    // AND a newer connection that runs on a different one
    const other = await connectGithub(
      "client-other",
      credentialKey("github_laptop", "client_secret"),
    );

    // WHEN the credential is deleted
    await deleteCredential({
      body: { service: "github", field: "client_secret" },
    });

    // THEN only the connection that ran on it is disconnected
    expect(getConnection(affected.id)).toBeUndefined();
    expect(await getSecureKeyAsync(affected.tokenPath)).toBeUndefined();
    expect(getConnection(other.id)?.status).toBe("active");
  });

  test.each([
    ["webhook_secret", false],
    ["notes", true],
  ])(
    "deleting telegram %s leaves it connected: %p",
    async (field, staysConnected) => {
      // GIVEN a connected manual-token provider with the credential stored
      await ensureManualTokenConnection("telegram");
      await setSecureKeyAsync(credentialKey("telegram", field), "value");

      // WHEN the credential is deleted
      await deleteCredential({ body: { service: "telegram", field } });

      // THEN it stays connected only if it does not need that field
      expect(getConnectionByProvider("telegram") !== undefined).toBe(
        staysConnected,
      );
    },
  );
});

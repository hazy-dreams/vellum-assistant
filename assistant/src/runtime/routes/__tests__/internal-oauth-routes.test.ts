import { afterEach, describe, expect, test } from "bun:test";

import {
  clearAllCallbacks,
  registerPendingCallback,
} from "../../../security/oauth-callback-registry.js";
import { ROUTES } from "../internal-oauth-routes.js";

afterEach(() => {
  clearAllCallbacks();
});

const [callbackRoute] = ROUTES;

describe("internal OAuth callback route", () => {
  test("resolves the pending flow with the code and issuer", async () => {
    const delivered = new Promise<[string, string | undefined]>(
      (resolve, reject) => {
        registerPendingCallback(
          "state-1",
          (code, iss) => resolve([code, iss]),
          reject,
        );
      },
    );

    await callbackRoute.handler({
      body: {
        state: "state-1",
        code: "auth-code-123",
        iss: "https://auth.example.com",
      },
    } as never);

    expect(await delivered).toEqual([
      "auth-code-123",
      "https://auth.example.com",
    ]);
  });
});

/**
 * An SSE client registers under the caller's verified principal, unchanged.
 *
 * Host proxies compare that principal with the one a turn carries, so a value
 * rewritten here would make every targeted host request miss its client.
 */
import { describe, expect, test } from "bun:test";

import { AssistantEventHub } from "../runtime/assistant-event-hub.js";
import { handleSubscribeAssistantEvents } from "../runtime/routes/events-routes.js";

function registeredPrincipal(headers: Record<string, string>) {
  const ac = new AbortController();
  const hub = new AssistantEventHub();
  handleSubscribeAssistantEvents(
    {
      headers: {
        "x-vellum-client-id": "client-001",
        "x-vellum-interface-id": "macos",
        ...headers,
      },
      abortSignal: ac.signal,
    },
    { hub },
  );
  const entry = hub.getClientById("client-001");
  expect(entry).toBeDefined();
  ac.abort();
  return entry?.actorPrincipalId;
}

describe("events SSE registration actor principal", () => {
  test("registers the caller's principal verbatim", () => {
    expect(
      registeredPrincipal({ "x-vellum-actor-principal-id": "account-A" }),
    ).toBe("account-A");
  });

  test("registers no principal when the caller carries none", () => {
    expect(registeredPrincipal({})).toBeUndefined();
  });
});

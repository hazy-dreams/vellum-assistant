import { beforeEach, describe, expect, test } from "bun:test";

import { resolveAdapterHandle } from "../runtime/channel-invite-transport.js";
import { emailInviteAdapter } from "../runtime/channel-invite-transports/email.js";
import { setConfig } from "./helpers/set-config.js";

describe("emailInviteAdapter", () => {
  beforeEach(() => {
    setConfig("email", {});
  });

  test("invites name the connected AgentMail address", () => {
    setConfig("email", {
      agentmail: { inboxId: "inbox-1", address: "assistant@example.com" },
    });

    expect(resolveAdapterHandle(emailInviteAdapter)).toBe(
      "assistant@example.com",
    );
  });

  test("without a connected inbox there is no address to name", () => {
    setConfig("email", { address: "stale@example.com" });

    expect(resolveAdapterHandle(emailInviteAdapter)).toBeUndefined();
  });
});

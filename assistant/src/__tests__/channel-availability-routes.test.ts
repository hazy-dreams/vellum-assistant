/**
 * Tests for `assistant/src/runtime/routes/channel-availability-routes.ts`.
 *
 * The handler returns a fixed base list (`slack`, `telegram`, `discord`,
 * `phone`) and
 * appends `email` when an email provider is configured.
 *
 * Each entry is hydrated with display metadata from `CHANNEL_METADATA`
 * (label, subtitle, icon, supportsVerification, setupMessages) so clients
 * never need to carry per-channel switches.
 */
import { beforeEach, describe, expect, mock, test } from "bun:test";

import { CHANNEL_METADATA } from "../channels/types.js";
import { credentialKey } from "../security/credential-key.js";

// ---------------------------------------------------------------------------
// Mock state — flipped per-test
// ---------------------------------------------------------------------------

let mockSecureKeys: Record<string, string> = {};

mock.module("../security/secure-keys.js", () => ({
  getSecureKeyAsync: async (key: string) => mockSecureKeys[key] ?? null,
}));

// ---------------------------------------------------------------------------
// Import after mocks
// ---------------------------------------------------------------------------

import { ROUTES } from "../runtime/routes/channel-availability-routes.js";
import { setConfig } from "./helpers/set-config.js";

const handler = ROUTES[0]!.handler;

interface ChannelEntry {
  id: string;
  /** `default` here, `plugin:<name>` for a channel a plugin brings. */
  source: string;
  label: string;
  subtitle: string;
  icon: string;
  supportsVerification: boolean;
  setupMessages: { guardian: string; contact: string };
}
interface HandlerResult {
  channels: ChannelEntry[];
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("channels/available", () => {
  beforeEach(() => {
    setConfig("email", {});
    mockSecureKeys = {};
  });

  test("base list only when email is not configured", async () => {
    const result = (await handler({})) as HandlerResult;

    expect(result.channels.map((c) => c.id)).toEqual([
      "slack",
      "telegram",
      "discord",
      "phone",
    ]);
  });

  test("appends email when an AgentMail inbox is connected", async () => {
    setConfig("email", {
      agentmail: { inboxId: "inbox-1", address: "assistant@example.com" },
    });

    const result = (await handler({})) as HandlerResult;

    expect(result.channels.map((c) => c.id)).toEqual([
      "slack",
      "telegram",
      "discord",
      "phone",
      "email",
    ]);
  });

  test("appends email when a your-own provider credential is stored", async () => {
    mockSecureKeys[credentialKey("resend", "api_key")] = "stored";

    const result = (await handler({})) as HandlerResult;

    expect(result.channels.map((c) => c.id)).toContain("email");
  });

  test("each channel entry carries display metadata from CHANNEL_METADATA", async () => {
    mockSecureKeys[credentialKey("resend", "api_key")] = "stored";

    const result = (await handler({})) as HandlerResult;

    for (const channel of result.channels) {
      const expected = (CHANNEL_METADATA as any)[channel.id];
      expect(expected).toBeDefined();
      // Plus `source`, which the metadata does not carry: it says who
      // contributes the row, and every row here comes from the assistant.
      expect(channel).toEqual({ ...expected, source: "default" });
    }
  });

  test("marks every channel the assistant ships as its own", async () => {
    // The base list is what a client compares a plugin-contributed row
    // against, so the marker has to be present rather than implied by an
    // absent field.
    const result = (await handler({})) as HandlerResult;

    expect(result.channels.every((c) => c.source === "default")).toBe(true);
  });

  test("email metadata: not verification-capable, mail icon", async () => {
    mockSecureKeys[credentialKey("resend", "api_key")] = "stored";

    const result = (await handler({})) as HandlerResult;
    const email = result.channels.find((c) => c.id === "email");

    expect(email).toBeDefined();
    expect(email!.icon).toBe("mail");
    expect(email!.label).toBe("Email");
    expect(email!.supportsVerification).toBe(false);
  });

  test("slack/telegram/phone are all verification-capable", async () => {
    const result = (await handler({})) as HandlerResult;
    for (const id of ["slack", "telegram", "phone"]) {
      const ch = result.channels.find((c) => c.id === id);
      expect(ch).toBeDefined();
      expect(ch!.supportsVerification).toBe(true);
      expect(ch!.setupMessages.guardian.length).toBeGreaterThan(0);
      expect(ch!.setupMessages.contact.length).toBeGreaterThan(0);
    }
  });

  test("offers Discord for verification, like the other text channels", async () => {
    const result = (await handler({})) as HandlerResult;

    const discord = result.channels.find((c) => c.id === "discord");
    // Availability is what a client reads to decide whether to offer setup at
    // all, so a channel absent here can never be verified however complete its
    // transport is.
    expect(discord).toBeDefined();
    expect(discord!.supportsVerification).toBe(true);
    expect(discord!.source).toBe("default");
    expect(discord!.setupMessages.guardian).toContain("Discord");
    // This field carries a Lucide name, which a brand mark is not. A client
    // with room for one picks it by channel; every client can draw this.
    expect(discord!.icon).toBe("hash");
  });
});

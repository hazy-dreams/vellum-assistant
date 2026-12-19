/**
 * Tests that the channel readiness service returns real readiness snapshots
 * for email and WhatsApp channels (not unsupported placeholders).
 *
 * Uses the same mock approach as channel-readiness-service.test.ts but
 * exercises the createReadinessService factory to verify probe registration.
 */
import { beforeEach, describe, expect, mock, test } from "bun:test";

// ---------------------------------------------------------------------------
// Mocks — must be set up before importing the service
// ---------------------------------------------------------------------------
let mockSecureKeys: Record<string, string>;
let mockHasTwilioCredentials: boolean;
let socketStatus: "connected" | "disconnected";

mock.module("../calls/twilio-rest.js", () => ({
  hasTwilioCredentials: () => mockHasTwilioCredentials,
  getPhoneNumberSid: async () => null,
}));

mock.module("../config/env.js", () => ({}));

mock.module("../security/secure-keys.js", () => ({
  getSecureKeyAsync: async (key: string) => mockSecureKeys[key] ?? null,
}));

mock.module("../channels/gateway-channel-socket-health.js", () => ({
  readChannelSocketHealth: async (channel: string) => ({
    channel,
    status: socketStatus,
  }),
}));

// ---------------------------------------------------------------------------
// Import under test
// ---------------------------------------------------------------------------

import { createReadinessService } from "../runtime/channel-readiness-service.js";
import { credentialKey } from "../security/credential-key.js";
import { setConfig } from "./helpers/set-config.js";

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("channel readiness routes — email and WhatsApp probes", () => {
  beforeEach(() => {
    // Reset the seeded config sections to their empty (all-defaults) state.
    setConfig("ingress", {});
    setConfig("whatsapp", {});
    setConfig("email", {});
    mockSecureKeys = {};
    mockHasTwilioCredentials = false;
    socketStatus = "connected";
  });

  // -------------------------------------------------------------------------
  // Email probe
  // -------------------------------------------------------------------------

  describe("email", () => {
    test("returns real readiness snapshot (not unsupported)", async () => {
      const service = createReadinessService();
      const [snapshot] = await service.getReadiness("email");

      expect(snapshot.channel).toBe("email");
      // Should have real local checks, not the unsupported placeholder
      expect(snapshot.localChecks.length).toBeGreaterThan(0);
      expect(
        snapshot.reasons.some((r) => r.code === "unsupported_channel"),
      ).toBe(false);
    });

    test("an untouched install is not configured", async () => {
      const [snapshot] = await createReadinessService().getReadiness("email");

      expect(snapshot.setupStatus).toBe("not_configured");
      expect(snapshot.reasons.map((r) => r.code)).toEqual(["inbox_configured"]);
    });

    describe("with an AgentMail inbox", () => {
      beforeEach(() => {
        setConfig("email", {
          agentmail: { inboxId: "inbox-1", address: "assistant@example.com" },
        });
        mockSecureKeys[credentialKey("agentmail", "api_key")] = "stored";
      });

      test("is ready without a public address for webhooks", async () => {
        const [snapshot] = await createReadinessService().getReadiness("email");

        expect(snapshot.ready).toBe(true);
        expect(snapshot.reasons).toEqual([]);
      });

      test("is half set up when the key is gone", async () => {
        mockSecureKeys = {};

        const [snapshot] = await createReadinessService().getReadiness("email");

        expect(snapshot.setupStatus).toBe("incomplete");
        expect(snapshot.reasons.map((r) => r.code)).toEqual(["api_key"]);
      });

      test("is failing while the live connection is down", async () => {
        socketStatus = "disconnected";

        const [snapshot] = await createReadinessService().getReadiness("email");

        expect(snapshot.setupStatus).toBe("ready");
        expect(snapshot.health).toBe("failing");
      });
    });

    describe.each(["resend", "mailgun"])("with a %s key", (service) => {
      beforeEach(() => {
        mockSecureKeys[credentialKey(service, "api_key")] = "stored";
      });

      test("is ready once webhooks can reach the assistant", async () => {
        setConfig("ingress", {
          publicBaseUrl: "https://example.com",
          enabled: true,
        });

        const [snapshot] = await createReadinessService().getReadiness("email");

        expect(snapshot.ready).toBe(true);
      });

      test("is half set up without a public address", async () => {
        const [snapshot] = await createReadinessService().getReadiness("email");

        expect(snapshot.setupStatus).toBe("incomplete");
        expect(snapshot.reasons.map((r) => r.code)).toEqual(["ingress"]);
      });
    });
  });

  // -------------------------------------------------------------------------
  // WhatsApp probe — Meta WhatsApp Business API credentials
  // -------------------------------------------------------------------------

  describe("whatsapp", () => {
    test("returns real readiness snapshot (not unsupported)", async () => {
      const service = createReadinessService();
      const [snapshot] = await service.getReadiness("whatsapp");

      expect(snapshot.channel).toBe("whatsapp");
      expect(snapshot.localChecks.length).toBeGreaterThan(0);
      expect(
        snapshot.reasons.some((r) => r.code === "unsupported_channel"),
      ).toBe(false);
    });

    test("reports not ready when Meta credentials are missing", async () => {
      const service = createReadinessService();
      const [snapshot] = await service.getReadiness("whatsapp");

      expect(snapshot.ready).toBe(false);
      expect(
        snapshot.reasons.some((r) => r.code === "whatsapp_phone_number_id"),
      ).toBe(true);
      expect(
        snapshot.reasons.some((r) => r.code === "whatsapp_access_token"),
      ).toBe(true);
    });

    test("reports ready when all Meta credentials and display number are configured", async () => {
      mockSecureKeys = {
        [credentialKey("whatsapp", "phone_number_id")]: "123456789",
        [credentialKey("whatsapp", "access_token")]: "EAAxxxxxx",
        [credentialKey("whatsapp", "app_secret")]: "abc123",
        [credentialKey("whatsapp", "webhook_verify_token")]: "my-verify-token",
      };
      setConfig("whatsapp", { phoneNumber: "+15555550123" });
      setConfig("ingress", {
        publicBaseUrl: "https://example.com",
        enabled: true,
      });
      const service = createReadinessService();
      const [snapshot] = await service.getReadiness("whatsapp");

      expect(snapshot.ready).toBe(true);
      expect(snapshot.reasons).toHaveLength(0);
    });

    test("reports not ready when display phone number is missing", async () => {
      mockSecureKeys = {
        [credentialKey("whatsapp", "phone_number_id")]: "123456789",
        [credentialKey("whatsapp", "access_token")]: "EAAxxxxxx",
        [credentialKey("whatsapp", "app_secret")]: "abc123",
        [credentialKey("whatsapp", "webhook_verify_token")]: "my-verify-token",
      };
      setConfig("ingress", {
        publicBaseUrl: "https://example.com",
        enabled: true,
      });
      const service = createReadinessService();
      const [snapshot] = await service.getReadiness("whatsapp");

      expect(snapshot.ready).toBe(false);
      expect(
        snapshot.reasons.some(
          (r) => r.code === "whatsapp_display_phone_number",
        ),
      ).toBe(true);
    });

    test("checks each Meta credential individually", async () => {
      mockSecureKeys = {
        [credentialKey("whatsapp", "phone_number_id")]: "123456789",
        // access_token missing
        [credentialKey("whatsapp", "app_secret")]: "abc123",
        [credentialKey("whatsapp", "webhook_verify_token")]: "my-verify-token",
      };
      setConfig("ingress", {
        publicBaseUrl: "https://example.com",
        enabled: true,
      });
      const service = createReadinessService();
      const [snapshot] = await service.getReadiness("whatsapp");

      expect(snapshot.ready).toBe(false);

      const phoneIdCheck = snapshot.localChecks.find(
        (c) => c.name === "whatsapp_phone_number_id",
      );
      expect(phoneIdCheck!.passed).toBe(true);

      const accessTokenCheck = snapshot.localChecks.find(
        (c) => c.name === "whatsapp_access_token",
      );
      expect(accessTokenCheck!.passed).toBe(false);

      const appSecretCheck = snapshot.localChecks.find(
        (c) => c.name === "whatsapp_app_secret",
      );
      expect(appSecretCheck!.passed).toBe(true);

      const webhookCheck = snapshot.localChecks.find(
        (c) => c.name === "whatsapp_webhook_verify_token",
      );
      expect(webhookCheck!.passed).toBe(true);
    });

    test("checks invite policy", async () => {
      mockSecureKeys = {
        [credentialKey("whatsapp", "phone_number_id")]: "123456789",
        [credentialKey("whatsapp", "access_token")]: "EAAxxxxxx",
        [credentialKey("whatsapp", "app_secret")]: "abc123",
        [credentialKey("whatsapp", "webhook_verify_token")]: "my-verify-token",
      };
      setConfig("whatsapp", { phoneNumber: "+15555550123" });
      setConfig("ingress", {
        publicBaseUrl: "https://example.com",
        enabled: true,
      });
      const service = createReadinessService();
      const [snapshot] = await service.getReadiness("whatsapp");

      const inviteCheck = snapshot.localChecks.find(
        (c) => c.name === "invite_policy",
      );
      expect(inviteCheck).toBeDefined();
      expect(inviteCheck!.passed).toBe(true);
    });

    test("checks ingress configuration", async () => {
      mockSecureKeys = {
        [credentialKey("whatsapp", "phone_number_id")]: "123456789",
        [credentialKey("whatsapp", "access_token")]: "EAAxxxxxx",
        [credentialKey("whatsapp", "app_secret")]: "abc123",
        [credentialKey("whatsapp", "webhook_verify_token")]: "my-verify-token",
      };
      setConfig("whatsapp", { phoneNumber: "+15555550123" });
      const service = createReadinessService();
      const [snapshot] = await service.getReadiness("whatsapp");

      const ingressCheck = snapshot.localChecks.find(
        (c) => c.name === "ingress",
      );
      expect(ingressCheck).toBeDefined();
      expect(ingressCheck!.passed).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Factory coverage — all channels registered
  // -------------------------------------------------------------------------

  describe("createReadinessService factory", () => {
    test("registers probes for all deliverable channels including email and whatsapp", async () => {
      const service = createReadinessService();
      const snapshots = await service.getReadiness();

      const channels = snapshots.map((s) => s.channel).sort();
      expect(channels).toContain("email");
      expect(channels).toContain("whatsapp");

      // None should be unsupported placeholders
      for (const s of snapshots) {
        expect(s.reasons.some((r) => r.code === "unsupported_channel")).toBe(
          false,
        );
      }
    });
  });
});

import { beforeEach, describe, expect, mock, test } from "bun:test";

import { credentialKey } from "../security/credential-key.js";

let mockSecureKeys: Record<string, string>;
let rawConfig: Record<string, unknown>;

const actualSecureKeys = await import("../security/secure-keys.js");
mock.module("../security/secure-keys.js", () => ({
  ...actualSecureKeys,
  getSecureKeyAsync: async (key: string) => mockSecureKeys[key] ?? null,
}));

const actualLoader = await import("../config/loader.js");
mock.module("../config/loader.js", () => ({
  ...actualLoader,
  loadRawConfig: () => rawConfig,
}));

mock.module("../calls/twilio-rest.js", () => ({
  hasTwilioCredentials: () => false,
}));

mock.module("../calls/twilio-config.js", () => ({
  resolveTwilioPhoneNumber: () => undefined,
}));

mock.module("./channel-invite-transports/whatsapp.js", () => ({
  resolveWhatsAppDisplayNumber: () => undefined,
}));

type SocketHealth = {
  channel: string;
  status: "connected" | "disconnected" | "not_configured" | "unsupported";
  lastLivenessAt?: number;
};

let askedChannels: string[];
let socketHealth: SocketHealth;

mock.module("../channels/gateway-channel-socket-health.js", () => ({
  readChannelSocketHealth: async (channel: string) => {
    askedChannels.push(channel);
    return socketHealth;
  },
}));

const enabled = {
  enabled: true,
  chatId: "00000000-0000-4000-8000-000000000000",
  guardianHandle: "+12025550142",
};

beforeEach(() => {
  mockSecureKeys = {};
  rawConfig = {};
  askedChannels = [];
  socketHealth = { channel: "imessage", status: "not_configured" };
});

async function runIMessageProbe() {
  const { createReadinessService } =
    await import("../runtime/channel-readiness-service.js");
  const [snapshot] = await createReadinessService().getReadiness(
    "imessage",
    false,
  );
  return snapshot;
}

function findCheck(
  snapshot: Awaited<ReturnType<typeof runIMessageProbe>>,
  name: string,
) {
  return snapshot.localChecks.find((c) => c.name === name)!;
}

describe("imessage readiness", () => {
  test("asks the gateway about iMessage's own connection", async () => {
    await runIMessageProbe();

    expect(askedChannels).toEqual(["imessage"]);
  });

  test("an install without iMessage is not configured", async () => {
    const snapshot = await runIMessageProbe();

    expect(snapshot.setupStatus).toBe("not_configured");
    expect(snapshot.ready).toBe(false);
  });

  test("a pinned chat without a Linq token is half set up", async () => {
    rawConfig = { imessage: enabled };

    const snapshot = await runIMessageProbe();

    expect(findCheck(snapshot, "chat_pinned").passed).toBe(true);
    expect(findCheck(snapshot, "api_token").passed).toBe(false);
    expect(snapshot.setupStatus).toBe("incomplete");
  });

  test("a disabled chat does not count as set up", async () => {
    rawConfig = { imessage: { ...enabled, enabled: false } };

    const snapshot = await runIMessageProbe();

    expect(findCheck(snapshot, "chat_pinned").passed).toBe(false);
  });

  test("set up and receiving reads as ready", async () => {
    rawConfig = { imessage: enabled };
    mockSecureKeys[credentialKey("linq", "api_token")] = "linq-fake";
    socketHealth = { channel: "imessage", status: "connected" };

    const snapshot = await runIMessageProbe();

    expect(snapshot.setupStatus).toBe("ready");
    expect(snapshot.ready).toBe(true);
  });

  test("set up but not receiving reads as failing, not unconfigured", async () => {
    rawConfig = { imessage: enabled };
    mockSecureKeys[credentialKey("linq", "api_token")] = "linq-fake";
    socketHealth = { channel: "imessage", status: "disconnected" };

    const snapshot = await runIMessageProbe();

    expect(snapshot.setupStatus).toBe("ready");
    expect(snapshot.health).toBe("failing");
    expect(snapshot.ready).toBe(false);
  });
});

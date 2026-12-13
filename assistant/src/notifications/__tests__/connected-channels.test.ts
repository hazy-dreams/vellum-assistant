/**
 * Tests for getConnectedChannels connectivity resolution.
 *
 * Connectivity mirrors destination-resolver's `resolveGuardian`: guardian
 * delivery is sourced solely from the gateway. A channel with no active gateway
 * binding is not connected, keeping connectivity aligned with deliverability.
 */

import { beforeEach, describe, expect, mock, test } from "bun:test";

import type { GuardianDelivery } from "@vellumai/gateway-client";

let deliverableChannels: string[] = [];
let gatewayGuardians: GuardianDelivery[] | null = null;

const realConfig = await import("../../channels/config.js");

mock.module("../../channels/config.js", () => ({
  ...realConfig,
  getDeliverableChannels: () => deliverableChannels,
}));

const realReader = await import("../../contacts/guardian-delivery-reader.js");

mock.module("../../contacts/guardian-delivery-reader.js", () => ({
  ...realReader,
  getGuardianDelivery: async () => gatewayGuardians,
}));

let imessageConfig: Record<string, unknown> | undefined;
const realLoader = await import("../../config/loader.js");
mock.module("../../config/loader.js", () => ({
  ...realLoader,
  loadRawConfig: () => ({ imessage: imessageConfig }),
}));

const { getConnectedChannels } = await import("../emit-signal.js");

const imessageOn = (chatId: string) => ({
  enabled: true,
  chatId,
  guardianHandle: "+12025550142",
});

function gatewayBinding(
  channelType: string,
  externalChatId: string,
): GuardianDelivery {
  return {
    channelType,
    contactId: "c1",
    address: "addr",
    externalChatId,
    status: "active",
  };
}

beforeEach(() => {
  deliverableChannels = [];
  gatewayGuardians = null;
  imessageConfig = undefined;
});

describe("getConnectedChannels gateway connectivity", () => {
  test("marks telegram connected from a gateway binding", async () => {
    deliverableChannels = ["telegram"];
    gatewayGuardians = [gatewayBinding("telegram", "123")];

    expect(await getConnectedChannels()).toContain("telegram");
  });

  test("marks telegram disconnected when the gateway is unreachable (null)", async () => {
    deliverableChannels = ["telegram"];
    gatewayGuardians = null;

    expect(await getConnectedChannels()).not.toContain("telegram");
  });

  test("marks telegram disconnected when the gateway has no binding", async () => {
    deliverableChannels = ["telegram"];
    gatewayGuardians = [];

    expect(await getConnectedChannels()).not.toContain("telegram");
  });

  test("only marks slack connected for D-prefixed (DM) chat IDs", async () => {
    deliverableChannels = ["slack"];
    gatewayGuardians = [gatewayBinding("slack", "C-public")];
    expect(await getConnectedChannels()).not.toContain("slack");

    gatewayGuardians = [gatewayBinding("slack", "D-dm")];
    expect(await getConnectedChannels()).toContain("slack");
  });

  test("marks discord connected from a verified guardian binding", async () => {
    deliverableChannels = ["discord"];
    gatewayGuardians = [gatewayBinding("discord", "999888777666555444")];
    expect(await getConnectedChannels()).toContain("discord");
  });

  test("marks discord disconnected when the gateway has no binding", async () => {
    deliverableChannels = ["discord"];
    gatewayGuardians = [];
    expect(await getConnectedChannels()).not.toContain("discord");
  });

  test("marks imessage connected from the guardian's pinned chat", async () => {
    deliverableChannels = ["imessage"];
    gatewayGuardians = [
      gatewayBinding("imessage", "550e8400-e29b-41d4-a716-446655440000"),
    ];
    imessageConfig = imessageOn("550e8400-e29b-41d4-a716-446655440000");
    expect(await getConnectedChannels()).toContain("imessage");
  });

  test("marks imessage disconnected when disabled or pinned to another chat", async () => {
    deliverableChannels = ["imessage"];
    gatewayGuardians = [
      gatewayBinding("imessage", "550e8400-e29b-41d4-a716-446655440000"),
    ];
    for (const config of [
      undefined,
      { ...imessageOn("550e8400-e29b-41d4-a716-446655440000"), enabled: false },
      imessageOn("6ba7b810-9dad-11d1-80b4-00c04fd430c8"),
    ]) {
      imessageConfig = config;
      expect(await getConnectedChannels()).not.toContain("imessage");
    }
  });

  test("marks imessage disconnected when the gateway has no binding", async () => {
    deliverableChannels = ["imessage"];
    gatewayGuardians = [];
    expect(await getConnectedChannels()).not.toContain("imessage");
  });

  test("always reports vellum and platform connected", async () => {
    deliverableChannels = ["vellum", "platform"];
    gatewayGuardians = null;

    const connected = await getConnectedChannels();
    expect(connected).toContain("vellum");
    expect(connected).toContain("platform");
  });
});

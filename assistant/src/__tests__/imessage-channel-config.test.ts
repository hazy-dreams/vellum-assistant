import { rmSync } from "node:fs";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";

const LINE = "+12025550100";
const OWNER = "+12025550123";
const CHAT_ID = "00000000-0000-4000-8000-000000000001";
const TOKEN = "linq-test-token";

const ipcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
let addressOwner: string | null = null;
let activeAddress: string | null = null;
let gatewayVerifies = true;

const channelRow = (address: string, status: string) => ({
  id: "current-channel",
  contactId: "guardian",
  type: "imessage",
  address,
  status,
});

async function fakeIpc(method: string, params: Record<string, unknown> = {}) {
  ipcCalls.push({ method, params });
  switch (method) {
    case "get_guardian_contact":
      return { ok: true, guardianIds: ["guardian"] };
    case "get_contact_by_channel":
      return addressOwner ? { id: addressOwner } : null;
    case "get_channels_for_contact":
      return activeAddress ? [channelRow(activeAddress, "active")] : [];
    case "mark_channel_revoked":
      return {
        ok: true,
        didWrite: true,
        channel: {
          ...channelRow(activeAddress!, "revoked"),
          revokedReason: params.reason,
        },
      };
    case "upsert_verified_channel":
      return gatewayVerifies
        ? {
            ok: true,
            verified: true,
            channel: {
              id: "channel",
              contactId: "guardian",
              type: "imessage",
              address: params.address,
              status: "active",
              verifiedAt: 1,
              verifiedVia: "manual",
            },
          }
        : { ok: true, verified: false };
    default:
      throw new Error(`Unexpected IPC call: ${method}`);
  }
}
const realGatewayClient = await import("../ipc/gateway-client.js");
mock.module("../ipc/gateway-client.js", () => ({
  ...realGatewayClient,
  ipcCall: fakeIpc,
  ipcCallPersistent: fakeIpc,
}));

import { loadRawConfig } from "../config/loader.js";
import {
  clearIMessageChannelConfig,
  connectIMessageChannel,
  getIMessageChannelConfig,
  listIMessageLines,
  saveLinqToken,
} from "../daemon/handlers/config-imessage-channel.js";
import { routeDefinitionsToIpcMethods } from "../ipc/routes/route-adapter.js";
import { ROUTES } from "../runtime/routes/integrations/imessage.js";
import { credentialKey } from "../security/credential-key.js";
import { _resetBackend, getSecureKeyAsync } from "../security/secure-keys.js";
import { _setMetadataPath } from "../tools/credentials/metadata-store.js";
import { assertNotLiveDb } from "./assert-not-live-db.js";
import { setStorePathForTesting } from "./encrypted-store-test-helpers.js";
import { setConfig } from "./helpers/set-config.js";

const originalFetch = globalThis.fetch;
const requests: URL[] = [];
let linqStatus = 200;
let lines: string[] = [LINE];
let chatPages: unknown[][] = [];

function chat(overrides: Record<string, unknown> = {}) {
  return {
    id: CHAT_ID,
    is_group: false,
    service: "iMessage",
    updated_at: "2026-01-02T00:00:00Z",
    handles: [
      { handle: LINE, is_me: true, status: "active" },
      { handle: OWNER, is_me: false, status: "active" },
    ],
    ...overrides,
  };
}

const testDir = process.env.VELLUM_WORKSPACE_DIR!;
const storePath = join(testDir, "imessage-config-keys.enc");
const metadataPath = join(testDir, "imessage-config-metadata.json");

beforeEach(() => {
  ipcCalls.length = 0;
  requests.length = 0;
  addressOwner = null;
  activeAddress = null;
  gatewayVerifies = true;
  linqStatus = 200;
  lines = [LINE];
  chatPages = [[chat()]];
  setConfig("imessage", undefined);
  assertNotLiveDb(storePath);
  rmSync(storePath, { force: true });
  assertNotLiveDb(metadataPath);
  rmSync(metadataPath, { force: true });
  setStorePathForTesting(storePath);
  _resetBackend();
  _setMetadataPath(metadataPath);

  globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push(url);
    expect(url.origin).toBe("https://api.linqapp.com");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      `Bearer ${TOKEN}`,
    );
    if (linqStatus !== 200) {
      return new Response("{}", { status: linqStatus });
    }
    if (url.pathname.endsWith("/phone_numbers")) {
      return Response.json({
        phone_numbers: lines.map((phone_number) => ({ phone_number })),
      });
    }
    const page = Number(url.searchParams.get("cursor") ?? 0);
    return Response.json({
      chats: chatPages[page] ?? [],
      next_cursor: page + 1 < chatPages.length ? String(page + 1) : null,
    });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

afterAll(() => {
  _setMetadataPath(null);
  setStorePathForTesting(null);
  _resetBackend();
});

const storedToken = () => getSecureKeyAsync(credentialKey("linq", "api_token"));
const writes = () =>
  ipcCalls
    .map((call) => call.method)
    .filter((method) => !method.startsWith("get_"));
const connect = (guardianHandle = OWNER) =>
  connectIMessageChannel({ line: LINE, guardianHandle });

describe("saving a Linq token", () => {
  test("stores a working token and never returns it", async () => {
    expect(await saveLinqToken(` ${TOKEN} `)).toEqual({ status: "saved" });
    expect(await storedToken()).toBe(TOKEN);
    expect(await getIMessageChannelConfig()).toEqual({
      hasToken: true,
      connected: false,
    });
    expect(await listIMessageLines()).toEqual({ status: "ok", lines: [LINE] });
  });

  test("stores nothing when the token cannot be used", async () => {
    linqStatus = 401;
    expect(await saveLinqToken(TOKEN)).toEqual({ status: "token_refused" });
    linqStatus = 200;
    lines = [];
    expect(await saveLinqToken(TOKEN)).toEqual({ status: "no_lines" });
    linqStatus = 503;
    await expect(saveLinqToken(TOKEN)).rejects.toMatchObject({
      statusCode: 502,
    });
    expect(await storedToken()).toBeUndefined();
  });
});

describe("connecting the owner's chat", () => {
  beforeEach(async () => {
    await saveLinqToken(TOKEN);
  });

  test("binds the address to the guardian and pins the chat", async () => {
    expect(await connect("+1 (202) 555-0123")).toEqual({ status: "connected" });

    const lookup = requests.at(-1)!;
    expect(lookup.searchParams.get("from")).toBe(LINE);
    expect(lookup.searchParams.get("to")).toBe(OWNER);
    expect(
      ipcCalls.find((call) => call.method === "upsert_verified_channel")
        ?.params,
    ).toMatchObject({
      type: "imessage",
      address: OWNER,
      externalChatId: CHAT_ID,
      contactId: "guardian",
      verifiedVia: "manual",
    });
    expect(loadRawConfig().imessage).toEqual({
      enabled: true,
      line: LINE,
      chatId: CHAT_ID,
      guardianHandle: OWNER,
    });
    expect(await getIMessageChannelConfig()).toEqual({
      hasToken: true,
      connected: true,
      line: LINE,
      guardianHandle: OWNER,
    });
    expect(writes()).toEqual(["upsert_verified_channel"]);
  });

  test("picks the newest matching chat across pages", async () => {
    const newest = "00000000-0000-4000-8000-000000000002";
    chatPages = [
      [chat()],
      [
        chat({ id: newest, updated_at: "2026-01-03T00:00:00Z" }),
        chat({
          id: "00000000-0000-4000-8000-000000000003",
          is_group: true,
          updated_at: "2026-01-04T00:00:00Z",
        }),
      ],
    ];
    await connect();
    expect(loadRawConfig().imessage).toMatchObject({ chatId: newest });
  });

  test("reports why there is no chat yet and changes nothing", async () => {
    chatPages = [[]];
    expect(await connect()).toEqual({ status: "waiting_for_text" });
    chatPages = [[chat({ is_group: true })]];
    expect(await connect()).toEqual({ status: "waiting_for_text" });
    chatPages = [[chat({ service: "SMS" })]];
    expect(await connect()).toEqual({ status: "not_imessage" });
    linqStatus = 403;
    expect(await connect()).toEqual({ status: "token_refused" });

    expect(ipcCalls).toEqual([]);
    expect(loadRawConfig().imessage).toBeUndefined();
  });

  test("refuses an address it cannot vouch for", async () => {
    expect(await connect("2025550123")).toEqual({ status: "invalid_address" });
    expect(await connect(LINE)).toEqual({ status: "invalid_address" });
    addressOwner = "someone-else";
    expect(await connect()).toEqual({ status: "address_in_use" });

    expect(
      ipcCalls.some((call) => call.method === "upsert_verified_channel"),
    ).toBe(false);
    expect(loadRawConfig().imessage).toBeUndefined();
  });

  test("retires a previous address but not the same one", async () => {
    addressOwner = "guardian";
    activeAddress = OWNER;
    await connect();
    expect(writes()).toEqual(["upsert_verified_channel"]);

    ipcCalls.length = 0;
    activeAddress = "+12025550177";
    await connect();
    expect(writes()).toEqual([
      "mark_channel_revoked",
      "upsert_verified_channel",
    ]);
    expect(
      ipcCalls.find((call) => call.method === "mark_channel_revoked")?.params,
    ).toEqual({
      contactChannelId: "current-channel",
      reason: "guardian_binding_revoked",
    });
  });

  test("stays off when the gateway does not accept the address", async () => {
    gatewayVerifies = false;
    await expect(connect()).rejects.toMatchObject({ statusCode: 503 });
    expect(loadRawConfig().imessage).toBeUndefined();
  });

  test("disconnecting clears the token and the chat", async () => {
    await connect();
    expect(await clearIMessageChannelConfig()).toEqual({
      hasToken: false,
      connected: false,
    });
    expect(await storedToken()).toBeUndefined();
    expect(loadRawConfig().imessage).toBeUndefined();
    await expect(connect()).rejects.toMatchObject({ statusCode: 409 });
  });
});

test("only the guardian can register an address, and never over IPC", () => {
  const endpoint = "integrations/imessage/connect";
  expect(ROUTES.find((route) => route.endpoint === endpoint)).toMatchObject({
    requireGuardian: true,
  });
  expect(
    routeDefinitionsToIpcMethods(ROUTES).some(
      (route) => route.endpoint === endpoint,
    ),
  ).toBe(false);
});

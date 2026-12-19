import { rmSync } from "node:fs";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";

import { loadRawConfig } from "../config/loader.js";
import {
  clearAgentMailChannelConfig,
  connectAgentMailInbox,
  getAgentMailChannelConfig,
  listAgentMailInboxes,
  saveAgentMailKey,
  setAgentMailConversation,
} from "../daemon/handlers/config-agentmail-channel.js";
import { createConversation } from "../persistence/conversation-crud.js";
import { initializeDb } from "../persistence/db-init.js";
import { credentialKey } from "../security/credential-key.js";
import {
  _resetBackend,
  deleteSecureKeyAsync,
  getSecureKeyAsync,
} from "../security/secure-keys.js";
import { _setMetadataPath } from "../tools/credentials/metadata-store.js";
import { assertNotLiveDb } from "./assert-not-live-db.js";
import { setStorePathForTesting } from "./encrypted-store-test-helpers.js";
import { setConfig } from "./helpers/set-config.js";

await initializeDb();

const API_KEY = credentialKey("agentmail", "api_key");
const KEY = "agentmail-test-key";
const FIRST = { inboxId: "first", address: "first@example.com" };
const SECOND = { inboxId: "second", address: "second@example.com" };

const originalFetch = globalThis.fetch;
let agentMailStatus = 200;
let pages: { inboxId: string; address: string }[][] = [];

const testDir = process.env.VELLUM_WORKSPACE_DIR!;
const storePath = join(testDir, "agentmail-config-keys.enc");
const metadataPath = join(testDir, "agentmail-config-metadata.json");

beforeEach(async () => {
  agentMailStatus = 200;
  pages = [[FIRST], [SECOND]];
  setConfig("email", undefined);
  assertNotLiveDb(storePath);
  rmSync(storePath, { force: true });
  assertNotLiveDb(metadataPath);
  rmSync(metadataPath, { force: true });
  setStorePathForTesting(storePath);
  _resetBackend();
  _setMetadataPath(metadataPath);
  await deleteSecureKeyAsync(API_KEY);

  globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://api.agentmail.to/v0/inboxes",
    );
    expect(new Headers(init?.headers).get("authorization")).toBe(
      `Bearer ${KEY}`,
    );
    if (agentMailStatus !== 200) {
      return new Response("{}", { status: agentMailStatus });
    }
    const page = Number(url.searchParams.get("page_token") ?? 0);
    return Response.json({
      inboxes: (pages[page] ?? []).map(({ inboxId, address }) => ({
        inbox_id: inboxId,
        email: address,
      })),
      next_page_token: page + 1 < pages.length ? String(page + 1) : null,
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

const storedKey = () => getSecureKeyAsync(API_KEY);

describe("saving an AgentMail key", () => {
  test("stores a working key, never returns it, and lists every inbox", async () => {
    expect(await saveAgentMailKey(` ${KEY} `)).toEqual({ status: "saved" });
    expect(await storedKey()).toBe(KEY);
    expect(await getAgentMailChannelConfig()).toEqual({
      hasKey: true,
      connected: false,
    });
    expect(await listAgentMailInboxes()).toEqual({
      status: "ok",
      inboxes: [FIRST, SECOND],
    });
  });

  test("stores nothing when the key cannot be used", async () => {
    agentMailStatus = 401;
    expect(await saveAgentMailKey(KEY)).toEqual({ status: "key_refused" });
    agentMailStatus = 200;
    pages = [[]];
    expect(await saveAgentMailKey(KEY)).toEqual({ status: "no_inboxes" });
    agentMailStatus = 503;
    await expect(saveAgentMailKey(KEY)).rejects.toMatchObject({
      statusCode: 502,
    });
    expect(await storedKey()).toBeUndefined();
  });
});

describe("with a key stored", () => {
  beforeEach(async () => {
    await saveAgentMailKey(KEY);
  });

  test("connects one of the key's inboxes and keeps the other email settings", async () => {
    setConfig("email", { address: "webhook@example.com" });
    expect(await connectAgentMailInbox("someone-else")).toEqual({
      status: "inbox_not_found",
    });
    expect(await connectAgentMailInbox("second")).toEqual({
      status: "connected",
    });
    expect(loadRawConfig().email).toEqual({
      address: "webhook@example.com",
      agentmail: SECOND,
    });
    expect(await getAgentMailChannelConfig()).toEqual({
      hasKey: true,
      connected: true,
      address: SECOND.address,
    });
  });

  test("chooses a conversation, keeps it across inboxes, and clears it", async () => {
    await expect(setAgentMailConversation(null)).rejects.toMatchObject({
      statusCode: 409,
    });
    await connectAgentMailInbox("first");
    await expect(setAgentMailConversation("missing")).rejects.toMatchObject({
      statusCode: 404,
    });

    const { id } = createConversation("Chat");
    expect(await setAgentMailConversation(id)).toMatchObject({
      conversationId: id,
    });
    await connectAgentMailInbox("second");
    expect(await getAgentMailChannelConfig()).toMatchObject({
      address: SECOND.address,
      conversationId: id,
    });

    await setAgentMailConversation(null);
    expect(loadRawConfig().email).toEqual({ agentmail: SECOND });
  });

  test("disconnecting clears the key and the inbox, and nothing else", async () => {
    setConfig("email", { address: "webhook@example.com" });
    await connectAgentMailInbox("first");
    expect(await clearAgentMailChannelConfig()).toEqual({
      hasKey: false,
      connected: false,
    });
    expect(await storedKey()).toBeUndefined();
    expect(loadRawConfig().email).toEqual({ address: "webhook@example.com" });
    await expect(connectAgentMailInbox("first")).rejects.toMatchObject({
      statusCode: 409,
    });
  });
});

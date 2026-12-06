import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  spyOn,
  test,
} from "bun:test";
import { eq } from "drizzle-orm";
import pino from "pino";

import { testSecurityDir } from "../__tests__/test-preload.js";
import type { GatewayConfig } from "../config.js";
import {
  getGatewayDb,
  initGatewayDb,
  resetGatewayDb,
} from "../db/connection.js";
import { contacts, contactChannels } from "../db/schema.js";
import { IMessageChannel } from "./channel.js";
import { LinqClient } from "./linq/client.js";
import { LinqRelayListener } from "./linq/relay.js";

const LINE = "+12025550155";
const GUARDIAN = "+12025550142";
const CHAT = "fixture-chat";
const log = pino({ level: "silent" });
const config = {
  gatewayInternalBaseUrl: "http://gateway.test",
} as GatewayConfig;

const realSetTimeout = globalThis.setTimeout;
const settle = () =>
  new Promise<void>((resolve) => realSetTimeout(resolve, 100));

let channel: IMessageChannel | undefined;
let startRelay: ReturnType<typeof spyOn<LinqRelayListener, "start">>;
let stopRelay: ReturnType<typeof spyOn<LinqRelayListener, "stop">>;
let timer: ReturnType<typeof spyOn<typeof globalThis, "setTimeout">>;

const channelId = "fixture-owner-imessage";
const contactId = "fixture-owner";
const verifiedAt = Date.now();

beforeAll(async () => {
  await initGatewayDb();
  getGatewayDb()
    .insert(contacts)
    .values({
      id: contactId,
      displayName: "Owner",
      role: "guardian",
      principalId: "owner-principal",
      createdAt: verifiedAt,
      updatedAt: verifiedAt,
    })
    .run();
});
afterAll(resetGatewayDb);
beforeEach(() => {
  const db = getGatewayDb();
  db.delete(contactChannels).where(eq(contactChannels.id, channelId)).run();
  db.insert(contactChannels)
    .values({
      id: channelId,
      contactId,
      type: "imessage",
      address: GUARDIAN,
      status: "active",
      verifiedAt,
      verifiedVia: "manual",
      createdAt: verifiedAt,
      updatedAt: verifiedAt,
    })
    .run();
  timer = spyOn(globalThis, "setTimeout").mockImplementation(
    new Proxy(realSetTimeout, {
      apply(target, thisArg, [callback, delay, ...args]) {
        return Reflect.apply(target, thisArg, [
          callback,
          delay === 20_000 ? 10 : delay,
          ...args,
        ]);
      },
    }),
  );
  startRelay = spyOn(LinqRelayListener.prototype, "start").mockResolvedValue(
    undefined,
  );
  stopRelay = spyOn(LinqRelayListener.prototype, "stop").mockResolvedValue(
    undefined,
  );
});
afterEach(async () => {
  await channel?.stop();
  channel = undefined;
  startRelay.mockRestore();
  stopRelay.mockRestore();
  timer.mockRestore();
});

const validChat = {
  id: CHAT,
  is_group: false,
  handles: [
    { handle: LINE, is_me: true },
    { handle: GUARDIAN, is_me: false },
  ],
};

function fixture(fault?: { path: "line" | "chat"; response: Response }) {
  const reads: string[] = [];
  let failed = false;
  channel = new IMessageChannel({
    config,
    log,
    token: "fixture-token",
    chatId: CHAT,
    guardianHandle: GUARDIAN,
    stateDir: testSecurityDir,
    notifyRecordActivity: () => {},
    client: new LinqClient({
      token: "fixture-token",
      fetch: async (url) => {
        const path = new URL(url).pathname;
        if (path.endsWith("/phone_numbers")) {
          reads.push("line");
          if (fault?.path === "line" && !failed) {
            failed = true;
            return fault.response;
          }
          return Response.json({
            phone_numbers: [{ id: "line-1", phone_number: LINE }],
          });
        }
        if (path.endsWith(`/chats/${CHAT}`)) {
          reads.push("chat");
          if (fault?.path === "chat" && !failed) {
            failed = true;
            return fault.response;
          }
          return Response.json(validChat);
        }
        if (path.endsWith(`/chats/${CHAT}/messages`))
          return Response.json({ messages: [] });
        throw new Error(`Unexpected fixture request: ${path}`);
      },
    }),
  });
  return { channel, reads };
}

for (const path of ["line", "chat"] as const) {
  test(`recovers from a transient ${path} lookup failure without another reconciliation`, async () => {
    const h = fixture({ path, response: new Response(null, { status: 503 }) });
    await h.channel.start();
    expect(startRelay).not.toHaveBeenCalled();
    await settle();
    expect(startRelay).toHaveBeenCalledTimes(1);
    expect(
      h.reads.filter((item) => item === path).length,
    ).toBeGreaterThanOrEqual(2);
  });
}

test("an invalid binding and a refused token both stay off without retrying", async () => {
  for (const response of [
    Response.json({ ...validChat, is_group: true }),
    new Response(null, { status: 403 }),
  ]) {
    const h = fixture({ path: "chat", response });
    await h.channel.start();
    await settle();
    expect(startRelay).not.toHaveBeenCalled();
    expect(h.reads).toEqual(["line", "chat"]);
    await h.channel.stop();
  }
});

test("stopping the channel cancels a pending startup retry", async () => {
  const h = fixture({
    path: "line",
    response: new Response(null, { status: 429 }),
  });
  await h.channel.start();
  await h.channel.stop();
  await settle();
  expect(h.reads).toEqual(["line"]);
  expect(startRelay).not.toHaveBeenCalled();
});

function ownerChannel() {
  return getGatewayDb()
    .select()
    .from(contactChannels)
    .where(eq(contactChannels.id, channelId))
    .get();
}

test("links the provider-verified direct chat to the existing owner before listening", async () => {
  expect(ownerChannel()?.externalChatId).toBeNull();
  await fixture().channel.start();
  expect(ownerChannel()).toMatchObject({
    externalChatId: CHAT,
    verifiedAt,
    verifiedVia: "manual",
    status: "active",
  });
  expect(startRelay).toHaveBeenCalledTimes(1);
});

test("never links an unattested, revoked, denied, missing or already differently linked owner channel", async () => {
  const cases = [
    { verifiedAt: null },
    { status: "revoked" },
    { policy: "deny" },
    { externalChatId: "other-chat" },
    null,
  ];
  for (const update of cases) {
    const db = getGatewayDb();
    if (update) {
      db.update(contactChannels)
        .set({
          verifiedAt,
          status: "active",
          policy: "allow",
          externalChatId: null,
          ...update,
        })
        .where(eq(contactChannels.id, channelId))
        .run();
    } else {
      db.delete(contactChannels).where(eq(contactChannels.id, channelId)).run();
    }
    const before = ownerChannel();
    const h = fixture();
    await h.channel.start();
    expect(ownerChannel()).toEqual(before);
    expect(startRelay).not.toHaveBeenCalled();
    await h.channel.stop();
  }
});

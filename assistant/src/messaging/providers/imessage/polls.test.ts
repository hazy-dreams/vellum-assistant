import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";

const env = await import("../../../config/env.js");
mock.module("../../../config/env.js", () => ({
  ...env,
  isHttpAuthDisabled: () => true,
}));

const conversations = new Map<string, unknown>();
const registry = await import("../../../daemon/conversation-registry.js");
mock.module("../../../daemon/conversation-registry.js", () => ({
  ...registry,
  findConversation: (id: string) => conversations.get(id),
}));
const identity = await import("../../../runtime/local-actor-identity.js");
mock.module("../../../runtime/local-actor-identity.js", () => ({
  ...identity,
  findLocalGuardianPrincipalId: async () => "principal-1",
}));

const { handleChannelInbound, setAdapterProcessMessage } =
  await import("../../../__tests__/helpers/channel-test-adapter.js");
const gatewayIpc = await import("../../../ipc/gateway-client.js");
const { getDb } = await import("../../../persistence/db-connection.js");
const { initializeDb } = await import("../../../persistence/db-init.js");
const pendingInteractions =
  await import("../../../runtime/pending-interactions.js");
const secureKeys = await import("../../../security/secure-keys.js");
const { deliverDirect } = await import("../index.js");
const { resolvePollVote, sendApproval } = await import("./polls.js");

await initializeDb();

const CHAT = "550e8400-e29b-41d4-a716-446655440000";
const HANDLE = "+12025550142";
const CALLBACK = `http://gateway.test/deliver/imessage?chatId=${CHAT}`;
const approval = {
  requestId: "req-1",
  actions: [
    { id: "approve_once", label: "Allow once" },
    { id: "reject", label: "Deny" },
  ],
  plainTextFallback: 'Reply "K7Q2XM yes" to allow.',
};

/** Requests Linq got, as the endpoint and its body. */
const requests: { path: string; body: Record<string, any> }[] = [];
let pollResponse: () => Response;
let restore: (() => void)[] = [];

beforeEach(() => {
  requests.length = 0;
  conversations.clear();
  pendingInteractions.clear();
  for (const table of [
    "channel_inbound_events",
    "conversation_keys",
    "memory_checkpoints",
    "messages",
    "external_conversation_bindings",
    "conversations",
  ]) {
    getDb().run(`DELETE FROM ${table}`);
  }
  writeFileSync(
    join(process.env.VELLUM_WORKSPACE_DIR!, "config.json"),
    JSON.stringify({
      imessage: { enabled: true, chatId: CHAT, guardianHandle: HANDLE },
    }),
  );
  pollResponse = () =>
    Response.json({
      chat_id: CHAT,
      message_id: "poll-1",
      poll: {
        options: [
          { option_id: "opt-a", text: "Allow once" },
          { option_id: "opt-b", text: "Deny" },
        ],
      },
    });
  const answer = async (url: unknown, init?: RequestInit) => {
    const path = String(url).split("/").at(-1)!;
    requests.push({ path, body: JSON.parse(String(init?.body)) });
    return path === "polls"
      ? pollResponse()
      : Response.json({
          chat_id: CHAT,
          message: { id: `text-${requests.length}`, service: "iMessage" },
        });
  };
  const spies = [
    spyOn(gatewayIpc, "ipcCall").mockResolvedValue({
      guardians: [
        {
          channelType: "imessage",
          address: HANDLE,
          contactId: "guardian-1",
          principalId: "principal-1",
          externalChatId: CHAT,
          status: "active",
        },
      ],
    }),
    spyOn(secureKeys, "getSecureKeyAsync").mockResolvedValue("mock-token"),
    spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(answer, { preconnect: () => {} }) as typeof fetch,
    ),
  ];
  restore = spies.map((spy) => () => spy.mockRestore());
});
afterEach(() => restore.forEach((run) => run()));

const texts = () =>
  requests
    .filter(({ path }) => path === "messages")
    .map(({ body }) => body.message.parts[0].value);
const ask = (overrides?: Partial<typeof approval>) =>
  sendApproval(CHAT, "Run ls?", { ...approval, ...overrides }, "key", HANDLE);

describe("sendApproval", () => {
  test("texts the question, then polls its options", async () => {
    expect(await ask()).toBe("poll-1");
    expect(texts()).toEqual(["Run ls?"]);
    expect(requests.at(-1)).toEqual({
      path: "polls",
      body: {
        poll: {
          options: [{ text: "Allow once" }, { text: "Deny" }],
          idempotency_key: "key:poll",
        },
      },
    });
    expect(resolvePollVote("poll:poll-1:opt-a")).toBe("apr:req-1:approve_once");
    expect(resolvePollVote("poll:poll-1:opt-b")).toBe("apr:req-1:reject");
  });

  test("asks for a typed reply when there is no usable poll", async () => {
    const refused = () => new Response("no", { status: 400 });
    const swapped = () =>
      Response.json({
        chat_id: CHAT,
        message_id: "poll-1",
        poll: {
          options: [
            { option_id: "opt-a", text: "Deny" },
            { option_id: "opt-b", text: "Allow once" },
          ],
        },
      });
    for (const response of [refused, swapped]) {
      requests.length = 0;
      pollResponse = response;
      expect(await ask()).toBe("text-3");
      expect(texts()).toEqual(["Run ls?", approval.plainTextFallback]);
      expect(resolvePollVote("poll:poll-1:opt-a")).toBeUndefined();
    }
  });

  test("doesn't poll a question with fewer than two options", async () => {
    await ask({ actions: [] });
    expect(texts()).toEqual(["Run ls?", approval.plainTextFallback]);
    expect(requests).toHaveLength(2);
  });

  test("knows nothing of other polls or options", async () => {
    await ask();
    expect(resolvePollVote("poll:poll-2:opt-a")).toBeUndefined();
    expect(resolvePollVote("poll:poll-1:opt-c")).toBeUndefined();
  });

  test("remembers only the newest hundred polls", async () => {
    await ask();
    const older = Array.from({ length: 99 }, (_, i) => `later-${i}`);
    for (const id of [...older, "newest"]) {
      const body = (await pollResponse().json()) as object;
      const next = { ...body, message_id: id };
      const before = pollResponse;
      pollResponse = () => Response.json(next);
      await ask();
      pollResponse = before;
    }
    expect(resolvePollVote("poll:poll-1:opt-a")).toBeUndefined();
    expect(resolvePollVote("poll:later-0:opt-a")).toBeDefined();
    expect(resolvePollVote("poll:newest:opt-a")).toBeDefined();
  });
});

function inbound(overrides: Record<string, unknown>, trustClass = "guardian") {
  const { externalMessageId = `event-${Math.random()}`, ...rest } = overrides;
  return handleChannelInbound(
    new Request("http://localhost/channels/inbound", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Gateway-Origin": "test-token",
      },
      body: JSON.stringify({
        sourceChannel: "imessage",
        interface: "imessage",
        conversationExternalId: CHAT,
        externalMessageId,
        actorExternalId: HANDLE,
        replyCallbackUrl: CALLBACK,
        sourceMetadata: {
          messageId: "poll-1",
          trustVerdict: {
            trustClass,
            canonicalSenderId: HANDLE,
            contactId: "contact-1",
            channelId: "channel-1",
            type: "imessage",
            address: HANDLE,
            externalChatId: CHAT,
            status: "active",
            policy: "allow",
            guardianExternalUserId: HANDLE,
            guardianDeliveryChatId: CHAT,
            guardianPrincipalId: "principal-1",
          },
        },
        ...rest,
      }),
    }),
  ).then((res) => res.json() as Promise<Record<string, unknown>>);
}

const vote = (option: string, trustClass?: string) =>
  inbound(
    {
      eventKind: "button",
      content: "",
      callbackData: `poll:poll-1:${option}`,
    },
    trustClass,
  );

describe("a vote", () => {
  async function pendingApproval() {
    await inbound({ content: "run ls", externalMessageId: "msg-1" });
    const [row] = getDb()
      .$client.prepare(
        "SELECT conversation_id AS id FROM channel_inbound_events",
      )
      .all() as { id: string }[];
    const respond = mock((requestId: string, _decision: string) => {
      pendingInteractions.resolve(requestId);
    });
    conversations.set(row!.id, {
      handleConfirmationResponse: respond,
      ensureActorScopedHistory: async () => {},
    });
    pendingInteractions.register("req-1", {
      conversationId: row!.id,
      kind: "confirmation",
      confirmationDetails: {
        toolName: "execute_shell",
        input: { command: "ls" },
        riskLevel: "high",
        allowlistOptions: [],
        scopeOptions: [],
      },
    });
    // The whole path the runtime's own approval prompt takes.
    await deliverDirect(CALLBACK, { chatId: CHAT, text: "Run ls?", approval });
    return respond;
  }

  test("decides the approval its poll asked about", async () => {
    for (const [option, decision] of [
      ["opt-a", "allow"],
      ["opt-b", "deny"],
    ] as const) {
      getDb().run("DELETE FROM channel_inbound_events");
      pendingInteractions.clear();
      const respond = await pendingApproval();
      expect(await vote(option)).toMatchObject({ accepted: true });
      expect(respond).toHaveBeenCalledTimes(1);
      expect(respond.mock.calls[0]!.slice(0, 2)).toEqual(["req-1", decision]);
    }
  });

  test("decides nothing from anyone but the guardian, or twice", async () => {
    const respond = await pendingApproval();
    await vote("opt-a", "trusted_contact");
    expect(respond).not.toHaveBeenCalled();
    await vote("opt-b");
    await vote("opt-a");
    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond.mock.calls[0]!.slice(0, 2)).toEqual(["req-1", "deny"]);
  });

  test("in a poll that asked nothing decides nothing and wakes no turn", async () => {
    const respond = await pendingApproval();
    const turn = mock(async () => ({ messageId: "row-1" }));
    setAdapterProcessMessage(turn);
    try {
      expect(await vote("opt-z")).toMatchObject({ approval: "stale_ignored" });
      // Nor does one left over from an approval that is no longer open.
      await vote("opt-a");
      respond.mockClear();
      expect(await vote("opt-b")).toMatchObject({ approval: "stale_ignored" });
    } finally {
      setAdapterProcessMessage(undefined);
    }
    expect(respond).not.toHaveBeenCalled();
    expect(turn).not.toHaveBeenCalled();
  });
});

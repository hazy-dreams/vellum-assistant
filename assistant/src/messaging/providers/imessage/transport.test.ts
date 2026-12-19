import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";

const gatewayIpc = await import("../../../ipc/gateway-client.js");
let ipc: ReturnType<typeof spyOn<typeof gatewayIpc, "ipcCall">>;
const guardian = {
  channelType: "imessage",
  address: "+12025550142",
  contactId: "guardian-1",
  principalId: "principal-1",
  externalChatId: "550e8400-e29b-41d4-a716-446655440000",
  status: "active",
};

const token = "mock-linq-token";
const secureKeys = await import("../../../security/secure-keys.js");
let getToken: ReturnType<typeof spyOn<typeof secureKeys, "getSecureKeyAsync">>;

const {
  deliverDirect,
  sendChannelReaction,
  setChannelActivity,
  supportsChannelActivity,
  supportsChannelReaction,
} = await import("../index.js");
const chatId = "550e8400-e29b-41d4-a716-446655440000";
const callback = `http://gateway.test/deliver/imessage?chatId=${chatId}`;
const payload = {
  chatId,
  text: "hello there",
  idempotencyKey: "reply:row-1:0",
};
function fakeFetch(fn: () => Promise<Response>): typeof fetch {
  return Object.assign(fn, { preconnect: () => {} });
}

let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;

function configure(enabled: boolean) {
  writeFileSync(
    join(process.env.VELLUM_WORKSPACE_DIR!, "config.json"),
    JSON.stringify({
      imessage: { enabled, chatId, guardianHandle: guardian.address },
    }),
  );
}

beforeEach(() => {
  configure(true);
  ipc = spyOn(gatewayIpc, "ipcCall").mockResolvedValue({
    guardians: [guardian],
  });
  getToken = spyOn(secureKeys, "getSecureKeyAsync").mockImplementation(
    async (key) => (key === "credential/linq/api_token" ? token : undefined),
  );
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    fakeFetch(async () => {
      throw new Error("Unexpected network call in transport test");
    }),
  );
});
afterEach(() => {
  fetchSpy.mockRestore();
  getToken.mockRestore();
  ipc.mockRestore();
});

test("dispatches one pinned iMessage bubble and returns the acknowledgement", async () => {
  fetchSpy.mockImplementationOnce(
    fakeFetch(async () =>
      Response.json({
        chat_id: chatId,
        message: {
          id: "message-1",
          service: "iMessage",
          delivery_status: "queued",
        },
      }),
    ),
  );
  expect(await deliverDirect(callback, payload)).toEqual({
    ok: true,
    ts: "message-1",
    messageIds: ["message-1"],
  });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  const [url, init] = fetchSpy.mock.calls[0]!;
  expect(url).toBe(
    `https://api.linqapp.com/api/partner/v3/chats/${chatId}/messages`,
  );
  expect(init?.method).toBe("POST");
  expect(init?.redirect).toBe("error");
  expect(new Headers(init?.headers).get("Authorization")).toBe(
    `Bearer ${token}`,
  );
  expect(JSON.parse(String(init?.body))).toEqual({
    message: {
      preferred_service: "iMessage",
      idempotency_key: payload.idempotencyKey,
      parts: [{ type: "text", value: payload.text }],
    },
  });
});

test("sends a one-shot text without a key under a fresh key each time", async () => {
  for (const id of ["m1", "m2"]) {
    fetchSpy.mockImplementationOnce(
      fakeFetch(async () =>
        Response.json({
          chat_id: chatId,
          message: { id, service: "iMessage" },
        }),
      ),
    );
  }
  const oneShot = { chatId, text: "Which request? Reply with its code." };
  await expect(deliverDirect(callback, oneShot)).resolves.toMatchObject({
    ok: true,
    ts: "m1",
  });
  await expect(deliverDirect(callback, oneShot)).resolves.toMatchObject({
    ok: true,
    ts: "m2",
  });
  const keys = fetchSpy.mock.calls.map(
    ([, init]) => JSON.parse(String(init?.body)).message.idempotency_key,
  );
  expect(keys[0]).toStartWith("oneshot:");
  expect(keys[1]).toStartWith("oneshot:");
  expect(keys[0]).not.toBe(keys[1]);
});

test("fails locally for a mismatched pin, a non-text payload, or a disabled channel", async () => {
  await expect(
    deliverDirect("/deliver/imessage?chatId=wrong", payload),
  ).rejects.toThrow("does not match");
  for (const unsupported of [
    { ...payload, text: "" },
    { ...payload, approval: { requestId: "r", actions: [] } },
    { ...payload, audience: { kind: "oneReader", userId: "u" } },
  ]) {
    await expect(
      deliverDirect(callback, unsupported as typeof payload),
    ).rejects.toThrow("text replies only");
  }
  configure(false);
  await expect(deliverDirect(callback, payload)).rejects.toThrow(
    "does not match",
  );
  expect(fetchSpy).not.toHaveBeenCalled();
});

test("looks up the current guardian before every persisted send, including retries", async () => {
  fetchSpy.mockImplementationOnce(
    fakeFetch(async () =>
      Response.json({
        chat_id: chatId,
        message: { id: "m1", service: "iMessage" },
      }),
    ),
  );
  await expect(deliverDirect(callback, payload)).resolves.toMatchObject({
    ok: true,
  });
  ipc.mockResolvedValue({ guardians: [] });
  await expect(deliverDirect(callback, payload)).rejects.toThrow(
    "no active guardian",
  );
  expect(ipc.mock.calls.map(([method, params]) => [method, params])).toEqual([
    ["resolve_guardian_delivery", { channelTypes: ["imessage"] }],
    ["resolve_guardian_delivery", { channelTypes: ["imessage"] }],
  ]);
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});

test("does not submit without a matching authoritative guardian binding", async () => {
  for (const invalid of [
    { ...guardian, status: "revoked" },
    { ...guardian, address: "+12025550100" },
    { ...guardian, externalChatId: "another-chat" },
    { ...guardian, principalId: null },
  ]) {
    ipc.mockResolvedValue({ guardians: [invalid] });
    await expect(deliverDirect(callback, payload)).rejects.toThrow(
      "no active guardian",
    );
  }
  ipc.mockRejectedValue(new Error("gateway unavailable"));
  await expect(deliverDirect(callback, payload)).rejects.toThrow(
    "guardian lookup unavailable",
  );
  expect(fetchSpy).not.toHaveBeenCalled();
});

test("records acknowledged SMS and RCS fallback without surfacing a retryable error", async () => {
  for (const service of ["SMS", "RCS"]) {
    fetchSpy.mockImplementationOnce(
      fakeFetch(async () =>
        Response.json({
          chat_id: chatId,
          message: { id: "message-1", service, delivery_status: "queued" },
        }),
      ),
    );
    expect(await deliverDirect(callback, payload)).toEqual({
      ok: true,
      ts: "message-1",
      messageIds: ["message-1"],
    });
  }
  expect(fetchSpy).toHaveBeenCalledTimes(2);
});

test("accepts a send whose transport Linq has not settled yet", async () => {
  for (const message of [
    { id: "message-1", service: null, delivery_status: "queued" },
    { id: "message-1", delivery_status: "queued" },
  ]) {
    fetchSpy.mockImplementationOnce(
      fakeFetch(async () => Response.json({ chat_id: chatId, message })),
    );
    expect(await deliverDirect(callback, payload)).toEqual({
      ok: true,
      ts: "message-1",
      messageIds: ["message-1"],
    });
  }
  expect(fetchSpy).toHaveBeenCalledTimes(2);
});

test("rejects wrong-chat, unknown-service, or failed acknowledgements", async () => {
  const cases = [
    [
      { chat_id: "another-chat", message: { id: "message-1" } },
      "did not acknowledge the target chat",
    ],
    [
      { chat_id: chatId, message: { id: "message-1", service: "unknown" } },
      "acknowledged an unknown protocol",
    ],
    [
      {
        chat_id: chatId,
        message: {
          id: "message-1",
          service: "SMS",
          delivery_status: "failed",
        },
      },
      "reported a failed send",
    ],
  ] as const;
  for (const [body, reason] of cases) {
    fetchSpy.mockImplementationOnce(fakeFetch(async () => Response.json(body)));
    await expect(deliverDirect(callback, payload)).rejects.toThrow(reason);
  }
  expect(fetchSpy).toHaveBeenCalledTimes(cases.length);
});

test("retries a transient Linq failure within seconds, reusing the key", async () => {
  const waits: number[] = [];
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((
    run: () => void,
    ms?: number,
  ) => {
    waits.push(ms ?? 0);
    run();
    return 0;
  }) as unknown as typeof setTimeout);
  try {
    fetchSpy
      .mockImplementationOnce(
        fakeFetch(async () => new Response("busy", { status: 503 })),
      )
      .mockImplementationOnce(
        fakeFetch(async () => {
          throw new Error("socket hang up");
        }),
      )
      .mockImplementationOnce(
        fakeFetch(async () =>
          Response.json({
            chat_id: chatId,
            message: { id: "message-1", service: "iMessage" },
          }),
        ),
      );
    expect(await deliverDirect(callback, payload)).toMatchObject({
      ts: "message-1",
    });
  } finally {
    timers.mockRestore();
  }
  expect(fetchSpy).toHaveBeenCalledTimes(3);
  const keys = fetchSpy.mock.calls.map(
    ([, init]) => JSON.parse(String(init?.body)).message.idempotency_key,
  );
  expect(new Set(keys)).toEqual(new Set([payload.idempotencyKey]));
  expect(waits).toHaveLength(2);
  expect(waits[0]).toBeGreaterThanOrEqual(1_000);
  expect(waits[0]).toBeLessThan(2_000);
  expect(waits[1]).toBeGreaterThanOrEqual(2_000);
  expect(waits[1]).toBeLessThan(4_000);
});

test("does not repeat a send Linq refused outright", async () => {
  fetchSpy.mockImplementationOnce(
    fakeFetch(async () => new Response("bad", { status: 400 })),
  );
  await expect(deliverDirect(callback, payload)).rejects.toThrow(
    "Linq refused the iMessage send",
  );
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});

test("shows typing while busy and clears it when the turn ends", async () => {
  fetchSpy.mockImplementation(
    fakeFetch(async () => new Response(null, { status: 204 })),
  );
  expect(supportsChannelActivity(callback)).toBe(true);
  for (const phase of ["thinking", "tool_running", "idle"] as const) {
    expect(await setChannelActivity(callback, { chatId, phase })).toEqual({
      ok: true,
    });
  }
  expect(
    fetchSpy.mock.calls.map(([url, init]) => [String(url), init?.method]),
  ).toEqual([
    [`https://api.linqapp.com/api/partner/v3/chats/${chatId}/typing`, "POST"],
    [`https://api.linqapp.com/api/partner/v3/chats/${chatId}/typing`, "POST"],
    [`https://api.linqapp.com/api/partner/v3/chats/${chatId}/typing`, "DELETE"],
  ]);
  expect(
    new Headers(fetchSpy.mock.calls[0]![1]?.headers).get("Authorization"),
  ).toBe(`Bearer ${token}`);
});

test("never shows typing outside the pinned chat", async () => {
  await expect(
    setChannelActivity("/deliver/imessage?chatId=wrong", {
      chatId: "wrong",
      phase: "thinking",
    }),
  ).rejects.toThrow("does not match");
  configure(false);
  await expect(
    setChannelActivity(callback, { chatId, phase: "thinking" }),
  ).rejects.toThrow("does not match");
  expect(fetchSpy).not.toHaveBeenCalled();
});

const reaction = {
  chatId,
  messageId: "message-1",
  emoji: "\u{1F44D}",
  action: "add",
} as const;

test("reacts with a native tapback when iMessage has one, and a custom emoji otherwise", async () => {
  fetchSpy.mockImplementation(
    fakeFetch(async () => new Response(null, { status: 202 })),
  );
  expect(supportsChannelReaction("imessage")).toBe(true);
  const cases = [
    ["\u2764\uFE0F", { type: "love" }],
    ["\u2764", { type: "love" }],
    ["\u{1F44D}", { type: "like" }],
    ["\u{1F44E}", { type: "dislike" }],
    ["\u{1F602}", { type: "laugh" }],
    ["\u203C\uFE0F", { type: "emphasize" }],
    ["\u2753", { type: "question" }],
    ["\u{1F60D}", { type: "custom", custom_emoji: "\u{1F60D}" }],
    [
      "\u2764\uFE0F\u200D\u{1F525}",
      { type: "custom", custom_emoji: "\u2764\uFE0F\u200D\u{1F525}" },
    ],
  ] as const;
  for (const [emoji] of cases) {
    expect(
      await sendChannelReaction("imessage", { ...reaction, emoji }),
    ).toEqual({ ok: true });
  }
  expect(
    fetchSpy.mock.calls.map(([, init]) => JSON.parse(String(init?.body))),
  ).toEqual(cases.map(([, body]) => ({ operation: "add", ...body })));

  const [url, init] = fetchSpy.mock.calls[0]!;
  expect(url).toBe(
    "https://api.linqapp.com/api/partner/v3/messages/message-1/reactions",
  );
  expect(init?.method).toBe("POST");
  expect(init?.redirect).toBe("error");
  expect(new Headers(init?.headers).get("Authorization")).toBe(
    `Bearer ${token}`,
  );
});

test("removes a reaction by naming the same one", async () => {
  fetchSpy.mockImplementation(
    fakeFetch(async () => new Response(null, { status: 202 })),
  );
  await sendChannelReaction("imessage", { ...reaction, action: "remove" });
  expect(JSON.parse(String(fetchSpy.mock.calls[0]![1]?.body))).toEqual({
    operation: "remove",
    type: "like",
  });
});

test("reports a reaction Linq refused or never answered as not delivered", async () => {
  fetchSpy
    .mockImplementationOnce(
      fakeFetch(async () => new Response("bad", { status: 400 })),
    )
    .mockImplementationOnce(
      fakeFetch(async () => {
        throw new Error("socket hang up");
      }),
    );
  for (let i = 0; i < 2; i++) {
    expect(await sendChannelReaction("imessage", reaction)).toEqual({
      ok: false,
    });
  }
  expect(fetchSpy).toHaveBeenCalledTimes(2);
});

test("never sends a reaction outside the pinned chat, without a guardian, or for an emoji name", async () => {
  expect(
    await sendChannelReaction("imessage", { ...reaction, chatId: "wrong" }),
  ).toEqual({ ok: false });
  expect(
    await sendChannelReaction("imessage", { ...reaction, emoji: "thumbsup" }),
  ).toEqual({ ok: false });
  ipc.mockResolvedValue({ guardians: [{ ...guardian, status: "revoked" }] });
  expect(await sendChannelReaction("imessage", reaction)).toEqual({
    ok: false,
  });
  configure(false);
  expect(await sendChannelReaction("imessage", reaction)).toEqual({
    ok: false,
  });
  expect(fetchSpy).not.toHaveBeenCalled();
});

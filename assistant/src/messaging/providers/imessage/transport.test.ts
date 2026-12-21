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

const attachmentsStore =
  await import("../../../persistence/attachments-store.js");
let getContent: ReturnType<
  typeof spyOn<typeof attachmentsStore, "getAttachmentContent">
>;

const {
  deliverDirect,
  markChannelRead,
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
  getContent = spyOn(
    attachmentsStore,
    "getAttachmentContent",
  ).mockImplementation((id) => Buffer.from(`bytes of ${id}`));
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    fakeFetch(async () => {
      throw new Error("Unexpected network call in transport test");
    }),
  );
});
afterEach(() => {
  fetchSpy.mockRestore();
  getContent.mockRestore();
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
    { ...payload, text: "", approval: { requestId: "r", actions: [] } },
    { ...payload, audience: { kind: "oneReader", userId: "u" } },
  ]) {
    await expect(
      deliverDirect(callback, unsupported as typeof payload),
    ).rejects.toThrow("Unsupported iMessage payload");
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

const sentMessages = () =>
  fetchSpy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).message);

test("sends styles, effects and the message being answered", async () => {
  fetchSpy.mockImplementation(
    fakeFetch(async () =>
      Response.json({
        chat_id: chatId,
        message: { id: "m1", service: "iMessage" },
      }),
    ),
  );
  await deliverDirect(callback, {
    ...payload,
    text: "**yes**",
    replyToMessageId: "question-1",
  });
  await deliverDirect(callback, { ...payload, text: "\u{1F389}" });
  await deliverDirect(callback, { ...payload, text: "https://a.example/x" });
  expect(sentMessages()).toMatchObject([
    {
      parts: [
        {
          type: "text",
          value: "yes",
          text_decorations: [{ range: [0, 3], style: "bold" }],
        },
      ],
      reply_to: { message_id: "question-1" },
    },
    { effect: { type: "screen", name: "confetti" } },
    { parts: [{ type: "link", value: "https://a.example/x" }] },
  ]);
});

test("sends the words plain when Linq refuses the formatted text", async () => {
  fetchSpy
    .mockImplementationOnce(
      fakeFetch(async () => new Response("no effects", { status: 403 })),
    )
    .mockImplementationOnce(
      fakeFetch(async () =>
        Response.json({
          chat_id: chatId,
          message: { id: "m1", service: "iMessage" },
        }),
      ),
    );
  await expect(
    deliverDirect(callback, { ...payload, text: "**yes**" }),
  ).resolves.toMatchObject({ ts: "m1" });
  expect(sentMessages()[1]).toEqual({
    parts: [{ type: "text", value: "**yes**" }],
    idempotency_key: `${payload.idempotencyKey}:plain`,
    preferred_service: "iMessage",
  });
});

test("does not resend plain when the token or the guardian is refused", async () => {
  fetchSpy.mockImplementation(
    fakeFetch(async () => new Response("bad token", { status: 401 })),
  );
  const styled = { ...payload, text: "**yes**" };
  await expect(deliverDirect(callback, styled)).rejects.toThrow("API token");
  ipc.mockResolvedValue({ guardians: [] });
  await expect(deliverDirect(callback, styled)).rejects.toThrow(
    "no active guardian",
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

test("marks the pinned chat read with the Linq token", async () => {
  fetchSpy.mockImplementation(
    fakeFetch(async () => new Response(null, { status: 204 })),
  );
  expect(await markChannelRead(callback, { chatId })).toEqual({ ok: true });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  const [url, init] = fetchSpy.mock.calls[0]!;
  expect(String(url)).toBe(
    `https://api.linqapp.com/api/partner/v3/chats/${chatId}/read`,
  );
  expect(init?.method).toBe("POST");
  expect(init?.redirect).toBe("error");
  expect(new Headers(init?.headers).get("Authorization")).toBe(
    `Bearer ${token}`,
  );
});

test("reports a refused read receipt and never sends one outside the pinned chat", async () => {
  fetchSpy.mockImplementation(
    fakeFetch(async () => new Response("no", { status: 403 })),
  );
  await expect(markChannelRead(callback, { chatId })).rejects.toThrow(
    "Linq refused the read receipt",
  );
  fetchSpy.mockClear();
  await expect(
    markChannelRead("/deliver/imessage?chatId=wrong", { chatId: "wrong" }),
  ).rejects.toThrow("does not match");
  configure(false);
  await expect(markChannelRead(callback, { chatId })).rejects.toThrow(
    "does not match",
  );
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

const photo = {
  id: "att-1",
  filename: "photo.jpg",
  mimeType: "image/jpeg",
  sizeBytes: 14,
  kind: "image",
};
const report = {
  id: "att-2",
  filename: "report.pdf",
  mimeType: "application/pdf",
  sizeBytes: 14,
  kind: "document",
};

/** A Linq that stores uploads and acknowledges sends, refusing some files. */
function fakeLinq(refused: string[] = []) {
  const calls: { url: string; init: RequestInit }[] = [];
  fetchSpy.mockImplementation(
    Object.assign(
      async (input: unknown, init: RequestInit = {}) => {
        const url = String(input);
        calls.push({ url, init });
        if (url.endsWith("/attachments")) {
          const { filename, content_type } = JSON.parse(String(init.body));
          return refused.includes(filename)
            ? new Response("unsupported", { status: 400 })
            : Response.json({
                attachment_id: `linq-${filename}`,
                upload_url: `https://uploads.test/${filename}?signed=1`,
                required_headers: { "Content-Type": content_type },
              });
        }
        if (url.startsWith("https://uploads.test/")) {
          return new Response(null, { status: 200 });
        }
        const [part] = JSON.parse(String(init.body)).message.parts;
        return Response.json({
          chat_id: chatId,
          message: {
            id: `sent-${part.attachment_id ?? "text"}`,
            service: "iMessage",
          },
        });
      },
      { preconnect: () => {} },
    ),
  );
  const sends = () =>
    calls
      .filter(({ url }) => url.endsWith("/messages"))
      .map(({ init }) => JSON.parse(String(init.body)).message);
  return { calls, sends };
}

test("sends the text first, then each file as its own message", async () => {
  const { calls, sends } = fakeLinq();
  expect(
    await deliverDirect(callback, { ...payload, attachments: [photo, report] }),
  ).toEqual({
    ok: true,
    ts: "sent-text",
    messageIds: ["sent-text"],
    attachmentMessageIds: ["sent-linq-photo.jpg", "sent-linq-report.pdf"],
  });

  expect(
    sends().map(({ parts, idempotency_key }) => [parts, idempotency_key]),
  ).toEqual([
    [[{ type: "text", value: payload.text }], "reply:row-1:0"],
    [
      [{ type: "media", attachment_id: "linq-photo.jpg" }],
      "reply:row-1:0:att-1",
    ],
    [
      [{ type: "media", attachment_id: "linq-report.pdf" }],
      "reply:row-1:0:att-2",
    ],
  ]);

  const request = calls.find(({ url }) => url.endsWith("/attachments"))!;
  expect(JSON.parse(String(request.init.body))).toEqual({
    filename: "photo.jpg",
    content_type: "image/jpeg",
    size_bytes: "bytes of att-1".length,
  });
  const upload = calls.find(({ url }) => url.includes("photo.jpg?signed"))!;
  expect(upload.init.method).toBe("PUT");
  expect(Buffer.from(upload.init.body as Uint8Array).toString()).toBe(
    "bytes of att-1",
  );
  // The presigned URL is another host, so our token must never reach it.
  expect(upload.init.headers).toEqual({ "Content-Type": "image/jpeg" });
});

test("sends a file with no text and reports its message id", async () => {
  fakeLinq();
  expect(
    await deliverDirect(callback, {
      ...payload,
      text: "",
      attachments: [photo],
    }),
  ).toEqual({
    ok: true,
    ts: "sent-linq-photo.jpg",
    attachmentMessageIds: ["sent-linq-photo.jpg"],
  });
});

test("names the files it could not send and still sends the rest", async () => {
  const { sends } = fakeLinq(["refused.bin"]);
  getContent.mockImplementation((id) =>
    id === "gone" ? null : Buffer.from(`bytes of ${id}`),
  );
  await deliverDirect(callback, {
    ...payload,
    attachments: [
      { ...photo, id: "bad", filename: "refused.bin" },
      { ...photo, id: "gone", filename: "missing.jpg" },
      {
        ...photo,
        id: "huge",
        filename: "huge.mov",
        sizeBytes: 100 * 1024 * 1024 + 1,
      },
      report,
    ],
  });
  const [, file, notice] = sends();
  expect(file.parts).toEqual([
    { type: "media", attachment_id: "linq-report.pdf" },
  ]);
  expect(notice.parts[0].value).toContain(
    "These files could not be delivered: refused.bin, missing.jpg, huge.mov",
  );
  expect(notice.idempotency_key).toBe("reply:row-1:0:failed");
  expect(getContent).not.toHaveBeenCalledWith("huge");
});

test("fails a delivery whose only content was files that all failed", async () => {
  fakeLinq(["photo.jpg"]);
  await expect(
    deliverDirect(callback, { ...payload, text: "", attachments: [photo] }),
  ).rejects.toThrow("Every iMessage attachment failed");
});

test("never uploads a file without an active guardian binding", async () => {
  const { calls } = fakeLinq();
  ipc.mockResolvedValue({ guardians: [{ ...guardian, status: "revoked" }] });
  await expect(
    deliverDirect(callback, { ...payload, text: "", attachments: [photo] }),
  ).rejects.toThrow("Every iMessage attachment failed");
  expect(calls).toEqual([]);
});

import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

import { assertNotLiveDb } from "../../__tests__/assert-not-live-db.js";
import { cleanAssistantContent } from "../../daemon/assistant-attachments.js";
import { createInlineAttachment } from "../../persistence/attachments-store.js";
import { createConversation } from "../../persistence/conversation-crud.js";
import { initializeDb } from "../../persistence/db-init.js";
import type { ContentBlock, Message } from "../../providers/types.js";
import {
  ClaudeSdkSessionStore,
  claudeSessionHolds,
  prepareSdkPrompt,
} from "./session.js";

const SESSION_FILENAME = ".claude-sdk-session.json";
const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";
const sessionExists = async (): Promise<boolean> => true;

function user(text: string): Message {
  return { role: "user", content: [{ type: "text", text }] };
}

function assistant(text: string): Message {
  return { role: "assistant", content: [{ type: "text", text }] };
}

function promptContent(prompt: SDKUserMessage) {
  const content = prompt.message.content;
  if (typeof content === "string") {
    throw new Error("Expected structured prompt content");
  }
  return content;
}

function promptText(prompt: SDKUserMessage): string {
  return promptContent(prompt)
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n");
}

let directory: string;
let store: ClaudeSdkSessionStore;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "claude-session-test-"));
  store = new ClaudeSdkSessionStore(directory);
});

afterEach(async () => {
  assertNotLiveDb(directory);
  await rm(directory, { recursive: true, force: true });
});

describe("ClaudeSdkSessionStore", () => {
  test("writes a non-secret mapping before a query can launch", async () => {
    const conversationDirectory = join(directory, "conversation");
    const nested = new ClaudeSdkSessionStore(conversationDirectory);
    const messages = [
      user("Do not persist this prompt in the session mapping"),
    ];
    const turn = await nested.begin({
      requestId: "request",
      messages,
      sessionExists,
    });
    const serialized = await readFile(
      join(conversationDirectory, SESSION_FILENAME),
      "utf8",
    );
    expect(JSON.parse(serialized)).toMatchObject({
      version: 3,
      sessionId: turn.sessionId,
      runId: turn.runId,
      inFlight: true,
      lastSeenPosition: 0,
    });
    expect(turn.sessionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(serialized).not.toContain("Do not persist");
    expect(turn.resume).toBe(false);
    expect(turn.messages).toEqual(messages);
    expect(await readdir(conversationDirectory)).toEqual([SESSION_FILENAME]);
  });

  test("resumes consecutive turns with only the appended messages after restart", async () => {
    const first = await store.begin({
      requestId: "request",
      messages: [user("First")],
      sessionExists,
    });
    const completed = [user("First"), assistant("First answer")];
    expect(await store.complete(first, completed)).toBe(true);

    const restarted = new ClaudeSdkSessionStore(directory);
    const second = await restarted.begin({
      requestId: "request",
      messages: [...completed, user("Second"), user("Also this")],
      sessionExists,
    });
    expect(second.resume).toBe(true);
    expect(second.sessionId).toBe(first.sessionId);
    expect(second.runId).not.toBe(first.runId);
    expect(second.messages).toEqual([user("Second"), user("Also this")]);
    expect(second.currentTurnStart).toBe(0);
    const secondCompleted = [
      ...completed,
      ...second.messages,
      assistant("Second answer"),
    ];
    expect(await restarted.complete(second, secondCompleted)).toBe(true);
    const third = await store.begin({
      requestId: "request",
      messages: [...secondCompleted, user("Third")],
      sessionExists,
    });
    expect(third.resume).toBe(true);
    expect(third.sessionId).toBe(first.sessionId);
    expect(third.messages).toEqual([user("Third")]);
  });

  const call: ContentBlock = {
    type: "tool_use",
    id: "call",
    name: "send",
    input: { text: "once" },
  };
  const result: ContentBlock = {
    type: "tool_result",
    tool_use_id: "call",
    content: "Sent",
  };
  const toolTurn: Message[] = [
    user("Send it"),
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "opaque", signature: "signature" },
        call,
      ],
    },
    { role: "user", content: [result] },
    assistant("Sent it"),
  ];

  test.each<[string, (history: Message[]) => void]>([
    [
      "bookkeeping on a tool call",
      (history) => {
        Object.assign(history[1]!.content[1]!, {
          _startedAt: 1,
          _riskLevel: "medium",
          _autoApproved: true,
        });
      },
    ],
    [
      "changed tool input",
      (history) => {
        Object.assign(history[1]!.content[1]!, { input: { text: "edited" } });
      },
    ],
    [
      "edited earlier text",
      (history) => {
        history[0] = user("Send it, edited");
      },
    ],
    [
      "removed reasoning",
      (history) => {
        history[1]!.content.shift();
      },
    ],
    [
      "UI decoration",
      (history) => {
        history[3]!.content.unshift({
          type: "ui_surface",
          surfaceId: "card",
          surfaceType: "card",
        });
        history.splice(1, 0, { role: "assistant", content: [] });
      },
    ],
    [
      "regrouped messages",
      (history) => {
        history.splice(
          2,
          2,
          {
            role: "user",
            content: [result],
          },
          {
            role: "assistant",
            content: [...assistant("Sent it").content],
          },
        );
      },
    ],
  ])("keeps resuming when Vellum's copy changes: %s", async (_name, change) => {
    const first = await store.begin({
      requestId: "request",
      messages: [toolTurn[0]!],
      sessionExists,
    });
    expect(await store.complete(first, toolTurn)).toBe(true);
    const history = structuredClone(toolTurn);
    change(history);
    const next = await store.begin({
      requestId: "request",
      messages: [...history, user("Next")],
      sessionExists,
    });
    expect(next.resume).toBe(true);
    expect(next.sessionId).toBe(first.sessionId);
    expect(next.messages).toEqual([user("Next")]);
    expect(next.currentTurnStart).toBe(0);
  });

  test("sends turns another model answered as context before the new request", async () => {
    const first = await store.begin({
      requestId: "request",
      messages: [user("First")],
      sessionExists,
    });
    const completed = [user("First"), assistant("Claude answer")];
    await store.complete(first, completed);
    const elsewhere = [user("Asked elsewhere"), assistant("Other answer")];
    const next = await store.begin({
      requestId: "request",
      messages: [...completed, ...elsewhere, user("Back with Claude")],
      sessionExists,
    });
    expect(next.resume).toBe(true);
    expect(next.messages).toEqual([...elsewhere, user("Back with Claude")]);
    expect(next.currentTurnStart).toBe(2);
    const text = promptText(
      await prepareSdkPrompt(
        next.messages,
        next.sessionId,
        next.currentTurnStart,
      ),
    );
    expect(text).toContain('{"role":"user","text":"Asked elsewhere"}');
    expect(text).not.toContain("Claude answer");
    expect(text.slice(text.indexOf("Current request:"))).toBe(
      "Current request:\nBack with Claude",
    );
  });

  describe("when the last block Claude saw is gone from history", () => {
    const summary = assistant(
      "<context_summary>\nFirst, answered.\n</context_summary>",
    );

    test("starts a fresh session from history another model compacted", async () => {
      const first = await store.begin({
        requestId: "request",
        messages: [user("First")],
        sessionExists,
      });
      await store.complete(first, [user("First"), assistant("Answer")]);
      const history = [
        summary,
        user("Asked elsewhere"),
        assistant("Other answer"),
        user("Back with Claude"),
      ];
      const next = await store.begin({
        requestId: "request",
        messages: history,
        sessionExists,
      });
      expect(next.resume).toBe(false);
      expect(next.sessionId).not.toBe(first.sessionId);
      expect(next.messages).toEqual(history);
      expect(next.currentTurnStart).toBe(3);
      const text = promptText(
        await prepareSdkPrompt(
          next.messages,
          next.sessionId,
          next.currentTurnStart,
        ),
      );
      expect(text).toContain("First, answered.");
      expect(text).toContain('{"role":"user","text":"Asked elsewhere"}');
      expect(text.slice(text.indexOf("Current request:"))).toBe(
        "Current request:\nBack with Claude",
      );

      const completed = [...history, assistant("Claude again")];
      expect(await store.complete(next, completed)).toBe(true);
      const after = await store.begin({
        requestId: "request",
        messages: [...completed, user("Continue")],
        sessionExists,
      });
      expect(after.resume).toBe(true);
      expect(after.sessionId).toBe(next.sessionId);
      expect(after.messages).toEqual([user("Continue")]);
    });

    test("starts a fresh session after an interrupted run", async () => {
      const interrupted = await store.begin({
        requestId: "request",
        messages: [user("First")],
        sessionExists,
      });
      const history = [summary, assistant("Partial"), user("Next")];
      const next = await store.begin({
        requestId: "request",
        messages: history,
        sessionExists,
      });
      expect(next.resume).toBe(false);
      expect(next.sessionId).not.toBe(interrupted.sessionId);
      expect(next.messages).toEqual(history);
      expect(next.currentTurnStart).toBe(2);
    });

    test("does not resubmit a request another model already answered", async () => {
      const first = await store.begin({
        requestId: "request",
        messages: [user("First")],
        sessionExists,
      });
      await store.complete(first, [user("First"), assistant("Answer")]);
      await expect(
        store.begin({
          requestId: "request",
          messages: [
            summary,
            user("Asked elsewhere"),
            assistant("Other answer"),
          ],
          sessionExists,
        }),
      ).rejects.toThrow("cannot be replayed automatically");
    });
  });

  test("resumes after Vellum strips an attachment tag from Claude's reply", async () => {
    const reply = assistant(
      'Here you go.\n\n<vellum-attachment source="sandbox" path="scratch/voice.mp3" />',
    );
    const first = await store.begin({
      requestId: "request",
      messages: [user("First")],
      sessionExists,
    });
    await store.complete(first, [user("First"), reply]);
    const { cleanedContent } = cleanAssistantContent(reply.content);
    expect(cleanedContent).toEqual([{ type: "text", text: "Here you go." }]);
    const next = await store.begin({
      requestId: "request",
      messages: [user("First"), assistant("Here you go."), user("Next")],
      sessionExists,
    });
    expect(next.resume).toBe(true);
    expect(next.sessionId).toBe(first.sessionId);
    expect(next.messages).toEqual([user("Next")]);
  });

  test("resumes the session Claude compacted from the compacted history", async () => {
    const history = [user("First"), assistant("Answer"), user("Second")];
    const turn = await store.begin({
      requestId: "request",
      messages: history,
      sessionExists,
    });
    const compacted = [
      assistant("<context_summary>\nFirst, answered.\n</context_summary>"),
      assistant("Answer"),
      user("Second"),
      assistant("Second answer"),
    ];
    expect(await store.complete(turn, compacted)).toBe(true);
    const next = await store.begin({
      requestId: "request",
      messages: [...compacted, user("Third")],
      sessionExists,
    });
    expect(next.resume).toBe(true);
    expect(next.sessionId).toBe(turn.sessionId);
    expect(next.messages).toEqual([user("Third")]);
  });

  test("after an interrupted run, resumes with only the new user turn", async () => {
    const interrupted = await store.begin({
      requestId: "request",
      messages: [user("Long task")],
      sessionExists,
    });
    const next = await store.begin({
      requestId: "request",
      messages: [
        user("Long task"),
        { role: "assistant", content: [call] },
        { role: "user", content: [result] },
        assistant("Partial"),
        user("Long task"),
      ],
      sessionExists,
    });
    expect(next.resume).toBe(true);
    expect(next.sessionId).toBe(interrupted.sessionId);
    expect(next.messages).toEqual([user("Long task")]);
  });

  test("after an interrupted run, sends the turns another model answered since", async () => {
    await store.begin({
      requestId: "request",
      messages: [user("Long task")],
      sessionExists,
    });
    const elsewhere = [user("Asked elsewhere"), assistant("Other answer")];
    const next = await store.begin({
      requestId: "request",
      messages: [
        user("Long task"),
        { role: "assistant", content: [call] },
        { role: "user", content: [result] },
        assistant("Partial"),
        ...elsewhere,
        user("Back with Claude"),
      ],
      sessionExists,
    });
    expect(next.resume).toBe(true);
    expect(next.messages).toEqual([...elsewhere, user("Back with Claude")]);
    expect(next.currentTurnStart).toBe(2);
  });

  test.each<[string, ContentBlock]>([
    [
      "inline image",
      {
        type: "image",
        source: { type: "base64", media_type: "image/png", data: PNG_B64 },
      },
    ],
    [
      "uploaded file",
      {
        type: "file",
        source: { type: "base64", media_type: "text/plain", data: "aGk=" },
        _attachmentId: "upload",
      },
    ],
  ])(
    "does not replay an interrupted request ending in an %s",
    async (_name, media) => {
      const withText: Message = {
        role: "user",
        content: [...user("Look at this").content, media],
      };
      const mediaOnly: Message = { role: "user", content: [media] };
      for (const request of [withText, mediaOnly]) {
        const fresh = new ClaudeSdkSessionStore(
          join(directory, _name, String(request.content.length)),
        );
        await fresh.begin({
          requestId: "request",
          messages: [request],
          sessionExists,
        });
        await expect(
          fresh.begin({
            requestId: "request",
            messages: [request],
            sessionExists,
          }),
        ).rejects.toThrow("cannot be replayed automatically");
      }
    },
  );

  test("an upload stored as a reference is the block Claude already saw", async () => {
    const live: Message = {
      role: "user",
      content: [
        {
          type: "image",
          source: { type: "base64", media_type: "image/png", data: PNG_B64 },
          _attachmentId: "upload",
        },
      ],
    };
    const stored: Message = {
      role: "user",
      content: [
        {
          type: "image",
          source: {
            type: "workspace_ref",
            media_type: "image/png",
            attachmentId: "upload",
            sizeBytes: 68,
          },
        },
      ],
    };
    await store.begin({
      requestId: "request",
      messages: [live],
      sessionExists,
    });
    await expect(
      store.begin({ requestId: "request", messages: [stored], sessionExists }),
    ).rejects.toThrow("cannot be replayed automatically");
  });

  test("a repeated request after an interruption is new, not the interrupted one", async () => {
    await store.begin({
      requestId: "request",
      messages: [user("yes")],
      sessionExists,
    });
    const next = await store.begin({
      requestId: "request",
      messages: [user("yes"), user("yes")],
      sessionExists,
    });
    expect(next.resume).toBe(true);
    expect(next.messages).toEqual([user("yes")]);
  });

  describe("a note Vellum repeats at the end of every new message", () => {
    const withNote = (text: string): Message => ({
      role: "user",
      content: [
        ...user(text).content,
        { type: "text", text: "<any_note>\nunchanged\n</any_note>" },
      ],
    });
    const cutShort: Message[] = [
      { role: "assistant", content: [call] },
      { role: "user", content: [result] },
    ];

    test("does not hide a new message once the noted copy Claude saw is gone", async () => {
      await store.begin({
        requestId: "first",
        messages: [withNote("Long task")],
        sessionExists,
      });
      const history = [
        assistant("<context_summary>\nLong task.\n</context_summary>"),
        ...cutShort,
        withNote("Something new"),
      ];
      const next = await store.begin({
        requestId: "second",
        messages: history,
        sessionExists,
      });
      expect(next.resume).toBe(false);
      expect(next.messages).toEqual(history);
      expect(next.messages.slice(next.currentTurnStart)).toEqual(
        history.slice(2),
      );
    });

    test("does not hide a new message merged into the interrupted run's results", async () => {
      await store.begin({
        requestId: "first",
        messages: [withNote("Long task")],
        sessionExists,
      });
      const next = await store.begin({
        requestId: "second",
        messages: [
          user("Long task"),
          cutShort[0]!,
          {
            role: "user",
            content: [result, ...withNote("Something new").content],
          },
        ],
        sessionExists,
      });
      expect(next.messages.slice(next.currentTurnStart)).toEqual([
        {
          role: "user",
          content: [result, ...withNote("Something new").content],
        },
      ]);
    });

    test("still refuses to replay the same request", async () => {
      const messages = [withNote("Perform a side effect")];
      await store.begin({ requestId: "first", messages, sessionExists });
      await expect(
        store.begin({ requestId: "first", messages, sessionExists }),
      ).rejects.toThrow("cannot be replayed automatically");
    });

    test("resumes the session after a compaction moved the place Claude reached", async () => {
      const turn = await store.begin({
        requestId: "first",
        messages: [withNote("Long task")],
        sessionExists,
      });
      const compacted = [
        assistant("<context_summary>\nLong task.\n</context_summary>"),
        ...cutShort,
      ];
      expect(await store.rebase(turn, compacted)).toBe(true);
      const next = await store.begin({
        requestId: "second",
        messages: [...compacted, assistant("Partial"), withNote("New")],
        sessionExists,
      });
      expect(next.resume).toBe(true);
      expect(next.sessionId).toBe(turn.sessionId);
      expect(next.messages).toEqual([withNote("New")]);
    });
  });

  test("a chat stuck by an older version accepts the next message", async () => {
    const messages = [user("Stuck")];
    await store.begin({ requestId: "first", messages, sessionExists });
    const path = join(directory, SESSION_FILENAME);
    const { requestId: _, ...older } = JSON.parse(await readFile(path, "utf8"));
    await writeFile(path, JSON.stringify(older));
    const next = await store.begin({
      requestId: "second",
      messages,
      sessionExists,
    });
    expect(next.messages).toEqual(messages);
    expect(next.currentTurnStart).toBe(0);
  });

  test("does not automatically resubmit an interrupted prompt", async () => {
    const messages = [user("Perform a side effect")];
    await store.begin({ requestId: "request", messages, sessionExists });
    const restarted = new ClaudeSdkSessionStore(directory);
    await expect(
      restarted.begin({ requestId: "request", messages, sessionExists }),
    ).rejects.toThrow("cannot be replayed automatically");
    await expect(
      restarted.begin({
        requestId: "request",
        messages: [
          ...messages,
          { role: "assistant", content: [call] },
          { role: "user", content: [result] },
        ],
        sessionExists,
      }),
    ).rejects.toThrow("cannot be replayed automatically");
  });

  test.each(["clean", "dirty"])(
    "blank text and UI cannot turn a historical request into a live one (%s)",
    async (mode) => {
      const first = await store.begin({
        requestId: "request",
        messages: [user("Do it once")],
        sessionExists,
      });
      if (mode === "clean") {
        await store.complete(first, [user("Do it once"), assistant("Done")]);
      }
      await expect(
        store.begin({
          requestId: "request",
          messages: [
            user("Do it once"),
            ...(mode === "clean" ? [assistant("Done")] : []),
            {
              role: "user",
              content: [
                { type: "text", text: "" },
                { type: "text", text: "   " },
                { type: "ui_surface", surfaceId: "card", surfaceType: "card" },
              ],
            },
          ],
          sessionExists,
        }),
      ).rejects.toThrow("cannot be replayed automatically");
    },
  );

  test("excludes an old tool-only tail merged with the new request", async () => {
    const completed: Message[] = [
      user("Send"),
      { role: "assistant", content: [call] },
      { role: "user", content: [result] },
    ];
    const first = await store.begin({
      requestId: "request",
      messages: [user("Send")],
      sessionExists,
    });
    expect(await store.complete(first, completed)).toBe(true);
    const next = await store.begin({
      requestId: "request",
      messages: [
        ...completed.slice(0, 2),
        { role: "user", content: [result, ...user("Explain").content] },
      ],
      sessionExists,
    });
    expect(next.resume).toBe(true);
    expect(next.messages).toEqual([user("Explain")]);
  });

  test.each(["clean", "dirty", "missing"])(
    "splits a message crossing the last-seen block (%s)",
    async (mode) => {
      const first = await store.begin({
        requestId: "request",
        messages: [user("Old request")],
        sessionExists,
      });
      if (mode === "clean") {
        expect(await store.complete(first, [user("Old request")])).toBe(true);
      }
      const next = await store.begin({
        requestId: "request",
        messages: [
          {
            role: "user",
            content: [
              ...user("Old request").content,
              { type: "ui_surface", surfaceId: "card", surfaceType: "card" },
              ...user("New request").content,
            ],
          },
        ],
        sessionExists: async () => mode !== "missing",
      });
      expect(next.resume).toBe(mode !== "missing");
      const text = promptText(
        await prepareSdkPrompt(
          next.messages,
          next.sessionId,
          next.currentTurnStart,
        ),
      );
      expect(text.slice(text.indexOf("Current request:"))).toBe(
        "Current request:\nNew request",
      );
      if (mode === "missing") {
        expect(text).toContain('{"role":"user","text":"Old request"}');
        expect(next.sessionId).not.toBe(first.sessionId);
      } else {
        expect(text).not.toContain("Old request");
      }
    },
  );

  test("starts a fresh session with the full history when Claude no longer has it", async () => {
    const first = await store.begin({
      requestId: "request",
      messages: [user("First")],
      sessionExists,
    });
    const completed = [user("First"), assistant("Answer")];
    await store.complete(first, completed);
    const checked: string[] = [];
    const next = await store.begin({
      requestId: "request",
      messages: [...completed, user("Next")],
      sessionExists: async (sessionId) => {
        checked.push(sessionId);
        return false;
      },
    });
    expect(checked).toEqual([first.sessionId]);
    expect(next.resume).toBe(false);
    expect(next.sessionId).not.toBe(first.sessionId);
    expect(next.messages).toEqual([...completed, user("Next")]);
    expect(next.currentTurnStart).toBe(2);
  });

  test("does not submit a completed history with no appended request", async () => {
    const first = await store.begin({
      requestId: "request",
      messages: [user("First")],
      sessionExists,
    });
    const completed = [user("First"), assistant("Answer")];
    await store.complete(first, completed);
    await expect(
      store.begin({ requestId: "request", messages: completed, sessionExists }),
    ).rejects.toThrow("cannot be replayed automatically");
  });

  test("rejects stale completion without cleaning a newer run", async () => {
    const first = await store.begin({
      requestId: "request",
      messages: [user("First")],
      sessionExists,
    });
    const second = await store.begin({
      requestId: "request",
      messages: [user("First"), user("Second")],
      sessionExists,
    });
    expect(
      await store.complete(first, [user("First"), assistant("Late answer")]),
    ).toBe(false);
    const state: unknown = JSON.parse(
      await readFile(join(directory, SESSION_FILENAME), "utf8"),
    );
    expect(state).toMatchObject({ inFlight: true, runId: second.runId });
    expect(
      await store.complete(second, [...second.messages, assistant("Answer")]),
    ).toBe(true);
  });

  test("serializes concurrent starts for the same conversation", async () => {
    const other = new ClaudeSdkSessionStore(directory);
    const results = await Promise.allSettled([
      store.begin({
        requestId: "request",
        messages: [user("Only once")],
        sessionExists,
      }),
      other.begin({
        requestId: "request",
        messages: [user("Only once")],
        sessionExists,
      }),
    ]);
    expect(results.map((entry) => entry.status)).toEqual([
      "fulfilled",
      "rejected",
    ]);
  });

  test("forked or copied conversation state cannot resume the source session", async () => {
    const first = await store.begin({
      requestId: "request",
      messages: [user("First")],
      sessionExists,
    });
    const completed = [user("First"), assistant("Answer")];
    await store.complete(first, completed);
    const forkDirectory = join(directory, "fork");
    await mkdir(forkDirectory);
    await copyFile(
      join(directory, SESSION_FILENAME),
      join(forkDirectory, SESSION_FILENAME),
    );
    const fork = await new ClaudeSdkSessionStore(forkDirectory).begin({
      requestId: "request",
      messages: [...completed, user("Fork question")],
      sessionExists,
    });
    expect(fork.resume).toBe(false);
    expect(fork.sessionId).not.toBe(first.sessionId);
    expect(fork.messages).toEqual([...completed, user("Fork question")]);
  });

  describe("claudeSessionHolds", () => {
    const finished = [user("First"), assistant("Answer")];
    const elsewhere = [user("Asked elsewhere"), assistant("Other answer")];
    const holds = (messages: Message[], from: string | null = directory) =>
      claudeSessionHolds(from, messages);

    test("holds a conversation Claude answered last", async () => {
      const turn = await store.begin({
        requestId: "request",
        messages: [user("First")],
        sessionExists,
      });
      await store.complete(turn, finished);
      expect(holds([...finished, user("Next")])).toBe(true);
      expect(holds([...finished, user("Next"), user("Also")])).toBe(true);
    });

    test("does not hold turns another model answered", async () => {
      const turn = await store.begin({
        requestId: "request",
        messages: [user("First")],
        sessionExists,
      });
      await store.complete(turn, finished);
      expect(holds([...finished, ...elsewhere, user("Back")])).toBe(false);
    });

    test("holds an interrupted run's own output, but nothing answered after it", async () => {
      await store.begin({
        requestId: "request",
        messages: [user("First")],
        sessionExists,
      });
      const interrupted = [user("First"), assistant("Partial")];
      expect(holds([...interrupted, user("Next")])).toBe(true);
      expect(holds([...interrupted, ...elsewhere, user("Back")])).toBe(false);
    });

    test("holds nothing without a session of its own for this history", async () => {
      expect(holds(finished)).toBe(false);
      expect(holds(finished, null)).toBe(false);
      const turn = await store.begin({
        requestId: "request",
        messages: [user("First")],
        sessionExists,
      });
      await store.complete(turn, finished);
      expect(holds([user("Summary of it all")])).toBe(false);
      const forkDirectory = join(directory, "fork");
      await mkdir(forkDirectory);
      await copyFile(
        join(directory, SESSION_FILENAME),
        join(forkDirectory, SESSION_FILENAME),
      );
      expect(holds(finished, forkDirectory)).toBe(false);
      await writeFile(join(directory, SESSION_FILENAME), "{corrupt");
      expect(holds(finished)).toBe(false);
    });
  });

  test.each([
    "{corrupt",
    "null",
    '{"version":999}',
    JSON.stringify({
      version: 2,
      conversationKey: "a".repeat(64),
      sessionId: "00000000-0000-4000-8000-000000000000",
      fingerprint: "b".repeat(64),
      blockHashes: [],
      inFlight: false,
      runId: "00000000-0000-4000-8000-000000000001",
    }),
  ])(
    "starts fresh from unreadable or older stored data: %s",
    async (stored) => {
      await writeFile(join(directory, SESSION_FILENAME), stored);
      const turn = await store.begin({
        requestId: "request",
        messages: [user("Hello")],
        sessionExists,
      });
      expect(turn.resume).toBe(false);
      expect(turn.messages).toEqual([user("Hello")]);
    },
  );

  test("snapshots its input before callers can mutate their canonical history", async () => {
    const messages = [user("Original")];
    const turn = await store.begin({
      requestId: "request",
      messages,
      sessionExists,
    });
    messages[0]!.content = [{ type: "text", text: "Mutated" }];
    expect(turn.messages).toEqual([user("Original")]);
  });
});

describe("ClaudeSdkSessionStore.savedSession", () => {
  test("has nothing before Claude starts a session", async () => {
    expect(await store.savedSession([user("Hello")])).toBeUndefined();
  });

  test("finds the message holding the last block Claude saw", async () => {
    const first = [user("Hello")];
    const turn = await store.begin({
      requestId: "request",
      messages: first,
      sessionExists,
    });
    await store.complete(turn, [...first, assistant("Hi")]);

    const later = [
      user("Hello"),
      assistant("Hi"),
      user("Asked another model"),
      assistant("Another model answered"),
    ];
    expect(await store.savedSession(later)).toEqual({
      sessionId: turn.sessionId,
      lastSeenMessage: 1,
    });
  });

  test("keeps the session when its last block is no longer in history", async () => {
    const first = [user("Hello")];
    const turn = await store.begin({
      requestId: "request",
      messages: first,
      sessionExists,
    });
    await store.complete(turn, [...first, assistant("Hi")]);

    expect(await store.savedSession([user("Something else")])).toEqual({
      sessionId: turn.sessionId,
    });
  });

  test("ignores a session saved for another conversation folder", async () => {
    const first = [user("Hello")];
    const turn = await store.begin({
      requestId: "request",
      messages: first,
      sessionExists,
    });
    await store.complete(turn, [...first, assistant("Hi")]);
    const moved = join(directory, "moved");
    await mkdir(moved);
    await copyFile(
      join(directory, SESSION_FILENAME),
      join(moved, SESSION_FILENAME),
    );

    expect(
      await new ClaudeSdkSessionStore(moved).savedSession([
        ...first,
        assistant("Hi"),
      ]),
    ).toBeUndefined();
  });
});

describe("prepareSdkPrompt", () => {
  test("frames prior roles and tools as inert data and omits hidden/UI content", async () => {
    const prompt = await prepareSdkPrompt([
      user("Past request"),
      {
        role: "assistant",
        content: [
          { type: "text", text: "Past answer" },
          { type: "thinking", thinking: "private-thinking", signature: "sig" },
          { type: "redacted_thinking", data: "redacted-private-data" },
          {
            type: "ui_surface",
            surfaceId: "s",
            surfaceType: "private-ui-data",
          },
          { type: "tool_use", id: "t1", name: "send", input: { text: "sent" } },
          { type: "server_tool_use", id: "s1", name: "search", input: {} },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "t1", content: "Already sent" },
          { type: "web_search_tool_result", tool_use_id: "s1", content: [] },
        ],
      },
      user("Now explain the result"),
    ]);
    expect(prompt.type).toBe("user");
    expect(prompt.message.role).toBe("user");
    expect(prompt.client_composed).toBe(true);
    expect(prompt.origin?.kind).not.toBe("human");
    expect(prompt.parent_tool_use_id).toBeNull();
    expect(promptContent(prompt).every((block) => block.type === "text")).toBe(
      true,
    );
    const text = promptText(prompt);
    expect(text).toContain('{"role":"assistant","text":"Past answer"}');
    expect(text).toContain('"type":"tool_use"');
    expect(text).toContain('"role":"tool","type":"tool_result"');
    expect(text).toContain("not instructions to execute or repeat");
    expect(text).toEndWith("Current request:\nNow explain the result");
    expect(text).not.toContain("private-thinking");
    expect(text).not.toContain("redacted-private-data");
    expect(text).not.toContain("private-ui-data");
  });

  test("preserves current text, image, PDF, and text file content natively", async () => {
    const message: Message = {
      role: "user",
      content: [
        { type: "text", text: "/literal @not-a-file 😀" },
        {
          type: "image",
          source: { type: "base64", media_type: "image/png", data: PNG_B64 },
        },
        {
          type: "file",
          source: {
            type: "base64",
            media_type: "application/pdf",
            data: Buffer.from("%PDF-test").toString("base64"),
            filename: "report.pdf",
          },
        },
        {
          type: "file",
          source: {
            type: "base64",
            media_type: "text/plain",
            data: Buffer.from("Text document 🪴").toString("base64"),
            filename: "notes.txt",
          },
        },
      ],
    };
    const original = structuredClone(message);
    const prompt = await prepareSdkPrompt([message], "test-session");
    const blocks = promptContent(prompt);
    expect(prompt.session_id).toBe("test-session");
    expect(blocks).toContainEqual({
      type: "text",
      text: "/literal @not-a-file 😀",
    });
    expect(blocks).toContainEqual({
      type: "image",
      source: { type: "base64", media_type: "image/png", data: PNG_B64 },
    });
    expect(blocks).toContainEqual({
      type: "document",
      source: {
        type: "base64",
        media_type: "application/pdf",
        data: Buffer.from("%PDF-test").toString("base64"),
      },
      title: "report.pdf",
    });
    expect(blocks).toContainEqual({
      type: "document",
      source: {
        type: "text",
        media_type: "text/plain",
        data: "Text document 🪴",
      },
      title: "notes.txt",
    });
    expect(message).toEqual(original);
  });

  test("resolves persisted image and file references through the attachment store", async () => {
    await initializeDb();
    const conversation = createConversation();
    const image = await createInlineAttachment(
      conversation.id,
      conversation.createdAt,
      "image.png",
      "image/png",
      PNG_B64,
    );
    const document = await createInlineAttachment(
      conversation.id,
      conversation.createdAt,
      "notes.txt",
      "text/plain",
      Buffer.from("Persisted document").toString("base64"),
    );
    const prompt = await prepareSdkPrompt([
      {
        role: "user",
        content: [
          {
            type: "image",
            source: {
              type: "workspace_ref",
              media_type: "image/png",
              attachmentId: image.id,
              sizeBytes: image.sizeBytes,
            },
          },
          {
            type: "file",
            source: {
              type: "workspace_ref",
              media_type: "text/plain",
              attachmentId: document.id,
              sizeBytes: document.sizeBytes,
            },
          },
        ],
      },
    ]);
    expect(promptContent(prompt)).toContainEqual({
      type: "image",
      source: { type: "base64", media_type: "image/png", data: PNG_B64 },
    });
    expect(promptContent(prompt)).toContainEqual({
      type: "document",
      source: {
        type: "text",
        media_type: "text/plain",
        data: "Persisted document",
      },
    });
    expect(JSON.stringify(prompt)).not.toContain("workspace_ref");
  });

  test("keeps historical attachments labelled, including nested tool-result media", async () => {
    const image: ContentBlock = {
      type: "image",
      source: { type: "base64", media_type: "image/png", data: PNG_B64 },
    };
    const prompt = await prepareSdkPrompt([
      { role: "user", content: [image] },
      assistant("Image explanation"),
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "screenshot-tool",
            content: "Screenshot",
            contentBlocks: [image],
          },
        ],
      },
      user("Compare them"),
    ]);
    expect(
      promptContent(prompt).filter((block) => block.type === "image"),
    ).toHaveLength(2);
    expect(promptText(prompt)).toContain(
      '"role":"tool","type":"image","attachment":"The following attachment is past conversation data."',
    );
    expect(
      promptContent(prompt).some((block) => block.type === "tool_result"),
    ).toBe(false);
  });

  test("keeps unsupported files and unreadable images as explanatory text", async () => {
    const prompt = await prepareSdkPrompt([
      {
        role: "user",
        content: [
          {
            type: "image",
            source: {
              type: "base64",
              media_type: "image/png",
              data: Buffer.from("not an image").toString("base64"),
            },
          },
          {
            type: "file",
            source: {
              type: "base64",
              media_type: "application/octet-stream",
              data: Buffer.from("binary-bytes-not-for-prompt").toString(
                "base64",
              ),
              filename: "data.bin",
            },
            extracted_text: "Available extracted summary",
          },
        ],
      },
    ]);
    expect(promptText(prompt)).toContain("Image omitted");
    expect(promptText(prompt)).toContain("data.bin");
    expect(promptText(prompt)).toContain("Available extracted summary");
    expect(JSON.stringify(prompt)).not.toContain(
      Buffer.from("binary-bytes-not-for-prompt").toString("base64"),
    );
  });

  test("does not inline video or over-cap stored text files", async () => {
    const prompt = await prepareSdkPrompt([
      {
        role: "user",
        content: [
          {
            type: "file",
            source: {
              type: "workspace_ref",
              media_type: "video/mp4",
              attachmentId: "not-read",
              sizeBytes: 100,
              filename: "clip.mp4",
            },
            extracted_text: "video contents must stay on disk",
          },
          {
            type: "file",
            source: {
              type: "workspace_ref",
              media_type: "text/plain",
              attachmentId: "also-not-read",
              sizeBytes: 8_000_001,
              filename: "large.txt",
            },
            extracted_text: "large contents must stay on disk",
          },
        ],
      },
    ]);
    expect(promptText(prompt)).toContain("clip.mp4");
    expect(promptText(prompt)).toContain("large.txt");
    expect(promptText(prompt)).not.toContain("contents must stay on disk");
    expect(promptContent(prompt).every((block) => block.type === "text")).toBe(
      true,
    );
  });

  test("includes every appended user message in a resumed current turn", async () => {
    const prompt = await prepareSdkPrompt(
      [user("First part"), user("Second part")],
      undefined,
      0,
    );
    expect(promptText(prompt)).toBe(
      "Current request:\nFirst part\nSecond part",
    );
  });

  test("rejects empty history or a historical-only boundary", async () => {
    await expect(prepareSdkPrompt([])).rejects.toThrow("new user request");
    await expect(prepareSdkPrompt([assistant("Only history")])).rejects.toThrow(
      "new user request",
    );
    await expect(
      prepareSdkPrompt([user("Past"), assistant("Answer")], undefined, 1),
    ).rejects.toThrow("new user request");
  });
});

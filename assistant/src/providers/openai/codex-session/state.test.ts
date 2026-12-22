import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { setConfig } from "../../../__tests__/helpers/set-config.js";
import type { Message } from "../../types.js";
import * as launch from "./launch.js";
import {
  dropCodexSession,
  findPlace,
  forkCodexSession,
  heldCodexSession,
  readCodexSession,
  seenMark,
  type SessionMark,
  withMark,
  writeCodexSession,
} from "./state.js";

const user = (text: string): Message => ({
  role: "user",
  content: [{ type: "text", text }],
});
const assistant = (text: string): Message => ({
  role: "assistant",
  content: [{ type: "text", text }],
});

/** Four finished turns, each ten bytes further into the record. */
const history = [1, 2, 3, 4].flatMap((turn) => [
  user(`question ${turn}`),
  assistant(`answer ${turn}`),
]);
function finishedTurn(turn: number): SessionMark {
  return {
    ...seenMark(history.slice(0, turn * 2 - 1)),
    replied: true,
    contextTokens: turn * 100,
    recordBytes: turn * 10,
  };
}
const marks = [1, 2, 3, 4].map(finishedTurn);

let directory: string;
let recordPath: string;

beforeEach(() => {
  setConfig("llm", { codex: { executablePath: process.execPath } });
  directory = mkdtempSync(join(tmpdir(), "codex-state-"));
  recordPath = join(directory, "record.jsonl");
  writeFileSync(recordPath, "x".repeat(45));
  writeCodexSession(directory, {
    version: 1,
    threadId: "thread",
    recordPath,
    marks,
  });
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe("findPlace", () => {
  const place = (messages: Message[]) =>
    findPlace(messages, readCodexSession(directory)!);

  test("asks only for what follows the latest turn", () => {
    expect(place([...history, user("next")])).toEqual({
      unseen: [user("next")],
      marks,
      rewind: false,
    });
  });

  test("rewinds to the last turn history still has", () => {
    expect(place([...history.slice(0, 4), user("instead")])).toEqual({
      unseen: [user("instead")],
      marks: marks.slice(0, 2),
      rewind: true,
    });
  });

  test("finds nothing in a different history", () => {
    expect(place([user("elsewhere")])).toBeUndefined();
  });

  test("holds a session compacted after its last reply", () => {
    const compacted = {
      ...seenMark(history),
      replied: false,
      contextTokens: 7,
      recordBytes: 45,
    };
    writeCodexSession(directory, {
      ...readCodexSession(directory)!,
      marks: withMark(marks, compacted),
    });
    expect(heldCodexSession(directory, history)).toEqual(compacted);
    expect(place([...history, user("next")])).toMatchObject({
      unseen: [user("next")],
      rewind: false,
    });
  });
});

describe("heldCodexSession", () => {
  test("holds nothing once Codex is no longer installed", () => {
    expect(heldCodexSession(directory, history)).toBeDefined();
    const missing = spyOn(launch, "resolveCodexExecutable").mockReturnValue(
      null,
    );
    try {
      expect(heldCodexSession(directory, history)).toBeUndefined();
    } finally {
      missing.mockRestore();
    }
  });
});

describe("withMark", () => {
  test("replaces the mark of a turn that never finished", () => {
    const { recordBytes: _, ...open } = finishedTurn(3);
    const next = finishedTurn(4);
    expect(withMark([...marks.slice(0, 2), open], next)).toEqual([
      ...marks.slice(0, 2),
      next,
    ]);
  });

  test("forgets turns too old to rewind to", () => {
    let kept: SessionMark[] = [];
    for (let turn = 1; turn <= 30; turn++) {
      kept = withMark(kept, {
        ...seenMark([user(`turn ${turn}`)]),
        replied: true,
        contextTokens: turn,
        recordBytes: turn,
      });
    }
    expect(kept).toHaveLength(20);
    expect(kept.at(-1)!.contextTokens).toBe(30);
  });
});

describe("the saved session", () => {
  test("is gone when its file is unreadable or Codex's record is missing", () => {
    writeFileSync(join(directory, ".codex-session.json"), "{}");
    expect(readCodexSession(directory)).toBeUndefined();

    writeCodexSession(directory, {
      version: 1,
      threadId: "thread",
      recordPath: join(directory, "missing.jsonl"),
      marks,
    });
    expect(readCodexSession(directory)).toBeUndefined();
  });

  test("is deleted along with Codex's record", () => {
    dropCodexSession(directory);
    expect(existsSync(recordPath)).toBe(false);
    expect(readCodexSession(directory)).toBeUndefined();
  });

  test("gives a fork its own record up to the last finished turn", () => {
    const { recordBytes: _, ...open } = finishedTurn(4);
    writeCodexSession(directory, {
      ...readCodexSession(directory)!,
      marks: [...marks.slice(0, 3), open],
    });
    const fork = join(directory, "fork");

    forkCodexSession(directory, fork);

    const forked = readCodexSession(fork)!;
    expect(forked).toMatchObject({ forked: true, marks: marks.slice(0, 3) });
    expect(readFileSync(forked.recordPath, "utf8")).toHaveLength(30);
    expect(readFileSync(recordPath, "utf8")).toHaveLength(45);
  });

  test("is not copied when the source has none", () => {
    const fork = join(directory, "fork");
    forkCodexSession(join(directory, "empty"), fork);
    expect(existsSync(fork)).toBe(false);
  });
});

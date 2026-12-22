import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import {
  blockPositions,
  findLastSeen,
  HashSchema,
  splitAfterLastSeen,
} from "../../../agent/session-anchor.js";
import type { Message } from "../../types.js";
import { resolveCodexExecutable } from "./launch.js";

const STATE_FILENAME = ".codex-session.json";
const FORK_RECORD_FILENAME = ".codex-session.jsonl";

/** How many finished turns a session can be rewound by. */
const MAX_MARKS = 20;

const MarkSchema = z.object({
  /** The blocks of the last message Codex was sent, in order. */
  seen: z.array(HashSchema).min(1),
  /** Where the last of those blocks sat in history. */
  seenPosition: z.number().int().nonnegative(),
  /** Codex answered that message, so it also has the reply that follows it. */
  replied: z.boolean(),
  /** Size of the session's context at this point. */
  contextTokens: z.number().int().nonnegative(),
  /**
   * Length of Codex's record at this point. Codex only appends to it, so
   * cutting it back here rewinds the session. Absent while a turn is open.
   */
  recordBytes: z.number().int().positive().optional(),
});

const StateSchema = z.object({
  version: z.literal(1),
  threadId: z.string().min(1),
  /** Codex's own record of the session. */
  recordPath: z.string().min(1),
  /** The record is a copy of another conversation's, for Codex to fork from. */
  forked: z.literal(true).optional(),
  /** Points Vellum's history and the session had in common, oldest first. */
  marks: z.array(MarkSchema).min(1),
});

export type SessionMark = z.infer<typeof MarkSchema>;
export type CodexSessionState = z.infer<typeof StateSchema>;

function statePath(directory: string): string {
  return join(directory, STATE_FILENAME);
}

/** The conversation's saved session, when Codex still has it. */
export function readCodexSession(
  directory: string,
): CodexSessionState | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(statePath(directory), "utf8"));
  } catch {
    return undefined;
  }
  const parsed = StateSchema.safeParse(raw);
  return parsed.success && existsSync(parsed.data.recordPath)
    ? parsed.data
    : undefined;
}

export function writeCodexSession(
  directory: string,
  state: CodexSessionState,
): void {
  mkdirSync(directory, { recursive: true });
  const temporaryPath = `${statePath(directory)}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporaryPath, JSON.stringify(state), { mode: 0o600 });
    renameSync(temporaryPath, statePath(directory));
  } finally {
    rmSync(temporaryPath, { force: true });
  }
}

/** Forgets the conversation's session and deletes Codex's record of it. */
export function dropCodexSession(directory: string): void {
  const state = readCodexSession(directory);
  if (state) {
    rmSync(state.recordPath, { force: true });
  }
  rmSync(statePath(directory), { force: true });
}

/**
 * Gives a fork of a conversation its own copy of the session, up to the last
 * finished turn.
 */
export function forkCodexSession(from: string, to: string): void {
  const state = readCodexSession(from);
  const marks = state?.marks.filter(
    ({ recordBytes }) => recordBytes !== undefined,
  );
  if (!state || !marks?.length) {
    return;
  }
  const recordPath = join(to, FORK_RECORD_FILENAME);
  mkdirSync(to, { recursive: true });
  copyFileSync(state.recordPath, recordPath);
  rewindRecord(recordPath, marks);
  writeCodexSession(to, { ...state, recordPath, marks, forked: true });
}

/** Marks everything in `messages` as sent to Codex. */
export function seenMark(
  messages: Message[],
): Pick<SessionMark, "seen" | "seenPosition"> {
  const positions = blockPositions(messages);
  let last = positions.length - 1;
  while (last >= 0 && !positions[last]!.anchor) {
    last--;
  }
  const seen = positions
    .slice(0, last + 1)
    .filter(({ message }) => message === positions[last]?.message)
    .flatMap(({ anchor }) => anchor ?? []);
  return { seen, seenPosition: Math.max(0, last) };
}

/** Adds the session's newest mark, replacing one left by an unfinished turn. */
export function withMark(
  marks: SessionMark[],
  mark: SessionMark,
): SessionMark[] {
  return [
    ...marks.filter(
      ({ recordBytes, seen, seenPosition }) =>
        recordBytes !== undefined &&
        (seenPosition !== mark.seenPosition ||
          seen.at(-1) !== mark.seen.at(-1)),
    ),
    mark,
  ].slice(-MAX_MARKS);
}

/**
 * The messages after `mark`, or undefined when history no longer matches it.
 * Vellum can redraw or drop its own notes in a message after sending it, so
 * when the last block is gone, any other block of an answered message still
 * marks the place.
 */
function messagesAfter(
  messages: Message[],
  { seen, seenPosition, replied }: SessionMark,
): Message[] | undefined {
  const anchors = replied ? [...seen].reverse() : seen.slice(-1);
  for (const lastSeen of anchors) {
    const mark = { lastSeen, lastSeenPosition: seenPosition };
    const place = findLastSeen(messages, mark);
    if (!place) {
      continue;
    }
    const tail =
      lastSeen === seen.at(-1)
        ? splitAfterLastSeen(messages, mark)![1]
        : messages.slice(place.message + 1);
    if (!replied) {
      return tail;
    }
    const reply = messages[place.message + 1];
    if (reply?.role === "assistant") {
      return tail.filter((message) => message !== reply);
    }
    // With neither the reply nor anything after it, the reply was discarded.
    return tail.length > 0 ? tail : undefined;
  }
  return undefined;
}

export interface SessionPlace {
  /** The messages Codex has not been given. */
  unseen: Message[];
  /** Marks up to the one history still matches. */
  marks: SessionMark[];
  /** Codex's session went on past that mark, with messages history dropped. */
  rewind: boolean;
}

/** Where `messages` and the saved session part ways, if they share a past. */
export function findPlace(
  messages: Message[],
  { marks }: CodexSessionState,
): SessionPlace | undefined {
  for (let index = marks.length - 1; index >= 0; index--) {
    const rewind = index < marks.length - 1;
    const unseen = messagesAfter(messages, marks[index]!);
    if (unseen) {
      return { unseen, marks: marks.slice(0, index + 1), rewind };
    }
  }
  return undefined;
}

/** Cuts Codex's record back to the newest of `marks`. */
export function rewindRecord(recordPath: string, marks: SessionMark[]): void {
  truncateSync(recordPath, marks.at(-1)!.recordBytes);
}

export function recordSize(recordPath: string): number {
  return statSync(recordPath).size;
}

/**
 * The conversation's session, when it already holds `messages`' past and Codex
 * is still installed to continue it.
 */
export function heldCodexSession(
  directory: string | null,
  messages: Message[],
): { contextTokens: number } | undefined {
  const state =
    directory && resolveCodexExecutable()
      ? readCodexSession(directory)
      : undefined;
  return state && findPlace(messages, state)?.marks.at(-1);
}

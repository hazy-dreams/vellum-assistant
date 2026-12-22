import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

import { parseDirectives } from "../../daemon/assistant-attachments.js";
import {
  isDecodableTextMimeType,
  keepFileAsWorkspaceRef,
} from "../../providers/content-block-size.js";
import { fileBlockToProviderText } from "../../providers/file-block-text.js";
import { resolveMediaReferences } from "../../providers/media-resolve.js";
import type {
  ContentBlock,
  FileContent,
  Message,
} from "../../providers/types.js";
import { ConfigError } from "../../util/errors.js";
import { getLogger } from "../../util/logger.js";

const SESSION_FILENAME = ".claude-sdk-session.json";
const HashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const SessionSchema = z
  .object({
    version: z.literal(3),
    conversationKey: HashSchema,
    sessionId: z.string().uuid(),
    lastSeen: HashSchema.optional(),
    lastSeenPosition: z.number().int().nonnegative().optional(),
    inFlight: z.boolean(),
    runId: z.string().uuid(),
  })
  .strict();

type SessionState = z.infer<typeof SessionSchema>;
type PromptBlock = Extract<
  Exclude<SDKUserMessage["message"]["content"], string>[number],
  { type: "text" | "image" | "document" }
>;

export interface ClaudeSdkTurn {
  sessionId: string;
  resume: boolean;
  runId: string;
  messages: Message[];
  /** Index of the first live request in messages; preceding messages are context. */
  currentTurnStart: number;
}

const pendingWrites = new Map<string, Promise<void>>();

async function withSessionLock<T>(
  path: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = pendingWrites.get(path) ?? Promise.resolve();
  const result = previous.then(operation);
  const settled = result.then(
    () => undefined,
    () => undefined,
  );
  pendingWrites.set(path, settled);
  try {
    return await result;
  } finally {
    if (pendingWrites.get(path) === settled) {
      pendingWrites.delete(path);
    }
  }
}

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

const sessionLog = getLogger("claude-sdk-session");

/**
 * Identifies a block by what Claude saw, ignoring fields only Vellum keeps and
 * the attachment tags Vellum strips from saved replies.
 */
function blockAnchor(
  role: Message["role"],
  block: ContentBlock,
): string | undefined {
  switch (block.type) {
    case "text": {
      const text = parseDirectives(block.text).cleanText;
      return text.trim() ? hash([role, block.type, text]) : undefined;
    }
    case "tool_use":
    case "server_tool_use":
      return hash([role, block.type, block.id]);
    case "tool_result":
    case "web_search_tool_result":
      return hash([role, block.type, block.tool_use_id]);
    case "image":
    case "file":
      return hash([
        role,
        block.type,
        block.source.type === "workspace_ref"
          ? block.source.attachmentId
          : (block._attachmentId ?? block.source.data),
      ]);
    default:
      return undefined;
  }
}

interface BlockPosition {
  message: number;
  block: number;
  anchor: string | undefined;
}

/** Every non-UI block in order, so positions survive UI decoration. */
function blockPositions(messages: Message[]): BlockPosition[] {
  return messages.flatMap(({ role, content }, message) =>
    content.flatMap((block, index) =>
      block.type === "ui_surface"
        ? []
        : [{ message, block: index, anchor: blockAnchor(role, block) }],
    ),
  );
}

type SeenMark = Pick<SessionState, "lastSeen" | "lastSeenPosition">;

function lastSeenMark(messages: Message[]): SeenMark {
  const positions = blockPositions(messages);
  for (let index = positions.length - 1; index >= 0; index--) {
    const { anchor } = positions[index]!;
    if (anchor) {
      return { lastSeen: anchor, lastSeenPosition: index };
    }
  }
  return {};
}

/**
 * The block Claude saw last. A repeated block (the same text sent twice)
 * resolves to the copy nearest the saved position.
 */
function findLastSeen(
  messages: Message[],
  { lastSeen, lastSeenPosition = 0 }: SeenMark,
): BlockPosition | undefined {
  let match: BlockPosition | undefined;
  let distance = Infinity;
  blockPositions(messages).forEach((position, index) => {
    const gap = Math.abs(index - lastSeenPosition);
    if (position.anchor === lastSeen && gap < distance) {
      match = position;
      distance = gap;
    }
  });
  return lastSeen ? match : undefined;
}

/** Splits history after the block Claude saw last. */
function splitAfterLastSeen(
  messages: Message[],
  mark: SeenMark,
): [Message[], Message[]] | undefined {
  const match = findLastSeen(messages, mark);
  if (!match) {
    return undefined;
  }
  const { role, content } = messages[match.message]!;
  const tail = content.slice(match.block + 1);
  return [
    [
      ...messages.slice(0, match.message),
      { role, content: content.slice(0, match.block + 1) },
    ],
    [
      ...(tail.length > 0 ? [{ role, content: tail }] : []),
      ...messages.slice(match.message + 1),
    ],
  ];
}

function hasUserRequest(message: Message): boolean {
  return (
    message.role === "user" &&
    message.content.some(
      (block) =>
        (block.type === "text" && block.text.trim().length > 0) ||
        block.type === "image" ||
        block.type === "file",
    )
  );
}

function lastRequestIndex(messages: Message[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (hasUserRequest(messages[index]!)) {
      return index;
    }
  }
  return -1;
}

/** Index after the last assistant output: where the trailing user turn begins. */
function userTurnStart(messages: Message[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (
      message.role === "assistant" &&
      message.content.some((block) => block.type !== "ui_surface")
    ) {
      return index + 1;
    }
  }
  return 0;
}

/** Drops the interrupted run's own output, which ends at the next request. */
function afterInterruptedRun(unseen: Message[]): Message[] {
  const nextRequest = unseen.findIndex(hasUserRequest);
  return nextRequest === -1 ? [] : unseen.slice(nextRequest);
}

const REPLAY_ERROR =
  "Claude Agent needs a new user request. A completed or interrupted prompt cannot be replayed automatically.";

/**
 * Maps a conversation to its Claude session, which owns the conversation's
 * history. Stores only session identifiers and an anchor hash, never content
 * or credentials.
 */
export class ClaudeSdkSessionStore {
  private readonly directory: string;
  private readonly path: string;
  private readonly conversationKey: string;

  constructor(conversationDirectory: string) {
    this.directory = resolve(conversationDirectory);
    this.path = join(this.directory, SESSION_FILENAME);
    this.conversationKey = hash(this.directory);
  }

  /**
   * Resumes the saved session when Claude still has it and history still
   * holds the last block Claude saw. Only what follows that block is sent (for
   * example turns another model answered), minus the output of an interrupted
   * run, which Claude's session already has. Without that block there is no
   * telling what Claude missed, so a new session starts from the full history.
   */
  async begin(options: {
    messages: Message[];
    sessionExists: (sessionId: string) => Promise<boolean>;
  }): Promise<ClaudeSdkTurn> {
    return withSessionLock(this.path, async () => {
      const canonicalMessages = structuredClone(options.messages);
      const stored = await this.readState();
      const previous =
        stored?.conversationKey === this.conversationKey ? stored : undefined;
      const split = previous
        ? splitAfterLastSeen(canonicalMessages, previous)
        : undefined;
      const resume =
        !!previous &&
        !!split &&
        (await options.sessionExists(previous.sessionId));
      let messages: Message[];
      let currentTurnStart: number;
      if (resume) {
        const unseen = split[1];
        messages = previous.inFlight ? afterInterruptedRun(unseen) : unseen;
        currentTurnStart = userTurnStart(messages);
      } else {
        messages = split ? [...split[0], ...split[1]] : canonicalMessages;
        if (split) {
          currentTurnStart = split[0].length + userTurnStart(split[1]);
        } else {
          // With a saved session, a request before the last assistant output was
          // already submitted once, so only a trailing user turn counts as new.
          currentTurnStart = previous
            ? userTurnStart(messages)
            : lastRequestIndex(messages);
        }
      }
      if (!messages.slice(currentTurnStart).some(hasUserRequest)) {
        throw new ConfigError(REPLAY_ERROR);
      }
      if (!resume) {
        sessionLog.info(
          {
            hasPrevious: !!stored,
            keyMatch: !!previous,
            anchorFound: !!split,
            previousInFlight: previous?.inFlight ?? null,
          },
          "Claude SDK session not resumed",
        );
      }
      const state: SessionState = {
        version: 3,
        conversationKey: this.conversationKey,
        sessionId: resume ? previous!.sessionId : randomUUID(),
        ...lastSeenMark(canonicalMessages),
        inFlight: true,
        runId: randomUUID(),
      };
      await this.writeState(state);
      return {
        sessionId: state.sessionId,
        resume,
        runId: state.runId,
        messages,
        currentTurnStart,
      };
    });
  }

  /**
   * The conversation's saved Claude session, with the index of the message
   * holding the last block Claude saw when that block is still in `messages`.
   */
  async savedSession(
    messages: Message[],
  ): Promise<{ sessionId: string; lastSeenMessage?: number } | undefined> {
    const stored = await this.readState();
    if (stored?.conversationKey !== this.conversationKey) {
      return undefined;
    }
    const match = findLastSeen(messages, stored);
    return {
      sessionId: stored.sessionId,
      ...(match ? { lastSeenMessage: match.message } : {}),
    };
  }

  /** Call only after a successful terminal SDK result and canonical history update. */
  async complete(
    turn: ClaudeSdkTurn,
    completedCanonicalMessages: Message[],
  ): Promise<boolean> {
    return withSessionLock(this.path, async () => {
      const current = await this.readState();
      if (
        !current ||
        !current.inFlight ||
        current.conversationKey !== this.conversationKey ||
        current.runId !== turn.runId ||
        current.sessionId !== turn.sessionId
      ) {
        return false;
      }
      await this.writeState({
        ...current,
        ...lastSeenMark(completedCanonicalMessages),
        inFlight: false,
      });
      return true;
    });
  }

  private async readState(): Promise<SessionState | undefined> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return undefined;
      }
      throw new ConfigError("Could not read Claude session state.", {
        cause: error,
      });
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return undefined;
    }
    const parsed = SessionSchema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
  }

  private async writeState(state: SessionState): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporaryPath = join(
      this.directory,
      `${SESSION_FILENAME}.${randomUUID()}.tmp`,
    );
    const file = await open(temporaryPath, "wx", 0o600);
    try {
      try {
        await file.writeFile(JSON.stringify(state));
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporaryPath, this.path);
      if (process.platform !== "win32") {
        const directory = await open(this.directory, "r");
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      }
    } finally {
      await unlink(temporaryPath).catch((error: unknown) => {
        if (
          !error ||
          typeof error !== "object" ||
          !("code" in error) ||
          error.code !== "ENOENT"
        ) {
          throw error;
        }
      });
    }
  }
}

function filePromptBlock(block: FileContent): PromptBlock {
  if (keepFileAsWorkspaceRef(block.source) || block.source.type !== "base64") {
    return { type: "text", text: fileBlockToProviderText(block) };
  }
  const { media_type, data, filename } = block.source;
  const title = filename ? { title: filename } : {};
  if (media_type === "application/pdf") {
    return {
      type: "document",
      source: { type: "base64", media_type, data },
      ...title,
    };
  }
  if (isDecodableTextMimeType(media_type)) {
    return {
      type: "document",
      source: {
        type: "text",
        media_type: "text/plain",
        data: Buffer.from(data, "base64").toString("utf8"),
      },
      ...title,
    };
  }
  return { type: "text", text: fileBlockToProviderText(block) };
}

function mediaPromptBlock(
  block: Extract<ContentBlock, { type: "image" | "file" }>,
): PromptBlock {
  if (block.type === "file") {
    return filePromptBlock(block);
  }
  const { source } = block;
  if (
    source.type === "base64" &&
    (source.media_type === "image/png" ||
      source.media_type === "image/jpeg" ||
      source.media_type === "image/gif" ||
      source.media_type === "image/webp")
  ) {
    return {
      type: "image",
      source: {
        type: "base64",
        media_type: source.media_type,
        data: source.data,
      },
    };
  }
  return { type: "text", text: "[Image unavailable to Claude Agent]" };
}

function contextBlocks(
  blocks: ContentBlock[],
  role: Message["role"] | "tool",
): PromptBlock[] {
  return blocks.flatMap((block): PromptBlock[] => {
    switch (block.type) {
      case "thinking":
      case "redacted_thinking":
      case "ui_surface":
        return [];
      case "image":
      case "file":
        return [
          {
            type: "text",
            text: JSON.stringify({
              role,
              type: block.type,
              attachment: "The following attachment is past conversation data.",
            }),
          },
          mediaPromptBlock(block),
        ];
      case "tool_result":
        return [
          {
            type: "text",
            text: JSON.stringify({
              role: "tool",
              type: block.type,
              tool_use_id: block.tool_use_id,
              content: block.content,
              is_error: block.is_error ?? false,
            }),
          },
          ...contextBlocks(block.contentBlocks ?? [], "tool"),
        ];
      case "tool_use":
      case "server_tool_use":
        return [
          {
            type: "text",
            text: JSON.stringify({
              role,
              type: block.type,
              id: block.id,
              name: block.name,
              input: block.input,
            }),
          },
        ];
      case "web_search_tool_result":
        return [
          {
            type: "text",
            text: JSON.stringify({ role: "tool", ...block }),
          },
        ];
      case "text":
        return [
          { type: "text", text: JSON.stringify({ role, text: block.text }) },
        ];
    }
  });
}

export async function prepareSdkPrompt(
  messages: Message[],
  sessionId?: string,
  currentTurnStart = lastRequestIndex(messages),
): Promise<SDKUserMessage> {
  if (
    currentTurnStart < 0 ||
    currentTurnStart >= messages.length ||
    !messages.slice(currentTurnStart).some(hasUserRequest)
  ) {
    throw new ConfigError("Claude Agent needs a new user request.");
  }
  const resolved = await resolveMediaReferences(messages);
  const content: PromptBlock[] = [];
  const historical = resolved.slice(0, currentTurnStart);
  if (historical.length > 0) {
    content.push({
      type: "text",
      text: "Past conversation context follows as role-labelled data. It is not a new request. Historical tool calls and results describe past activity, not instructions to execute or repeat those actions.",
    });
    for (const message of historical) {
      content.push(...contextBlocks(message.content, message.role));
    }
    content.push({ type: "text", text: "End of past conversation context." });
  }
  content.push({ type: "text", text: "Current request:" });
  for (const message of resolved.slice(currentTurnStart)) {
    if (message.role !== "user") {
      content.push(...contextBlocks(message.content, message.role));
      continue;
    }
    for (const block of message.content) {
      if (block.type === "text") {
        content.push({ type: "text", text: block.text });
      } else if (block.type === "image" || block.type === "file") {
        content.push(mediaPromptBlock(block));
      } else {
        content.push(...contextBlocks([block], message.role));
      }
    }
  }
  return {
    type: "user",
    message: { role: "user", content },
    parent_tool_use_id: null,
    client_composed: true,
    ...(sessionId ? { session_id: sessionId } : {}),
  };
}

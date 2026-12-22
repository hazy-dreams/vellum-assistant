import { createHash } from "node:crypto";

import { z } from "zod";

import { parseDirectives } from "../daemon/assistant-attachments.js";
import type { ContentBlock, Message } from "../providers/types.js";

export const HashSchema = z.string().regex(/^[a-f0-9]{64}$/);

export function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/**
 * Identifies a block by what the harness saw, ignoring fields only Vellum keeps and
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

export interface BlockPosition {
  message: number;
  block: number;
  anchor: string | undefined;
}

/** Every non-UI block in order, so positions survive UI decoration. */
export function blockPositions(messages: Message[]): BlockPosition[] {
  return messages.flatMap(({ role, content }, message) =>
    content.flatMap((block, index) =>
      block.type === "ui_surface"
        ? []
        : [{ message, block: index, anchor: blockAnchor(role, block) }],
    ),
  );
}

export interface SeenMark {
  lastSeen?: string;
  lastSeenPosition?: number;
}

export function lastSeenMark(messages: Message[]): SeenMark {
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
 * The block the harness saw last. A repeated block (the same text sent twice)
 * resolves to the copy nearest the saved position.
 */
export function findLastSeen(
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

/** Splits history after the block the harness saw last. */
export function splitAfterLastSeen(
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

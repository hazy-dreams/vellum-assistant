import { type ContentBlock, type Message } from "@vellumai/plugin-api";

import {
  type ConversationSurfaceSnapshot,
  listConversationSurfaceSnapshots,
} from "../../../../daemon/conversation-surface-snapshots.js";
import {
  ACTIVE_TASK_PROGRESS_BLOCK,
  formatActiveTaskProgressSnapshot,
} from "./format-task-progress-context.js";

function stripTaggedBlocksFromText(text: string): string {
  return text.replace(ACTIVE_TASK_PROGRESS_BLOCK, "");
}

function stripActiveTaskProgressBlocks(messages: Message[]): Message[] {
  let changed = false;
  const next: Message[] = [];
  for (const message of messages) {
    const content: ContentBlock[] = [];
    let contentChanged = false;
    for (const block of message.content) {
      if (block.type !== "text") {
        content.push(block);
        continue;
      }
      const stripped = stripTaggedBlocksFromText(block.text);
      if (stripped === block.text) {
        content.push(block);
        continue;
      }
      contentChanged = true;
      if (stripped.trim().length === 0) {
        continue;
      }
      content.push({ ...block, text: stripped });
    }
    if (!contentChanged) {
      next.push(message);
      continue;
    }
    changed = true;
    next.push({ ...message, content });
  }
  return changed ? next : messages;
}

/**
 * Goes just before the message's last block. The snapshot moves to the newest
 * message every turn, and the Claude session store bookmarks the last block it
 * sent, so a trailing snapshot would make the next message look already seen.
 * Tool results must stay ahead of text.
 */
function attachToTrailingUserMessage(
  messages: Message[],
  snapshot: string,
): Message[] {
  let userIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") {
      userIndex = i;
      break;
    }
  }
  if (userIndex === -1) {
    return messages;
  }
  const user = messages[userIndex]!;
  const last = user.content.at(-1);
  const insertAt =
    last &&
    last.type !== "tool_result" &&
    last.type !== "web_search_tool_result"
      ? user.content.length - 1
      : user.content.length;
  return [
    ...messages.slice(0, userIndex),
    {
      ...user,
      content: [
        ...user.content.slice(0, insertAt),
        { type: "text" as const, text: snapshot },
        ...user.content.slice(insertAt),
      ],
    },
    ...messages.slice(userIndex + 1),
  ];
}

/**
 * Replace any prior tagged snapshot on the working history with the current
 * active task-progress cards. Assigns a new message array when the history
 * changes so the snapshot is not written back as ordinary transcript.
 */
export function applyTaskProgressContext(
  conversationId: string,
  messages: Message[],
): Message[] {
  const snapshots: ConversationSurfaceSnapshot[] =
    listConversationSurfaceSnapshots(conversationId);
  const snapshotText = formatActiveTaskProgressSnapshot(snapshots);
  const stripped = stripActiveTaskProgressBlocks(messages);
  if (snapshotText.length === 0) {
    return stripped;
  }
  return attachToTrailingUserMessage(stripped, snapshotText);
}

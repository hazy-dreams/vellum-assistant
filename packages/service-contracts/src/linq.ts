/**
 * What counts as the owner's own Linq chat, shared by the gateway, which
 * checks the pinned chat before listening to it, and the assistant, which
 * finds that chat during setup.
 */

import { z } from "zod";

export const LinqChatSchema = z.object({
  id: z.string(),
  is_group: z.boolean(),
  handles: z.array(
    z.object({
      handle: z.string(),
      is_me: z.boolean().nullish(),
      status: z.string().nullish(),
    }),
  ),
});

export type LinqChat = z.infer<typeof LinqChatSchema>;

/**
 * Canonical actor identity: E.164 for numbers, lowercase for emails.
 *
 * Linq reports handles in E.164 already. This guards the two ways one person
 * could otherwise become two actors: a stray formatting character in a
 * number, or case in an email. A handle that is neither shape is refused
 * rather than guessed at, because it becomes a trust identity.
 */
export function canonicalHandle(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed.includes("@")) {
    const email = trimmed.toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : undefined;
  }
  const digits = trimmed.replace(/[\s().-]/g, "");
  if (/^\+[1-9]\d{6,14}$/.test(digits)) return digits;
  return undefined;
}

/**
 * Whether a chat is exactly the line and the owner, one to one, with both
 * still in it. Both arguments are canonical handles.
 */
export function isDirectLinqChat(
  chat: LinqChat,
  line: string,
  ownerHandle: string,
): boolean {
  return (
    line !== ownerHandle &&
    !chat.is_group &&
    chat.handles.length === 2 &&
    [line, ownerHandle].every((handle) =>
      chat.handles.some(
        (entry) =>
          canonicalHandle(entry.handle) === handle &&
          entry.is_me === (handle === line) &&
          (entry.status == null || entry.status === "active"),
      ),
    )
  );
}

/**
 * The Linq reads iMessage setup needs: which lines a token has, and which
 * chat is the owner's. The token is passed in, because the first read decides
 * whether it is worth storing.
 */

import {
  canonicalHandle,
  isDirectLinqChat,
  LinqChatSchema,
} from "@vellumai/service-contracts/linq";
import { z } from "zod";

import { BASE } from "./api.js";

const TIMEOUT_MS = 15_000;
const CHAT_PAGE_SIZE = 100;
/** The chat listing is filtered to one pair, so a second page is already rare. */
const MAX_CHAT_PAGES = 5;

const LinesSchema = z.object({
  phone_numbers: z.array(z.object({ phone_number: z.string() })),
});

const ChatPageSchema = z.object({
  chats: z.array(
    LinqChatSchema.extend({
      id: z.uuid(),
      service: z.string().nullish(),
      updated_at: z.string().nullish(),
    }),
  ),
  next_cursor: z.string().nullish(),
});

/** A Linq read that gave no answer. `refused` means the token is the reason. */
export class LinqReadError extends Error {
  constructor(readonly refused: boolean) {
    super(refused ? "Linq refused the API token" : "Linq is unavailable");
    this.name = "LinqReadError";
  }
}

async function read<T>(
  token: string,
  path: string,
  schema: z.ZodType<T>,
): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Authorization: `Bearer ${token}` },
  }).catch(() => undefined);
  if (!res?.ok) {
    throw new LinqReadError(res?.status === 401 || res?.status === 403);
  }
  const parsed = schema.safeParse(await res.json().catch(() => undefined));
  if (!parsed.success) {
    throw new LinqReadError(false);
  }
  return parsed.data;
}

/** The phone lines on the token's account, in E.164. */
export async function listLinqLines(token: string): Promise<string[]> {
  const { phone_numbers } = await read(token, "/phone_numbers", LinesSchema);
  return phone_numbers.flatMap(
    (entry) => canonicalHandle(entry.phone_number) ?? [],
  );
}

export type OwnerChatLookup =
  | { status: "found"; chatId: string }
  /** The owner has not texted the line yet. */
  | { status: "waiting_for_text" }
  /** They have, but as SMS or RCS, which the channel does not accept. */
  | { status: "not_imessage" };

/** The one-to-one iMessage chat between a line and the owner's address. */
export async function findOwnerChat(
  token: string,
  line: string,
  ownerHandle: string,
): Promise<OwnerChatLookup> {
  const direct: z.infer<typeof ChatPageSchema>["chats"] = [];
  let cursor: string | null | undefined;
  for (let page = 0; page < MAX_CHAT_PAGES; page++) {
    const query = new URLSearchParams({
      from: line,
      to: ownerHandle,
      limit: String(CHAT_PAGE_SIZE),
      ...(cursor ? { cursor } : {}),
    });
    const body = await read(token, `/chats?${query}`, ChatPageSchema);
    direct.push(
      ...body.chats.filter((chat) => isDirectLinqChat(chat, line, ownerHandle)),
    );
    cursor = body.next_cursor;
    if (!cursor) {
      break;
    }
  }

  const [newest] = direct
    .filter((chat) => chat.service == null || chat.service === "iMessage")
    .sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? ""));
  if (newest) {
    return { status: "found", chatId: newest.id };
  }
  return { status: direct.length > 0 ? "not_imessage" : "waiting_for_text" };
}

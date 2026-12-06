import { and, eq, isNull } from "drizzle-orm";

import { getGatewayDb } from "../db/connection.js";
import { contactChannels, contacts } from "../db/schema.js";

/** Record a provider-verified direct chat on the already attested owner channel. */
export function linkVerifiedOwnerChat(
  address: string,
  chatId: string,
): boolean {
  return getGatewayDb().transaction((tx) => {
    const bindings = tx
      .select({ channel: contactChannels, principalId: contacts.principalId })
      .from(contactChannels)
      .innerJoin(contacts, eq(contacts.id, contactChannels.contactId))
      .where(
        and(
          eq(contacts.role, "guardian"),
          eq(contactChannels.type, "imessage"),
          eq(contactChannels.status, "active"),
        ),
      )
      .limit(2)
      .all();
    const binding = bindings[0];
    if (bindings.length !== 1 || !binding?.principalId) return false;

    const { channel } = binding;
    if (
      channel.address.toLowerCase() !== address.toLowerCase() ||
      channel.policy !== "allow" ||
      channel.verifiedAt === null ||
      (channel.verifiedVia !== "manual" && channel.verifiedVia !== "challenge")
    ) {
      return false;
    }
    if (channel.externalChatId !== null)
      return channel.externalChatId === chatId;

    return (
      tx
        .update(contactChannels)
        .set({ externalChatId: chatId, updatedAt: Date.now() })
        .where(
          and(
            eq(contactChannels.id, channel.id),
            isNull(contactChannels.externalChatId),
          ),
        )
        .returning({ id: contactChannels.id })
        .all().length === 1
    );
  });
}

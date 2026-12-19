/**
 * Email channel invite adapter.
 *
 * Resolves the assistant's email address for use in invite instructions: the
 * connected AgentMail inbox. Returns `undefined` when none is connected, which
 * causes the invite instruction generator to emit generic "on Email" wording.
 *
 * Email invites use the universal 6-digit code path for redemption, so
 * this adapter only implements `resolveChannelHandle`, with no
 * `buildShareLink` or `extractInboundToken` needed.
 */

import { getAgentMailInbox } from "../../email/agentmail.js";
import type { ChannelInviteAdapter } from "../channel-invite-types.js";

export const emailInviteAdapter: ChannelInviteAdapter = {
  channel: "email",

  resolveChannelHandle(): string | undefined {
    return getAgentMailInbox()?.address;
  },
};

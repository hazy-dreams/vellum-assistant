import type { ChannelPromptNotes } from "../channel-transport.js";

/** Email has no direct transport, so its notes stand on their own. */
export const emailPromptNotes: ChannelPromptNotes = {
  constraints: [
    "- Conversation text is not emailed. To reply to your guardian, run `assistant email reply <email-message-id>`. To reply to anyone else, run `assistant email send` with `--reply-to`, which asks the guardian first. Skip a reply only when none is needed.",
  ],
};

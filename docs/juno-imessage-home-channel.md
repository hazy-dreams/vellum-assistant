# Native iMessage home channel

Status: merged, text only, and off unless configured. Setup steps for your own line are in [FORKING.md](../FORKING.md). The goal is one continuing direct conversation, with each reply paragraph delivered as a separate iMessage bubble.

## Inbound

The gateway receives signed Linq `message.received` events over an outbound relay socket, with REST catch-up if the relay misses a text. Neither path opens a public listener. Both pass through the same normalizer, guardian check, deduplication and gateway admission pipeline. Real relay reliability remains unverified.

The relay also delivers `reaction.added` and `reaction.removed`, which pass the same checks. A reaction added to one of the assistant's messages starts a turn in which it may answer or stay quiet; a removal, or a reaction to the guardian's own message, is only recorded. Stickers and image reactions are dropped. Catch-up reads messages only, so a reaction made while the relay is down is missed.

Enablement requires an explicit `imessage.enabled: true`, a pinned existing `chatId` and `guardianHandle`, and the vault credential `linq:api_token`. `imessage.line` selects the account line if there is more than one. At startup and before polling, Linq's single-chat lookup must identify the configured direct chat and its two expected handles. A transient provider lookup failure retries without enabling either ingress path; an invalid binding or a refused token leaves both paths off. The gateway polls only the pinned chat. The relay requires an explicit non-group event. Both paths require per-message `iMessage` service, text-only parts, the pinned sender and chat, and a matching active guardian binding with a principal. A guardian first attests their iMessage address through the existing owner form. Startup attaches the configured chat to that already verified, active owner record only after Linq confirms the exact direct chat. It will not replace a different stored chat or create, verify, or reactivate an identity. Gateway and runtime admission policies still apply.

The line, chat and guardian scope a persisted time floor and polling watermark. A new scope starts at the time it starts up, so the poll overlap cannot replay older texts. A matching scope resumes across process restarts. The gateway's deduplication uses the provider message ID, and the runtime stores the external chat binding as a native `imessage` conversation.

## Replies

The persisted text reply goes through `/deliver/imessage` dispatch to Linq's existing-chat send endpoint. The callback and current config must both identify the same chat. Before every submission, including retries, the transport rechecks the matching active guardian binding with the gateway. The reply loop splits paragraphs before recording progress and sends one request per bubble, with a stable key derived from the stored reply ID and segment index. A retry skips acknowledged segments and uses the same key for an uncertain send. A queued response is an acknowledgement, not proof that the text appeared on the phone. Requests prefer iMessage. A successful SMS or RCS acknowledgement for the same chat is recorded as an accepted outbound send, and the actual fallback service is logged without message content. This does not change inbound trust: a fallback reply from the phone cannot wake the assistant unless the inbound message explicitly used iMessage.

Notifications and approval questions are delivered to the pinned chat, and a numbered reply answers a question. The assistant can also react to a message in the pinned chat, using the native tapback where iMessage has one and a custom emoji otherwise; a reaction passes the same chat and guardian checks as a text. No first-contact sends, attachments, group chats, typing or edits are supported. Events containing any non-text part do not wake the assistant, even if they also contain a caption. Jobs should eventually report to the home conversation rather than sending independently, but that is separate work.

## Acceptance

Isolated tests use fake provider responses and temporary state. Before any activation, verify the patched runtime and recovery path, and the actual guardian binding. With separate approval and the owner present, send a new `hi` from the phone and confirm two separate automatic bubbles in the existing thread and record the observed transport. A follow-up must continue the same conversation. Photos come after the text path is proven.

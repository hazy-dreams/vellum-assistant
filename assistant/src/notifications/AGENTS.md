# Notifications

- Producers get approval source links from `resolveApprovalSourceReference()`.
- Card actions are built once, in the broadcaster's context resolvers. Adapters only render them.
- Persist a conversation and its first message before emitting its conversation-created event.
- Write the row for an external channel post only after the channel acknowledges the send.
- Any code that rebuilds model history from stored rows must drop rows matching `isGuardianCardRow`. A replayed card splits a `tool_use` from its result and history repair destroys the real result.
- `visibleInSourceNow: true` deletes the notification outright. Read "Choosing `visibleInSourceNow`" in [README.md](./README.md) before passing anything but `false`.
- `guardian.question` always passes `visibleInSourceNow: false`, or the tool hangs until its prompt times out.

# Log export

The archive leaves the machine, and the workspace holds private user files. Workspace contents are default deny.

- Ship a workspace path only through an explicit entry in `workspace-allowlist.ts`.
- Each entry must honor the requested time window and `conversationId`. If it cannot be scoped to the requested conversation, omit it from that export.
- If a path's timestamps exist only inside its files, leave it out unless it is small, rarely changes, and is safe to ship whole.
- Each entry counts against the shared byte cap, newest records first.
- Summaries built outside the allowlist may carry metadata only, never file contents.

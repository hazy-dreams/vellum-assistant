# Web app

Read the matching doc in `docs/` before you touch:

- Transcript rendering, stream handlers, optimistic sends, reconnect or subagent histories: `CONVERSATION_SSE.md`
- Anything that can run in the iOS or Android shell: `CAPACITOR.md`
- A branch on screen size, input type or platform: `PLATFORM_ADAPTATION.md`
- `window.vellum` or `src/runtime/`: `ELECTRON.md`
- A new daemon endpoint, wire field or event shape: `BACKWARDS_COMPAT.md`
- Cross-domain push signals: `EVENT_BUS.md`
- Text a user can read: `I18N.md`
- Stores, queries or shared state: `STATE_MANAGEMENT.md`
- Code organization, routing or errors: `CONVENTIONS.md`

Rules:

- Server data has one owner, the query cache. Never copy it into a store and reconcile the two. The transcript is the only exception.
- URLs are a contract. Do not rename a path without keeping the old one working.
- Missing or unknown user data is a fallback, never a throw during render.
- Send `conversationId` from web code, never `conversationKey`.
- Daemon queries that mount before `ActiveAssistantGate` wait for `useIsOrgReady()`.
- Do not share request interceptors between API clients. One that runs after a rewrite sees the rewritten URL.
- After a schema change in `assistant/src/api`, run `bun run generate:openapi` in `assistant/`, then `bun run openapi-ts` here.
- No `preserveSymlinks`, `file:` dependencies or separate React installs. They load a second React and blank the app.

# Assistant Service: Agent Instructions

Read the nearest `AGENTS.md` to the code you change, plus those above it; the nearest wins. Error handling conventions: [docs/error-handling.md](docs/error-handling.md).

## Environment variables

- When the assistant reads a new env var, add it to `src/tools/terminal/safe-env.ts` unless it carries credential material. Anything unlisted is silently stripped from the commands the agent runs.
- Do not add credentials to that list. `CES_SERVICE_TOKEN` is the one exception, until the CES HTTP transport is removed.

## Startup and the database

- A subsystem failure (DB, Qdrant, plugins, flags) never blocks startup: log it and run degraded. An occupied IPC socket or HTTP port is different and must exit, because half a daemon keeps writing the shared database.
- The HTTP server answers before migrations finish. A new job, timer, signal handler, or transport that touches the database must start after `initializeDb()` settles, or check `getDbMigrationReadiness().ready` first.
- Never exempt an operation that touches the database from the migration gate, and never allow rollback or import while migrations are running. `/healthz` stays static and instant.

## Post-execution hooks

- Hooks in `src/daemon/tool-side-effects.ts` only observe and notify. They never redo the executor's work or recover from its failure.
- Serialize writers per resource when more than one caller can write it, such as an app's `dist/`.

## Conversation event delivery and turn presence

- Emit conversation events through `conversation.emit`. Do not add a per-subsystem sender, rebind the sink around a turn, or call `broadcastMessage` for something the conversation already emits. Observers are for policy, never delivery.
- Whether a human is present belongs to the turn, not to delivery. Every dispatch path declares `isInteractive`; omitting it denies approval-gated tools.

## Routes and IPC

- Handlers in the shared `ROUTES` return plain data and throw `RouteError` subclasses. They never touch `Request` or `Response`.
- Every shared route is served over both HTTP and IPC on purpose.
- The CLI and daemon ship together. Do not add compatibility shims for older CLI versions.

## Test machinery isolation

- The test preload, its verifier, and anything they import must not import from `src/`: that runs production side effects before the temporary workspace is set, so a test can touch live data.
- Shared test helpers avoid `src/` imports when they can. To share process state with production code, use a typed slot in `src/vellum-assistant-namespace.d.ts`.
- Before a test deletes a database file, call `assertNotLiveDb(path)` or use `removeTestDbFiles(path)`.

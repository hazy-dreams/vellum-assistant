# Agent Instructions

One-person fork running one assistant on one Mac. GitHub Actions is off, so no workflow checks your work: run the relevant checks yourself. Build and maintenance steps are in [JUNO.md](JUNO.md). Read the nearest `AGENTS.md` at or above each file you edit.

## Releases

- Never publish a release or dispatch a release workflow unless the owner asks for it in the current conversation. Merging, finishing a plan, scheduled runs and standing approvals don't count. `clients/macos/scripts/release.ts --publish` updates every installed app.

## Secrets and trust boundaries

- Never store secrets in the workspace directory. Use the credential store (`assistant credentials`) or the gateway security directory, and add nothing new to the daemon's `protected/`.
- The daemon never reads gateway-owned files. It gets that data over IPC or HTTP.
- The CES socket has no auth on purpose, and tools and skills may connect to it. Protect credentials with per-credential policy inside CES, not by hiding the socket.
- Paired guardian tokens never reach renderer code. Authorize paired requests by `WebRequest` frame identity, because custom-protocol request headers don't prove who sent them.
- All inbound HTTP enters through `gateway/`.

## Persisted data

- A change to workspace paths, file formats, schemas or stored values ships with its migration in the same PR: `assistant/src/workspace/migrations/` for files, `assistant/src/persistence/steps.ts` for the database. If a migration isn't feasible, say so explicitly.
- Migrations must be safe to re-run after an interruption.
- Give each database migration its own entry in `steps.ts`, never a wrapper around a growing group. A checkpointed name is skipped, so later additions to the group would never run.

## Where code goes

- Cut text bound for a provider with `safeStringSlice`, never `.slice()`: half an emoji can make the request invalid JSON.
- Parse JSON, HTTP bodies and stored blobs with a Zod schema. Don't cast them with `as`.
- When clients share persisted state, call `publishSyncInvalidation()` after the write. Don't add a message type per resource or a durable sync table.
- CLI commands reach the daemon through `cliIpcCall()`, not signal files or the HTTP port.
- Let the model make judgment calls that affect the user. Keep hardcoded logic for parsing, validation and access control.
- Prefer a skill to a new built-in tool. A new tool needs the owner's approval because it costs tokens in every request.
- Adding to the system prompt is a last resort. Try a skill, config, code or the tool's own description first.
- After changing routes, run `bun run generate:openapi` in `assistant/` and commit the result.
- Extract shared logic the second time it appears, and delete code your change leaves unused.
- Put braces around every control-flow body.
- Subprocesses that can run in the Windows client set `windowsHide: true`.

## No LLM Work at Daemon Startup

Never call a model at startup or on an unconditional timer, because it spends the owner's money unasked. Generate content when a client requests it. Heartbeat and user-created schedules are exempt.

## Dependencies

- Permissive licenses only. Ask before adding a copyleft, proprietary or source-available dependency.
- Pin GitHub Actions to a commit SHA, Docker images to a digest, and Swift packages to an exact version.

## Testing

Never run `bun test` without file paths: the full suite can hang. Run the affected files from their package directory.

## Writing

- Comments describe what the code does now. History belongs in the PR.
- Say "assistant", not "daemon", in any text a user can read.

### Em Dashes

Never write em dashes, including in PR text. The commit hook rejects them on added lines and in commit messages.

### Generic Examples

This repo is public. Never put real names, emails, phone numbers, IDs or other private details in it, including in commits and PRs. The hook only recognizes quoted emails and phone numbers, so names and everything else are on you.

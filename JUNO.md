# Maintaining Juno's Vellum

This fork runs one assistant locally on a Mac. `main` is the only branch for new work. A push to `main` is not a release, an install or a restart: each of those is a separate step.

This page describes what the fork changes and how to build and check it. It avoids model names, version numbers and dates on purpose; those live in the code, the lockfiles and Git history. To run your own copy, see [FORKING.md](FORKING.md).

## What the fork changes

- **Subscriptions instead of API keys.** A Claude subscription through Claude Code, or a ChatGPT subscription, can power the assistant. Model lists come from each provider live, so new models show up without code changes. See [assistant/docs/claude-subscription.md](assistant/docs/claude-subscription.md) for how the Claude path works and its licensing boundaries. ChatGPT chats run in OpenAI's Codex, which keeps the session; see [assistant/docs/chatgpt-subscription.md](assistant/docs/chatgpt-subscription.md).
- **Your own model profiles.** Vellum's managed inference presets and platform connection are removed from the assistant. You pick a main profile, and optional Smart and Fast helper profiles cover background jobs that don't set their own.
- **Claude turn handling.** Parallel tool results are grouped, expected interruptions are handled, native sessions are reused conservatively, and history and background wakes stay continuous ([details](docs/juno-history-wake-continuity.md)).
- **iMessage.** One direct chat with the guardian, including approvals and alerts ([design](docs/juno-imessage-home-channel.md), [setup](FORKING.md)).
- **A private macOS app.** The desktop app runs a fixed CLI and bundled Bun. It doesn't fall back to a public CLI, move itself, or add login items. It has no Vellum cloud sign-in and never uses the macOS Keychain. The updater stays off unless a build sets its own feed (`VELLUM_UPDATE_FEED_URL`), and it never uses Vellum's.

No third-party binary, assistant state, credentials or dependency bundle is checked in. The Claude Agent SDK and Claude Code keep their own licenses.

## Where the history lives

Upstream Vellum merges and every change since are in Git history and the pull requests on this repository. [docs/juno-source-baseline.json](docs/juno-source-baseline.json) records the files reconciled when the fork was consolidated. A version label on an app doesn't identify a commit; build receipts (commit, hashes, toolchain, signing) stay outside this repository.

## Checking the source

Use a separate checkout, never a running runtime tree. On the machine that runs the assistant, run every test in the [test box](scripts/testbox/README.md); the test commands below are for inside it or for another machine. Tool versions are pinned in `.tool-versions`, `.nvmrc`, the package manifests and `bun.lock`; put the pinned `bun` and `bunx` on PATH.

```sh
bun install --frozen-lockfile --ignore-scripts
bun meta/sync-bundled-copies.ts
bun assistant/scripts/generate-bundled-plugin-packages.ts

(cd assistant && bun run generate:openapi)
(cd clients/web && bun run openapi-ts)
(cd assistant && bun node_modules/typescript/bin/tsc --noEmit -p .)
(cd clients/web && bun node_modules/typescript/bin/tsc --noEmit)
(cd clients/macos && bun node_modules/typescript/bin/tsc --noEmit)

(cd assistant && bun test src/agent/claude-sdk src/agent/loop-claude-sdk.test.ts)
(cd clients/macos && bun test scripts/private-build.test.ts)
(cd clients/macos && bun test src/main/private-guards.test.ts)
(cd clients/macos && bun test scripts/afterSign.test.js)
(cd clients/web && VITE_PLATFORM_MODE=false SENTRY_UPLOAD_SOURCE_MAPS=false bun run build)
```

Run tests for the files you changed from their own package directory. Don't run an unscoped `bun test` from the repository root: package preloads isolate state, and unrelated files can leak module mocks into each other. Some generated inputs are ignored by Git and must be regenerated on a fresh checkout.

## Building the macOS app

Run in a separate checkout with locked dependencies and generated inputs prepared. `bun run pack` builds native assets and writes an unpacked app under `clients/macos/dist-private`. It doesn't launch, install, publish or restart anything, and flags such as `--open` are rejected.

```sh
export VELLUM_PRIVATE_CLI_ENTRY=bundled   # or an absolute path to a runtime's cli/src/index.ts
export VELLUM_ENVIRONMENT=production
(cd clients/macos && bun run pack)
```

A plain pack is signed ad hoc with plain entitlements and never checks for updates. For a self-updating release, `scripts/release-artifacts.ts` re-signs the packed app with one stable identity, keeping each part's entitlements; FORKING.md walks through it. Signing isn't notarization, and it doesn't guarantee that Keychain, safeStorage, Input Monitoring or other macOS permissions carry over between builds. Inspect the built app for anything private before publishing it.

Never run a build inside the live runtime, replace an installed app by hand, or edit registry pointers as part of a build. Installing on the assistant's own machine is a separate, approved step with its own backup and idle check.

## Maintenance rules

1. Branch from current `main` in a separate worktree. Leave unrelated work alone.
2. Add the smallest regression test, fix the bug, and run the relevant checks in the test box. Routine adapter tests don't make live subscription calls.
3. Review the whole diff, new files included, for personal paths, secrets, private state and build artifacts. The pre-commit hook checks for real-looking emails and phone numbers.
4. Merge to `main` only with explicit approval, without force-pushing. A merge doesn't ship: `clients/macos/scripts/release.ts --publish` releases `main` and needs its own approval. Inherited upstream workflows can publish artifacts or send notifications, so don't dispatch them or create `release/v*` branches without separate approval.
5. A deployment is its own approved step. Don't call something installed until the running processes and the intended source and artifact hashes are checked.

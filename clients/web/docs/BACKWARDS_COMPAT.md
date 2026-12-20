# Web App — Backwards Compatibility

How the web client copes with talking to an assistant that may be running an older version
than the bundle the browser just loaded.

See also [`clients/web/AGENTS.md`](../AGENTS.md), the umbrella
[`CONVENTIONS.md`](./CONVENTIONS.md), and
[`STATE_MANAGEMENT.md`](./STATE_MANAGEMENT.md).

---

## The problem

The web app **always serves the latest bundle** from Vellum's
infrastructure. The assistant side, however, runs separately and can be at
**any version the user happens to have installed**. New web features ship
continuously, well before every assistant in the wild has upgraded. So on
any given page load the browser may be newer than the assistant it's
connected to — and a feature that assumes a new endpoint, wire field, or
event shape will break against an older assistant.

The fix is **version gating**: the web app detects the connected
assistant's version and either lights up the new code path or falls back
to whatever the assistant understood before.

This is explicitly a **temporary** layer. Every gate is delete-on-sight
the day we solve serving a matching web bundle per assistant version. To
keep that future deletion tractable, all the "if assistant < X.Y.Z, do
the old thing" logic lives in one place. We will soon also have telemetry
informing us of live clients in use so we can delete old cold paths incrementally.

## Where it lives

| Module                                                 | Role                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/backwards-compat/`                            | The centralized registry. One file per gated feature, each declaring its own `MIN_VERSION`. `grep` this path to find everything that can eventually be deleted.                                                                                                              |
| `src/lib/backwards-compat/utils.ts`                    | The shared gate primitives: `useAssistantSupports`, `useAssistantScopedSupports`, `assistantSupports`, `assistantScopedSupports`, `whenAssistantVersionKnown`, `whenAssistantVersionKnownFor`. Every gate uses these so semver parsing and pre-release handling are uniform. |
| `src/utils/semver.ts`                                  | Low-level `parseSemver` / `compareParsed` / `comparePreRelease`. No app knowledge — just version-string math.                                                                                                                                                                |
| `src/stores/assistant-identity-store.ts`               | Zustand store holding the active assistant's `{ name, version }`. The source of truth every gate reads.                                                                                                                                                                      |
| `src/assistant/identity.ts`                            | Fetches identity from the assistant's `/identity` endpoint and refreshes it on the SSE `identity_changed` event.                                                                                                                                                             |
| `src/lib/backwards-compat/impersonate-version-flag.ts` | Debug flag for overriding the reported version locally, so a single dev can exercise old and new code paths without juggling installs.                                                                                                                                       |

## How a gate is detected

`utils.ts` exposes these variants, all reading the active assistant
version off the identity store. Pick by call site:

- **`useAssistantSupports(minVersion): boolean`** — the hook. Subscribes
  to the identity store via the `use.version()` selector, so a component
  (or a query whose `enabled`/key depends on it) **re-renders when the
  version flips**. Use this on render paths.
- **`assistantSupports(minVersion): boolean`** — the snapshot. Reads
  `getState().version` once. Safe outside React: event handlers, async
  ops, request builders.
- **`useAssistantScopedSupports(minVersion, ownerAssistantId): boolean`** —
  the assistant-scoped hook. Like `useAssistantSupports`, but additionally
  requires the identity store's version to have been fetched for
  `ownerAssistantId` (the assistant owning the gated surface — a
  transcript, a live voice session), read as a single atomic snapshot.
  Conservative `false` on any mismatch or unknown. Use when the gated
  feature belongs to a specific assistant rather than "whichever assistant
  is active."
- **`assistantScopedSupports(minVersion, ownerAssistantId): boolean`** —
  the non-hook form of the scoped check, for imperative callers. Narrows
  `ownerAssistantId` to `string` on `true`.
- **`whenAssistantVersionKnown(timeoutMs?): Promise<void>`** — resolves
  once the version is non-null (or after a 5 s timeout). Used by write
  paths before reading a snapshot gate; see [Read vs. write
  paths](#read-vs-write-paths).
- **`whenAssistantVersionKnownFor(ownerAssistantId, timeoutMs?): Promise<void>`** —
  the scoped wait. Resolves once the store holds a version fetched **for
  that assistant** (or after the timeout). A scoped write path needs this
  rather than the unscoped wait: across an assistant switch the store
  still carries the outgoing assistant's version, so the unscoped wait
  returns immediately and the following `assistantScopedSupports` read
  races the clear. Resolves immediately for a null owner.

### Version semantics

The comparison in `versionSupports()` has a few deliberate quirks worth
knowing before you add a gate:

- **Unknown version returns `false`.** The version starts `null` and
  hydrates asynchronously after identity fetches. Until then, every gate
  reports "not supported" and the app falls back to the legacy path. That
  fallback must be something _any_ assistant understands.
- **Pre-release suffixes on the patch are ignored.** `0.8.5-rc.1` counts
  as `0.8.5`, so RC/beta/alpha testers get the new path the moment the
  patch version bumps.
- **`dev` builds are treated as AHEAD of the stable release with the same
  base** — the opposite of strict semver. A build like
  `0.10.0-dev.202606211252.5cf8576` contains unreleased commits on top of
  `0.10.0`, so it's considered _newer_ than `0.10.0` stable. Two dev
  builds with the same base compare by their pre-release string, which
  encodes a `dev.YYYYMMDDHHMM.sha` timestamp. This lets a gate target a
  specific dev build by passing the exact dev version string as
  `minVersion`.
- **`local` builds count as dev builds.** A `vel up` image reports
  `0.11.8-local.20260902150000.1fb7b91c12`; it is commits on top of `0.11.8`
  the same way a dev build is, and against a dev `minVersion` the two
  compare by their stamp, read to the minute.
- **Unparseable versions (either side) return `false`.**

## Read vs. write paths

Chats Settings uses the code-owned health `chatsSettings` capability through
`useAssistantCapabilityQuery()`. The capability promises persisted preferences,
automatic Done marking, and chat-reply alert suppression together. Older
assistants can accept unknown config fields, so a successful config PATCH or
the presence of saved keys does not prove support. Without the capability,
the settings modal shows an update-required state and does not allow writes.
This also distinguishes source builds that share a release version.
The query distinguishes loading and retryable health failures from a confirmed
unsupported response. A failed background check retains previously confirmed
support so it does not discard an open form's edits.

The all-alerts toggle inside the same modal is gated separately by the
`allAlerts` capability. Assistants between the Chats Settings release and the
all-alerts preference accept the `notifications.allAlertsEnabled` key but never
act on it, so the modal omits the toggle and never writes that leaf unless the
capability is present. The hook waits for both capability reads before
mounting the form, because the form snapshots its values once on mount, and a
first `allAlerts` read that fails is a retryable error like a failed
`chatsSettings` read; a failed refresh keeps the earlier answer.

The modal submits only leaves edited during its open session. Remote config
refreshes do not replace a dirty draft. Concurrent edits to different leaves
are preserved; for the same leaf, the last successful write wins. Config
invalidation and reconnect refresh use the existing assistant resource sync.

The snapshot `assistantSupports()` collapses "version unknown" and
"version known-but-old" into the same `false`. That's **safe for reads**:
a read that falls back to a universally-understood legacy route is
harmless even if it briefly runs before the version hydrates.

It is **not safe for writes** whose legacy fallback mutates state in a way
a newer assistant would ignore — you could send the old-shaped write to a
new assistant just because the version hadn't loaded yet. Those paths
`await whenAssistantVersionKnown()` first, then read the gate against a
resolved version instead of the conservative `false`-on-unknown default.
The avatar upload path is the canonical example (`assistant/avatar-api.ts`
awaits `resolveSupportsAvatarStateManifest()` before branching).

## Adding a gate

1. Create `src/lib/backwards-compat/<feature>.ts`.
2. Declare a module-level `MIN_VERSION` and a doc comment describing the
   **old vs. new** behavior — this is what someone deleting the gate later
   reads to confirm the old path is dead.
3. Export a small, named helper (`supportsX` / `useSupportsX`) that wraps
   `assistantSupports(MIN_VERSION)` or `useAssistantSupports(MIN_VERSION)`.
   Don't call the gate primitives inline at the use site — the named
   wrapper keeps the gate greppable and gives the boolean a meaning.
4. For a write path, expose an async `resolveSupportsX()` that awaits
   `whenAssistantVersionKnown()` first.
5. Add a colocated `<feature>.test.ts`.

Keep the old code path until the gate is removed — the gate _is_ the
contract that says it still has callers.

### Choosing `MIN_VERSION`

The comparison is `>=`, so `MIN_VERSION` must name the **first version that
carries the feature**. Both directions of error cost something, and they are
not symmetric:

- **Too low** and an assistant without the feature reads as supported. Loud
  if the missing route 404s; silent and worse if the assistant ignores an
  unknown field or parameter and answers `200` with the wrong shape.
- **Too high** and the feature stays dark for people who do have it, with
  nothing to notice. This is the more common mistake, because the number
  is usually guessed before the release it names exists.

**Prefer a dev floor to a predicted release number.** Set `MIN_VERSION` to
the dev version of the commit that landed the assistant-side change:

```
<base>-dev.<YYYYMMDDHHMM UTC of that commit>.<short sha>
```

That is the exact string `dev-release.yaml` stamps
(`${BASE_VERSION}-dev.$(date -u +%Y%m%d%H%M).${SHORT_SHA}`), and it buys two
things a release number cannot:

- **Nothing has to be predicted.** `versionSupports` compares base versions
  first, so every later release satisfies the floor no matter what it is
  numbered. Guessing "the next scheduled cut" is what
  [`c7e2823`](https://github.com/vellum-ai/vellum-assistant/commit/c7e2823)
  had to fix for the group-icons gate, and a hotfix branching off the latest
  release tag can claim the guessed number without carrying the feature.
- **Dev builds light up.** Dev pre-releases compare AHEAD of the stable
  release with the same base, so anyone running a build cut from `main` after
  that commit gets the new path. Naming an unreleased number instead leaves
  dogfooders on the old path until the cut lands, which is exactly when you
  most want the new one exercised.

**Land the assistant side first when the gate targets a route from the same effort.** A dev floor can only name a build that carries the route, and a build is stamped when its run computes the version, so a floor set before the route is on `main` names a minute that routeless builds also pass. Split the work: the route merges, the first dev-release run on `main` that carries it names the floor, then the gate merges.

Use the commit's timestamp, not `dev.0`. If the assistant-side change landed
after the current version was tagged, dev builds from earlier in the same
window do **not** carry it, and `dev.0` would wrongly light up for them.

A plain release number is still right when the assistant-side change shipped
in a release that already exists. Then it is a fact, not a prediction, and
naming it reads better than a dev string.

Note the self-hosted caveat from [When a gate is
unnecessary](#when-a-gate-is-unnecessary): a same-source setup that runs
unreleased code while reporting the last released `package.json` version
reads as unsupported under any future-versioned floor, dev or not.

## When a gate is unnecessary

A new-endpoint feature may ship **without** a version gate when all of
these hold:

- it is a **read-only query** (no write whose legacy fallback could
  mutate state a newer assistant ignores),
- an older assistant's **404 degrades to exactly the feature-off
  state** — the UI renders identically to "feature absent," with no
  error surfaced to the user. Because React Query keeps the
  last-successful data on error, a read that can succeed before a
  later 404 (e.g. a rollback to a version without the route) must
  **map the 404 to the feature-off value in its `queryFn`** rather
  than let it throw, or the stale success is stranded, and
- the request stays quiet under failure: the app QueryClient **never
  retries 4xx** (see `providers.tsx`), and the query disables refetch
  triggers that would re-issue the failing request (e.g.
  `refetchOnWindowFocus: false` when changes only arrive via
  `sync_changed` invalidations).

The cost of gatelessness is a single, unretried 404 per trigger from
assistants that predate the endpoint. The benefit is that same-source
self-hosted setups — where the daemon runs unreleased code but reports
the last released `package.json` version, so every future-versioned
gate reads as "unsupported" — get the feature without debug overrides.
The workspace-theme query (`useWorkspaceTheme`) is the reference
example. Writes, and reads whose fallback diverges from feature-off,
still gate.

### Optional camera-frame read marker

The optional `cameraFrame: true` field on history rows and `user_message_echo`
events needs no version gate. Assistants without the field keep the ordinary
message presentation. The web maps the field when present and never infers it
from message text.

Older web bundles compile a strict echo schema, so they drop marked echoes as
unknown events. Standalone frames are persisted before the unchanged following
`sync_changed` messages invalidation, which carries no `originClientId` and
therefore bypasses self-echo suppression. The message-lifecycle subscription
refetches history and reseeds the row and attachment as an ordinary message;
grouping requires the new bundle. This recovery is covered by
`use-message-lifecycle-camera-frame-compat.test.tsx`.

### Optional mode-session presentation metadata

The optional `modeSession`, `modeSessionActivity`, and response-level
`modeSessions` fields need no version gate. Assistants without them keep the
ordinary flat transcript. The web groups only rows with valid canonical
membership and a same-conversation descriptor. It never infers membership from
message text, tool names, or timing. The assistant-scoped `session-groups` flag
controls both tracking and presentation. When it is disabled, optional cached
metadata remains compatible while the web renders the ordinary flat transcript
and skips session-specific refresh and presentation work.

### Last-activity order on the whole-history read

List responses carry `orderedBy: "lastActivity"`: rows are ordered by the
later of their last message and the time they were marked done. The All
chats page windows the whole-history read
(`conversationType=all&archiveStatus=all`), and that window is only correct when the server pages
in the same order the client merges in. An assistant that omits the field
pages by message recency, so a chat marked done today can sit on any later
page. The first-page fetch throws `MessageOrderedHistoryError` for that
answer, `useAllChatsData` reads it as a refusal exactly like the 400 from an
assistant that predates the combined read, and the page falls back to the
drained buckets it orders itself. No gate: the response says which order it
is in.

### Unknown managed-key state on platform status

`GET /v1/assistants/{id}/platform/status` reports `hasAssistantApiKey: null`
when the daemon could not read its credential store. Daemons from before that
change report `false` there, the same value as a readable store with no key.
The web already maps an absent field to `null`, and the bootstrap in
`lib/local-platform-identity.ts` treats `null` as unknown: it fails the attempt
and retries rather than asking the platform to rotate a key it may not be able
to store. No gate: on an older daemon the same condition reads as `false`, and
the bootstrap behaves exactly as it did before the field could be `null`, so
there is no fallback that diverges from the old behavior and nothing to switch
on a version.

## Related compatibility seams (outside the registry)

A few backwards-compat concerns don't fit the version-gate shape and live
with the code they protect:

- **SSE event parsing** — `src/lib/streaming/event-parser.ts` accepts both
  the enveloped event shape of 0.8.5+
  (`{ id, conversationId, seq, emittedAt, message }`) and the flat legacy
  shape (`{ type, … }`), wrapping the legacy form in a synthetic envelope
  so downstream callers never see the difference.
- **Message normalization** — `src/domains/chat/api/messages.ts`
  reconstructs the unified `contentBlocks` discriminated union from the
  pre-0.8.8 positional arrays (`textSegments`, `thinkingSegments`,
  `toolCalls`, `surfaces`, `attachments`, `contentOrder`) when an assistant
  omits `contentBlocks`, so the renderer only ever deals with one shape.
- **Cold-boot landing's one-row read**:
  `src/domains/chat/utils/landing-conversation.ts` asks
  `GET /v1/conversations?foregroundOnly=true&limit=1` for the newest
  conversation the user can open. An assistant that predates the parameter
  ignores it and answers 200 with the newest row of the unfiltered listing,
  the "silent superset" that normally forces a version gate. Here the client
  can tell: it asked for a foreground row, so a returned row that fails
  `isStoredConversationSelectable` proves the filter was not applied, and the
  landing falls back to paging the unfiltered list itself. A gate would also
  be read before the identity fetch hydrates the version on most cold boots
  and send them all down the paged path. The paged fallback is the legacy
  branch: delete it once no supported assistant predates the parameter.
- **Pending-question reconcile**:
  `src/domains/chat/pending-question.ts` decides whether the ask_question card
  should be raised or retired from the `pendingQuestion` key on
  `GET /v1/pending-interactions`. An assistant that carries the key reports
  either the outstanding prompt or `null`; one that predates it omits the key
  entirely, and `undefined` is read as "no opinion" so the legacy restore (the
  `pendingQuestion` marker stamped on a history tool call) keeps the card. The
  distinction has to survive: reading a missing key as "nothing outstanding"
  would retire live prompts against every older assistant. A version gate is
  the wrong instrument here for the same reason as the landing read above, and
  because the reconcile runs on the first committed snapshot, which is usually
  before the identity fetch hydrates a version to compare. Delete the marker
  branch (and `extractWirePendingQuestion` with it) once no supported assistant
  predates the key.
- **Workspace listing reach**:
  `src/domains/workspace/use-workspace-tree-listings.ts` asks
  `GET /v1/workspace/tree?recursive=true` for the whole workspace so search
  reaches every folder. An assistant that predates the parameter ignores it
  and answers 200 with one level, the silent superset again, and here too the
  client can tell: an assistant with the parameter always answers with
  `truncated`, so an answer without it is a one-level listing and the tree
  falls back to filtering open folders, fetched one at a time as before. A
  version gate would read unsupported before identity hydrates and on
  same-source self-hosted builds, for a read whose fallback is the older
  behavior anyway. Delete the open-folder branch (and the "Searching open
  folders" copy) once no supported assistant predates the parameter.
- **Electron / Capacitor bridge** — `src/runtime/is-electron.ts` declares
  `window.vellum` with **optional capability groups** (`helper?`,
  `featureFlags?`, `diagnostics?`, …). Consumers guard on presence
  (`window.vellum?.helper?.hotkey?.fnPushToTalk()`), so a newer renderer
  running against an older native shell no-ops instead of crashing. This
  is capability detection rather than version comparison.
- **localStorage migrations** — `src/utils/storage-migration.ts` performs
  one-time, idempotent key renames (legacy keys → the `vellum:` / `device:`
  namespaces). Run at startup before any store reads localStorage. This is
  client-internal versioning, not assistant compatibility.

## Testing against an old (or new) assistant

You don't need multiple assistant installs. The impersonation flag
overrides the version every gate sees:

```js
// In the browser console (debug builds expose window._vellumDebug.flags):
impersonateVersion("0.8.6"); // pretend the assistant is 0.8.6, then reload
impersonateVersion(null); // clear the override, then reload
impersonateVersion(); // log the current override, no reload
```

It persists to `localStorage` (`vellum:debug:impersonateAssistantVersion`)
and reloads the page so the whole app — version-derived constants, SSE
handlers, every gate — sees one consistent version. The identity store's
`setIdentity` consults the override and substitutes it, so individual gates
never need to know the flag exists.

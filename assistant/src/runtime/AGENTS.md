# Runtime

## Sending

- A user Stop keeps the conversation queue.
- The interrupt handover runs after the 202 is sent. Every failure path in it must fall back to the queue, and a refused fallback must be reported to the sender as an event.

## Channel retry and recovery

- Any protection or normalization added to live channel ingress must also run in `channel-retry-sweep.ts`, or a replayed message loses it (including the untrusted-content fence).
- A channel turn that loses to a busy conversation uses `deferRetryUntilIdle`, never `recordProcessingFailure`, which silently drops it.
- Any path that finishes a channel turn without delivering a reply must settle its `deliveryStatus`. Recovery treats a leftover `pending` as a reply still owed and may post it.

## Channel features

- Anything interactive on a channel extends the pipeline in [docs/guardian-request-flow.md](../../docs/guardian-request-flow.md). No per-feature watchers, callback schemes, or inbound intercepts.
- New per-row channel facts go in `providerMeta`, not `slackMeta` or a new metadata key.

## GET handlers

GET handlers have no side effects: no job enqueues, database or config writes. The one exception is refreshing a generated-content cache, when the handler returns cached or fallback copy immediately and the refresh is single-flight and TTL-bounded (home feed, conversation starters).

## Streams and host access

- An SSE route that sheds slow subscribers must log and send a Sentry capture at every shed site.
- Screen observation outside an agent turn goes through `observeHostScreen`, which only reaches the initiating actor's own clients.
- Before changing browser backend selection, read [docs/browser-use-architecture-phase2.md](../../docs/browser-use-architecture-phase2.md).

# Web App — Event Bus

How cross-domain push signals (SSE, app lifecycle, network reachability)
flow through `clients/web/`. One bus instance per tab, one SSE connection
per tab, typed events, synchronous delivery.

See also [`clients/web/AGENTS.md`](../AGENTS.md), the umbrella
[`CONVENTIONS.md`](./CONVENTIONS.md), and
[`STATE_MANAGEMENT.md`](./STATE_MANAGEMENT.md).

---

## Why a bus

The daemon serves SSE on `GET /v1/events` and identifies clients via a
stable per-browser `clientId` header. Each `clientId` may have at most
one active subscription — a second subscribe from the same id replaces
the first. A single bus owner is therefore the only correct way to
have multiple parts of the UI observe daemon events from the same tab.

## Where it lives

The bus is a plain pub/sub module. Handlers fire synchronously from
`publish()` and never through reactive state: an event held in a store
field reaches React once per commit, so a burst written inside one
batched commit would surface only its last event and lose the rest.
Every published event reaches every handler. The handler `Map` lives in
module scope, not in any Zustand store: consumers never read it, only
register handlers into it and dispatch through it.

### SSE envelope delivery

Losing no event is a delivery guarantee. It is not a promise of one
React commit per event, and `sse.event` is where the difference matters.
The stream transport hands envelopes over one per microtask (its
`for await` read loop), and React flushes a synchronous commit in the
microtask after a store write. Published straight from that callback, a
network chunk or a reconnect replay of N envelopes is N full commits
back to back inside one task. That saturates a slower renderer for the
length of a reply, and it is how the app reached
`Maximum update depth exceeded`: React counts a commit toward its
nested-update limit when it finishes with an update still pending, any
effect that sets state leaves one pending until the task ends, and the
store write after the fiftieth such commit throws.

`sse-service.ts` therefore queues envelopes and drains the queue from a
single `MessageChannel` task, publishing each in arrival order, so React
batches everything the run writes into one commit. The rules the queue
keeps:

- **Order.** The queue is flushed synchronously before `sse.opened` and
  `sse.closed` are published and on every teardown path (hidden grace,
  power, reachability, anchor, debug, detach), so no lifecycle signal
  overtakes an envelope received before it.
- **Nothing dropped by a teardown.** A flushed envelope is dispatched
  exactly as if it had been published on arrival. Only an envelope that
  arrives after detach is discarded; its `seq` never advanced the
  reconnect cursor, and the next attach starts cold.
- **A task, and not a timer or a frame.** Browsers throttle timers in a
  background tab and stop animation frames, and the stream stays open
  while desktop tabs remain alive to deliver notifications.

- **A drain survives its own failure.** The queue is consumed as it is
  published, so if a throw ever escapes `publish`, only the envelope being
  published is lost and the rest drain on the next task.

A subscriber may rely on seeing every envelope in order. It may not rely
on React having committed between two envelopes.

### Handler errors

`publish` catches each handler's throw so one failing subscriber cannot
block the ones after it, and reports it through `captureError`
(`context: "event_bus.handler"`, tagged `bus_event` with the event name).
A handler that throws has skipped the rest of its work for that event,
and most subscribers have no catch of their own, so the report is the
only trace.

## Event protocol

**Command-URL provenance.** A custom URL scheme carries no caller identity: any installed app or web page can open `vellum-assistant://voice?prompt=…`. So deep-linked text is untrusted by default and only ever _staged_ for the user to send. The one exception is proven: the iOS shell adds a `src=intent` query item inside `AppDelegate.deliverCommandURL(_:)`, which only in-process App Intents call, and strips that item from every URL arriving through `application(_:open:)` or `launchOptions[.url]`, the complete external entry surface (`clients/ios/App/App/CommandURLProvenance.swift`). By the time a URL reaches Capacitor's `appUrlOpen` the marker is present exactly when an intent produced it. `parseStartVoiceDeepLink` / `parseOpenThreadDeepLink` read it into `provenance` only when the caller passes `{ acceptProvenance: true }`, and `capacitor-deep-links.ts` passes that only on iOS: Android registers the same scheme (auth callback host) and strips nothing, so it must never be trusted there even if a future intent-filter widens what it accepts. LUM-3281. The read is on the raw `&`-split query, an item byte-equal to `src=intent`, never `URLSearchParams`: the shell (Foundation) and this parser (WHATWG) disagree about percent-decoding item names, so the raw item is the one spelling both see identically (ATL-1293). The shell strips that item and its percent-decoded spellings, so what the web side honors is a strict subset of what the shell strips.

## Publishing

Publishing is reserved for the bus's owner files (`sseService`,
`runtime/event-sources/*`) and the narrow surfaces that need to ask
the bus to do something — today `reachability.retry-requested` and
the notification-tap `deeplink.openThread` publishers
(`hooks/use-notification-tap-navigation.ts`,
`runtime/push-registration.ts`), and both
`assistant.unreachable` and `gateway.guardian-repair-required` from
`lib/api-interceptors.ts`, whose response interceptors observe transport
and auth conditions only the UI can act on and have no other route to
it. Don't add new producers without a documented reason.

## Adding a new event

1. Add the name + payload type to `BusEventMap` in
   `lib/event-bus.ts`. Keep the JSDoc on the field — it's how
   consumers learn when the event fires.
2. Add the producer. SSE-derived events go in `assistant/sse-service.ts`
   (the non-React owner of the bus's SSE connection). Host-environment
   signals (DOM, Capacitor, Electron) go in a new file under
   `runtime/event-sources/` — see "Adding a new signal source" below.
3. Add subscribers where needed via `useBusSubscription` (React) or
   `import { subscribe }` (stores / services / non-React).
4. Test the producer (publish round-trip in `event-bus.test.ts` or a
   colocated unit test) and at least one consumer.

## Adding a new signal source

A _signal source_ is the bridge between a host-environment event
(DOM visibility, `window.online`, Capacitor `appStateChange`, Electron
`powerMonitor`, deep links) and the bus. Each one lives in its own
file under `runtime/event-sources/`. The shape is intentionally
narrow:

Rules:

1. **One source per file.** New host-environment signal → new file
   in `runtime/event-sources/`. Don't add another `if` branch to
   `useEventBusInit`'s lifecycle effect.
2. **No `bus` parameter.** Sources call `publish` directly from
   `@/lib/event-bus`. Tests spy on `eventBus.publish` via
   `spyOn(eventBus, "publish")` after `import * as eventBus from "@/lib/event-bus"`.
   The lifecycle pair is the one exception: the DOM-visibility,
   Capacitor app-state, and Electron window-attention sources call
   `publishLifecycleEdge` instead, so the edge they observe reaches the
   bus once.
3. **No-op off-platform.** If the source is platform-conditioned
   (Capacitor-only, Electron-only), early-return a no-op
   unsubscribe. `useEventBusInit` calls every source unconditionally.
4. **Synchronous return.** Even lazy plugin imports (Capacitor) must
   return the unsubscribe synchronously — use an internal
   `cancelled` flag if the listener registration is async.
   See `capacitor-app-state.ts` for the pattern.
5. **Colocated unit test.** Test in isolation via
   `spyOn(eventBus, "publish")` on an `import * as eventBus from
"@/lib/event-bus"` namespace — don't reach for the integration
   test in `use-event-bus-init.test.tsx`. The integration test is
   for SSE-policy behavior, not source wiring.
6. **Wire it in.** Add a single line to `useEventBusInit`'s Effect 1:
   ```ts
   const unsubscribers = [
     publishVisibilitySource(),
     // ...
     publishMySignalSource(),
   ];
   ```

## Conventions

- **Two subscriber surfaces.** `useBusSubscription` from
  `@/hooks/use-bus-subscription` for React; `subscribe` from
  `@/lib/event-bus` for non-React (stores, services, loaders).
  Both wrap the same module-private handler registry.
- **Inline handlers are fine.** `useBusSubscription` stabilises the
  handler ref internally, so passing an arrow function does not
  re-register the subscription on every render. No `useCallback`
  ceremony required.
- **Subscribe at the right scope.** Bus subscribers belong in the
  layer that owns the resulting side-effect: the hook that mutates a
  query cache, the store whose state needs to refresh, the component
  whose visual state depends on it. Don't subscribe inside deeply
  nested presentational components.
- **Filter inside the handler.** `bus.sse.event` is unfiltered;
  consumers narrow on `payload.type` and (for conversation-scoped
  consumers) on `payload.conversationId`. The bus delivers every
  event the SSE connection sees.
- **Skip resume signals you don't care about.** `app.resume` fires for
  visibility, app foregrounding, AND network online. A handler that
  only cares about real foregrounding can early-return when
  `signal === "online"` (see `use-home-feed-query.ts`).
- **One resume per foreground, plus a separate `"online"`.** A handler
  does not have to collapse the iOS `"visibility"` + `"app_state"`
  double-fire itself: `lifecycle-edge.ts` publishes that pair once, and
  which of the two labels survives depends on which source the OS
  reached first, so treat them as interchangeable. The `"online"`
  caveat above still stands, because a reachability flip is published
  independently and can land right next to a foreground.

## Common patterns

### Event-driven cache refresh via `fetchQuery`

When a bus event signals that server data changed but doesn't carry the
new data inline, use `queryClient.fetchQuery` with the generated
query-options factory to fetch and cache the fresh state. This is the
TanStack Query pattern for [programmatic (non-rendering) data
fetching](https://tanstack.com/query/latest/docs/reference/QueryClient#queryclientfetchquery)
— the hook equivalent (`useXxxQuery`) cannot be called inside event
handlers because of the
[Rules of Hooks](https://react.dev/reference/rules/rules-of-hooks).

```ts
import { conversationsByIdGetOptions } from "@/generated/daemon/@tanstack/react-query.gen";

useBusSubscription("sse.event", (envelope) => {
  if (envelope.message.type !== "sync_changed") return;
  // fetchQuery deduplicates concurrent calls for the same query key.
  void queryClient.fetchQuery({
    ...conversationsByIdGetOptions({ path: { assistant_id: id, id: convId } }),
    retry: false, // next sync_changed event is a natural retry
  });
});
```

See [`STATE_MANAGEMENT.md` — Event-driven cache
updates](./STATE_MANAGEMENT.md#event-driven-cache-updates) for the
full decision table on hooks vs `fetchQuery`.

## Don't do this

- **Don't call `sseService.attach()` outside `hooks/use-event-bus-init.ts`.** Every other consumer subscribes to `bus.sse.event`. A second SSE handle from the same `clientId` will evict the first on the daemon.
- **Don't register `document.addEventListener("visibilitychange", ...)`** in a component or store for data-refresh purposes. The bus's `app.resume` signal and TQ's `focusManager` (configured in `lib/query-focus-manager.ts`) handle it. The only legitimate `visibilitychange` registration in the app is `runtime/event-sources/dom-visibility.ts`.
- **Don't manually `invalidateQueries` inside an `app.resume` handler** for generic cache refresh. TQ's `focusManager` already re-fetches stale queries automatically. Only subscribe to `app.resume` for domain-specific side effects (e.g. computing `timeAwaySeconds`).
- **Don't register `window.online` / `window.offline` listeners** in a component or store. Subscribe to `bus.app.online` / `bus.app.offline`.
- **Don't add polling intervals to discover state the daemon could push.** If the daemon already knows when something resolves, emit a typed event over `/v1/events` and subscribe to it via the bus.
- **Don't reach for the handler registry directly.** The bus exports `publish` / `subscribe` / `__resetForTesting`. The internal `Map` is module-private — there's no reactive surface to subscribe to (and that's the point; see [STATE_MANAGEMENT.md](./STATE_MANAGEMENT.md#when-zustand-does-not-apply-stateless-registries)).

## Testing

`__resetForTesting()` is exported from `lib/event-bus.ts` for use in
`beforeEach` / `afterEach`. Don't import it from production code.

## Open-tab browser notifications

Desktop browser tabs retain the existing assistant SSE connection while hidden.
Native mobile retains its grace teardown and resume recovery; Electron retains
its main-process attention bridge. All other `app.hidden` consumers still pause
foreground work, and hidden or blurred browsers report conversation presence as
away. A long background still triggers connection recovery on resume.

Imperative browser directives (`open_url`, `open_conversation`,
`navigate_settings`, and `open_panel`) require a visible, focused tab through
`runtime/window-attention.ts`'s `canHandleForegroundDirective()`. Unattended tabs
ignore these directives without replaying them on focus or acknowledging panels;
notification delivery and state synchronization continue through SSE. Capacitor
and Electron retain their native handoff behavior regardless of browser focus.

Each browser page publishes its attended account/assistant/conversation scope
before notification intents arrive. Other tabs check that shared attention at
delivery time, so a hidden tab stays quiet even if it receives the intent first.
The existing attention and lifecycle bus signals refresh or clear the lease;
route, conversation, identity changes, and unmount also clear it. Attended pages
renew their lease every five seconds and abandoned leases expire after fifteen
seconds. Suppression acknowledges a handled intent and records no accepted post.

Settings exposes an explicit browser notification permission action. Notification
arrival never opens a browser permission prompt. Browser delivery uses the
captured account/connection and assistant identity with the signal correlation ID
(or delivery ID) for an IndexedDB transaction. A bounded receipt ledger retains
only accepted posts for ten minutes, with a maximum of 128 receipts. The
transaction checks session ownership and conversation attention before posting,
then commits the receipt. This keeps ownership atomic across browser processes,
where a localStorage write can remain invisible after a Web Lock is released.
Browser chimes use a separate bounded ownership ledger so prompt, denied, and
unsupported notification permission produce at most one fallback sound across
tabs. A sound claim does not create an accepted-post receipt; failed delivery
remains reported as failed and another tab can retry the browser post.
Failed posts release the claim; duplicate tabs neither chime nor acknowledge a
post they did not make. Logout clears localStorage mirrors and attention leases;
IndexedDB receipts contain only scoped delivery IDs and expirations, with expired
entries pruned on the next claim. These receipts record browser API acceptance,
not proof the user saw an OS banner. If the transaction fails after posting, the
page retains its local receipt and does not repeat the OS side effect.

When IndexedDB is unavailable, localStorage mirrors, Web Locks when supported,
and a stable scoped Notification tag provide best-effort coordination. Atomic
cross-tab deduplication is unavailable in that fallback. Tabs that the browser freezes,
discards, or closes, and sleeping/offline devices, cannot guarantee live delivery.
Closed-tab Web Push requires a separate service worker and server delivery path.

# Telemetry

- Never hand-edit `telemetry-wire.generated.ts`. If a drift guard in `types.ts` goes red, fix the daemon type to match the wire, not the guard.
- Do not emit an event type the platform does not already accept. The server returns success and discards it, so every event is lost.
- The `memory_tier` check name and its `off`/`v1`/`v2`/`v3` bucket strings are frozen. Platform dashboards key on them and go empty silently if they change.

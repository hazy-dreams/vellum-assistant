# Approvals and Guardian Rules

Read [docs/guardian-request-flow.md](../../docs/guardian-request-flow.md) before changing how decisions are made or cards are delivered.

- If a rich approval prompt can't be delivered, send plain text with reply instructions. Never auto-deny.
- An assistant has exactly one guardian, permanently. Don't add guardian-keyed maps or per-guardian routing.
- A live connection doesn't prove the guardian is on it: `/v1/events` admits other actors. Set `requireGuardian` on guardian-only routes and `targetActorPrincipalId` on guardian-only events.
- Verification codes work only for the identity the outbound session expects. Keep that check on any new path that consumes one.
- Untrusted actors never directly get host tools, side-effect tools, verification endpoints, the guardian's memory, or guardian-era history and summaries. Gate new paths with `resolveCapabilities()`.

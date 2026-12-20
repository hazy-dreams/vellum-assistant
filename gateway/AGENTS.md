# Gateway: Agent Instructions

## Public ingress

- Every internet-facing route, webhook, OAuth callback, or listener goes through the gateway. Never add one to the daemon, which must stay unreachable from the public internet.
- Derive every advertised URL (callbacks, webhook registration) from the public ingress URL setting. Never hardcode a host or port.
- Read unauthenticated request bodies with `readLimitedBody()` / `readLimitedBodyBytes()`, never `req.text()` / `req.json()` / `req.formData()`. A Content-Length check alone is bypassed by a chunked request.

### Provider Webhook Payload Validation

- Provider payloads are untrusted. Parse them with a Zod schema kept beside the normalizer (not in `packages/gateway-client`); never cast the result of `JSON.parse`.
- Be tolerant: a malformed optional field collapses to `undefined`, only identity and dedup fields are required, and one bad message is dropped or acknowledged without failing its batch.
- Exception: where a field's absence grants something, a malformed value must fail closed. A missing Discord `guild_id` means "DM", so it parses to a sentinel, never `undefined`.
- `receivedAt` is the gateway's clock, never a provider timestamp.
- Keep the original payload on the event as `raw`. The email family carries its canonical `VellumEmailPayload` there instead.

### Gateway-Only API Consumption

- If a client, the CLI, or a skill needs an endpoint the gateway lacks, add the gateway route first. Never work around it by calling the daemon port.
- Skills: call third-party APIs that need a stored credential through `bash` with `network_mode: "proxied"` and `credential_ids`, never by handling the token. Use `$INTERNAL_GATEWAY_BASE_URL` only for control-plane writes with no CLI command, and `assistant config get ingress.publicBaseUrl` for public URLs.

### Control-plane routes

- Contact routes are flat only, with no assistant-scoped copy.

### Secrets

- `backup.key` and everything else in `GATEWAY_SECURITY_DIR` is never exposed to the daemon or the workspace. The gateway does all backup encryption and decryption, so a prompt-injected assistant cannot reach the key.

## Channels

- Key trust and guardian decisions on `actorExternalId` only. Never fall back to `conversationExternalId`.
- Set `actorUnattributed` only on event kinds that cannot start a turn.
- Extend the shared verdict in `channels/room-admission.ts`; never copy it into a channel. Log every drop through `channels/admission-drop-log.ts`. Slack's socket filter still carries these rules inline, so change both.
- Say "conversation" for a delivery address and "actor" for a sender. Keep "thread" for provider fields.
- In text a person reads, use the provider's own UI word: Discord "server", not "guild".
- Do not add an `index.ts` that only re-exports siblings.

### Long-lived sockets

A half-open socket reports `OPEN` forever and fires no event. A channel that holds a persistent socket must:

- Prove liveness with a probe it sends itself. Inbound silence proves nothing, and `SleepWakeDetector` only covers whole-process suspension.
- Put a deadline on the handshake, which can stall without firing `open` or `close`.
- Recover on a timer without waiting for a close event.
- Derive thresholds from measurements and record the derivation beside the constant.

## Trust and admission

- Admission (who gets in) and capabilities (what they may do) are separate axes. The gateway classifies the actor and never computes capabilities.
- The gateway enforces only `no_one`, before forwarding and without contact lookups. The runtime enforces every other floor. `risk/trust-verdict-resolver.ts` is the only trust classifier.
- To hide a channel from the UI, use the hidden set. The exempt set switches its admission check off.
- Channel-permission cells stop at trust class. Do not add per-contact cells.
- If a channel-permission lookup fails during the pre-prompt refresh, keep the prompt. Never fall through to a global threshold that may be looser.
- In the daemon, gate on a named capability from `resolveCapabilities()`, composed with runtime context where needed. Raw trust-class checks are for identity and admission flow only. Never store capabilities or send them on the wire.
- The CLI write for a contact's risk ceiling is `gateway contacts set-risk-threshold`. Do not add it to `assistant contacts` or to a `vellum` command.

## Guardian requests

- The gateway owns request state; the daemon only relays and runs side effects.
- The gateway must not expire `tool_approval` or `pending_question` requests on its own restart. They die with the daemon's memory, so the daemon expires them at boot.
- For other kinds, run the card withdrawal and requester notice before confirming the expiry, so a crash leaves the request listed for retry.

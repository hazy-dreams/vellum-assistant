# Internal Reference

Detailed reference documentation for the Vellum Assistant platform. For an overview and quick start, see the [README](../README.md).

## Table of Contents

- [**Security & Permissions**](#security--permissions)
  - [Sandbox and Host Access Model](#sandbox-and-host-access-model)
  - [Credential Storage and Secret Security](#credential-storage-and-secret-security)
- [**Telephony STT Architecture**](#telephony-stt-architecture)
  - [Overview](#overview)
  - [Troubleshooting Matrix](#troubleshooting-matrix)
  - [Twilio Media-Stream Troubleshooting](#twilio-media-stream-troubleshooting)
- [**Conversation STT Streaming Operator Runbook**](#conversation-stt-streaming-operator-runbook)
  - [Architecture Summary](#architecture-summary)
  - [Debugging Stream Sessions](#debugging-stream-sessions)
  - [Log Anchors](#log-anchors)
  - [Expected Event Sequences](#expected-event-sequences)
  - [Common Failure Scenarios](#common-failure-scenarios)

## Security & Permissions

### Sandbox and Host Access Model

- Default tool workspace: `$VELLUM_WORKSPACE_DIR` (persistent global sandbox filesystem).
- Sandbox-scoped tools: `file_read`, `file_write`, `file_edit`, and `bash`.
- Explicit host tools: `host_file_read`, `host_file_write`, `host_file_edit`, and `host_bash` (absolute host paths only for host file tools).
- Host/computer-use prompts: `host_*` and `computer_use_*` tools default to `ask` unless allowlisted/denylisted in trust rules.
- Runtime override removal: CLI `--no-sandbox` is removed; the sandbox mode is always active.

#### Sandbox Backend

Sandbox tools are workspace-scoped in software: `file_read`, `file_write`, and `file_edit` validate that every resolved path (including symlinks) stays inside `$VELLUM_WORKSPACE_DIR`, and `bash` runs in the workspace directory with a sanitized environment (env allowlist, secret values stripped).

There is no OS-level sandbox for shell commands on a local install. OS-level isolation comes from containerized deployments (`vellum hatch --remote docker` or a remote host), where the whole assistant runs inside a container boundary.

**Approval policy:**

Because local shell commands are not OS-confined, gating is done by the approval policy: commands are risk-classified by the gateway and auto-allowed only up to the conversation's auto-approve threshold, with workspace path checks applied to allowlisted commands on non-containerized installs.

### Credential Storage and Secret Security

#### Debugging Proxied 401 Errors

If a proxied command receives a 401 or 403 despite having the correct credential stored:

1. **Check the credential reference**: Run `assistant credentials list` and verify the credential ID or `service/field` matches what you're passing to `credential_ids`.
2. **Check host pattern matching**: The credential's `hostPattern` must match the target host. A wildcard pattern `*.example.com` matches `api.example.com` and the bare domain `example.com`. An exact pattern `api.example.com` only matches that specific host.
3. **Check for ambiguity**: If two credentials match the same host with equal specificity, injection is blocked. Use `assistant credentials list` to check for overlapping patterns.
4. **Check the header template**: Ensure the credential has an `injectionTemplate` with `injectionType: "header"` and the correct `headerName` (e.g., `Authorization`) and `valuePrefix` (e.g., `Bearer `).
5. **Enable debug logging**: Set `LOG_LEVEL=debug` to see decision traces from the policy engine and rewrite callback, including which patterns matched and which credential was selected.

### Auto-Approve Threshold and Trust Rules

#### Skill source mutation protection

When `file_write`, `file_edit`, `host_file_write`, or `host_file_edit` targets a path inside a skill directory (managed, bundled, workspace, or extra), the operation is escalated to **high risk**. This prevents the agent from modifying skill code — which could alter its own capabilities — without explicit user consent. Note that mutations via `bash` are not covered by this escalation.

---

## Telephony STT Architecture

Telephony speech-to-text is driven by the unified `services.stt.provider` configuration. Every call connects over Twilio Media Streams: the voice webhook emits `<Connect><Stream>` TwiML, and the daemon transcribes the raw mu-law audio itself.

### Overview

The media-stream STT session (`assistant/src/calls/media-stream-stt-session.ts`) selects a transcription mode once per call:

- **Streaming** (default) — when `calls.voice.telephonyStreaming` is enabled and the configured provider resolves a streaming transcriber (`resolveStreamingTranscriber()`), inbound audio is decoded (mu-law → PCM16, resampled 8 kHz → 16 kHz) and fed to the provider's realtime adapter. Replies trigger only on utterance-boundary finals; barge-in fires from local energy VAD, never from transcriber partials.

- **Batch fallback** — otherwise turns are segmented with the energy-based `MediaTurnDetector` and each completed turn is transcribed via the provider's batch API.

A credential preflight (`resolveTelephonyCredentialReadiness()` in `assistant/src/calls/telephony-credential-preflight.ts`) gates every call: it requires a credentialed, telephony-capable STT provider and a media-stream-playable TTS provider. Inbound calls that fail the preflight receive `<Say>` setup-required copy plus `<Hangup/>`; outbound placement fails before dialing via `preflightVoiceIngress()`.

### Troubleshooting Matrix

| Symptom                                                 | Check                                                                                                                | Where to Look                                                                          |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Inbound call answers with "setup required" and hangs up | STT or TTS credentials missing — the credential preflight failed                                                     | `telephony_credential_preflight_failed` call event with the `missing` provider details |
| Outbound call fails before dialing                      | Same preflight; the tool error names the missing provider credential                                                 | Calling tool result / `preflightVoiceIngress()` failure message                        |
| Call connects, TTS works, but STT silent                | Verify the configured STT provider's API key; check the media-stream server is reachable via gateway                 | `media-stream-stt-session` logs                                                        |
| Media-stream WebSocket fails to connect                 | Verify gateway `/webhooks/twilio/media-stream` route is deployed and reachable                                       | `[gateway] media-stream WebSocket proxy connected`                                     |
| Audio heard but transcription garbled                   | Check audio transcode pipeline (`media-stream-audio-transcode.ts`); verify sample rate matches provider expectations | `[media-stream-stt-session] transcription result`                                      |

### Twilio Media-Stream Troubleshooting

This section covers debugging media-stream calls. The media-stream path handles raw audio ingestion, speech-aware turn segmentation, and daemon-side transcription.

#### Key Log Markers

Search daemon logs for the `media-stream-server` and `media-stt-session` logger categories. Each log entry includes `callSessionId` for correlation.

| Log message                                               | Logger                | Meaning                                                                                                                       |
| --------------------------------------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `Media stream session started`                            | `media-stream-server` | Stream `start` event received; controller created                                                                             |
| `Media-stream barge-in accepted — cleared outbound audio` | `media-stream-server` | Caller spoke while assistant was speaking; turn interrupted                                                                   |
| `Media-stream barge-in ignored — assistant not speaking`  | `media-stream-server` | Inbound audio arrived but assistant was idle/processing; no interrupt                                                         |
| `Media stream stop event received`                        | `media-stream-server` | Twilio sent `stop`; call is ending                                                                                            |
| `Media stream transport closed — session diagnostics`     | `media-stream-server` | WebSocket closed; includes `turnStarts`, `transcriptFinalsProduced`, `bargeInAccepted`, `bargeInIgnored`, `terminationReason` |
| `Media stream call session destroyed`                     | `media-stream-server` | Full teardown; includes session-lifetime diagnostic counters                                                                  |
| `Media stream STT session started`                        | `media-stt-session`   | STT session initialized with stream metadata                                                                                  |
| `Barge-in ignored — assistant not speaking`               | `call-controller`     | Controller received barge-in but was idle or processing                                                                       |
| `Barge-in accepted — interrupting assistant speech`       | `call-controller`     | Controller was speaking and accepted the interrupt                                                                            |

#### Failure Class Mapping

| Symptom                                  | Likely failure class                                                                                      | Diagnostic steps                                                                                                                                                                                                |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Connected but no reply**               | False barge-in abort: initial inbound audio interrupted the first turn before the assistant could respond | Check logs for `barge-in accepted` immediately after `session started`. If present, the gating fix is not active. Verify `handleBargeIn` (not `handleInterrupt`) is called from `handleSpeechStart`.            |
| **Connected but no reply (no barge-in)** | Handshake/setup failure: `start` event never arrived or setup policy denied the call                      | Check for `Media stream session started` log. If absent, verify gateway WebSocket proxy is forwarding to the daemon. Check for `setup denied` events.                                                           |
| **Call active but no transcript**        | Turn segmentation not detecting speech-bearing chunks                                                     | Check `turnStarts` and `transcriptFinalsProduced` in the session diagnostics log. If `turnStarts=0`, the speech-aware detector is not receiving speech-bearing chunks. Verify audio encoding and energy levels. |
| **Transcript only at hangup**            | Turn boundaries not detected mid-call; only `forceEnd` at stream stop produced a transcript               | Check `transcriptFinalsProduced` — if it equals 1 and the call was long, speech-to-silence transitions are not being detected. Verify `detectSpeechActivity` thresholds match the audio characteristics.        |
| **Immediate abort after connect**        | Controller destroyed before first turn completes                                                          | Check for `Media stream call session destroyed` appearing within 1-2 seconds of `session started`. Cross-reference with `terminationReason` in transport-close diagnostics.                                     |
| **Repeated bogus transcriptions**        | Silent/noise frames classified as speech                                                                  | Check `turnStarts` — if much higher than expected, the speech energy threshold is too low. Tune `SPEECH_ENERGY_THRESHOLD` in `media-stream-stt-session.ts`.                                                     |

#### Session Diagnostic Fields

The `Media stream transport closed — session diagnostics` and `Media stream call session destroyed` log entries include:

- **`turnStarts`** — Number of turn-start transitions detected by the turn detector.
- **`transcriptFinalsProduced`** — Number of non-empty transcripts delivered to the controller.
- **`bargeInAccepted`** — Interrupts that fired (assistant was speaking).
- **`bargeInIgnored`** — Interrupts that were suppressed (assistant idle/processing).
- **`terminationReason`** — `normal_stop` (clean close code 1000) or `premature_abort` (abnormal close).

---

## Conversation STT Streaming Operator Runbook

This runbook covers debugging and validating real-time STT streaming for conversation chat message capture on macOS and iOS. The streaming path uses a WebSocket session from the native client through the gateway to the daemon, where a provider-specific streaming adapter transcribes audio in real time.

### Architecture Summary

**Provider support matrix** (derived from the catalog in `src/providers/speech-to-text/provider-catalog.ts`, which is the source of truth):

| Provider         | `conversationStreamingMode` | Streaming adapter | Batch fallback |
| ---------------- | --------------------------- | ----------------- | -------------- |
| `deepgram`       | `realtime-ws`               | Yes               | Yes            |
| `deepgram-flux`  | `realtime-ws`               | Yes               | No             |
| `google-gemini`  | `realtime-ws`               | Yes               | Yes            |
| `openai-whisper` | `incremental-batch`         | Yes               | Yes            |
| `vellum`         | `realtime-ws`               | Yes               | Yes            |
| `xai`            | `realtime-ws`               | Yes               | Yes            |

### Debugging Stream Sessions

#### 1. Verify provider supports streaming

Check the configured STT provider in the assistant's config (`services.stt.provider`, plus `services.stt.providers.<id>.model` for providers offering more than one model family). Every provider in the matrix above supports conversation streaming. The client checks streaming availability before opening a WebSocket: if the provider's `conversationStreamingMode` is `"none"`, streaming sessions are not attempted. The `flux` model family is the one entry with no batch fallback, so a session failure there has nowhere to degrade to and file transcription fails outright. It is selected with `services.stt.providers.<id>.model: "flux"`, not as a provider id.

#### 2. Verify credentials are configured

The daemon resolves credentials via `resolveStreamingTranscriber()` in `src/providers/speech-to-text/resolve.ts`. If the API key for the configured provider is not set, the function returns `null` and the session emits an `error` event with category `provider-error` followed by `closed`.

To validate credentials without starting a session, call `resolveConversationStreamingSttCapability()` from the same module. It returns a discriminated union with `status: "supported"`, `"unsupported"`, `"unconfigured"`, or `"missing-credentials"`.

#### 3. Check gateway logs for upstream connection

The gateway proxy (`stt-stream-websocket.ts`) logs:

- **On downstream connect:** `"Opening upstream STT stream WS to runtime"` with `provider`, `mimeType`, `sampleRate` fields (token redacted).
- **On upstream open:** `"Upstream STT stream WS connected"` with `provider` field.
- **On upstream close:** `"Upstream STT stream WS closed"` with `code` and `provider` fields.
- **On upstream error:** `"Upstream STT stream WS error"` with `error` and `provider` fields.
- **On downstream close:** `"STT stream downstream WS closed"` with `code`, `reason`, `provider` fields.
- **Buffer overflow:** `"STT stream pending message buffer overflow"` -- more than 100 messages buffered before upstream connects. Downstream is closed with code 1008.

#### 4. Check daemon logs for session lifecycle

The daemon session orchestrator (`stt-stream-session.ts`, logger: `stt-stream-session`) logs:

- **Session started:** `"STT stream session started"` with `provider` field.
- **Unsupported provider:** `"Streaming transcriber unavailable for provider"` -- `resolveStreamingTranscriber()` returned `null`.
- **Start failure:** `"Failed to start STT stream session"` with `provider` and `error` fields.
- **WebSocket closed:** `"STT stream WebSocket closed"` with `provider`, `code`, `reason` fields.
- **Idle timeout:** `"STT stream session idle timeout"` with `provider` field -- no client message received within 60 seconds.
- **Session destroyed:** `"STT stream session destroyed"` -- runtime shutdown cleanup.

#### 5. Check provider-specific adapter logs

**Deepgram (`deepgram-realtime`, logger: `deepgram-realtime`):**

- `"Opening Deepgram realtime session"` -- WebSocket URL (token redacted).
- `"Deepgram realtime session opened"` -- connection established.
- `"Stopping Deepgram realtime session"` -- `CloseStream` sent.
- `"Deepgram realtime session closed normally"` -- clean close after stop.
- `"Deepgram realtime session closed unexpectedly"` with `code`, `reason` -- provider-side disconnect.
- `"Deepgram realtime WebSocket error"` -- provider WebSocket error event.
- `"Deepgram realtime backpressure: dropping audio frame"` -- outbound buffer > 1 MiB.
- `"Deepgram realtime inactivity timeout"` -- no provider message for 30 seconds.
- `"Deepgram realtime connect timeout"` -- WebSocket did not open within 10 seconds.
- `"Deepgram realtime close grace timeout"` -- provider did not close within 5 seconds after `CloseStream`.

**Google Gemini (`google-gemini-live-stream`):** Live API adapter emitting under the `google-gemini-live-stream` logger category. Key messages: `"Opening Gemini Live session"`, `"Gemini Live session opened"`, `"Stopping Gemini Live session"`, `"Gemini Live session closed normally"`, `"Gemini Live session closed unexpectedly"` with `code`/`reason`, `"Gemini Live inactivity timeout"`, `"Gemini Live connect timeout"`, `"Gemini Live close grace timeout"`. Errors are surfaced as `error` events with category `auth` (close codes 1008/4001), `rate-limit` (1013), `timeout` (inactivity), or `provider-error` (everything else).

### Log Anchors

These are the key strings to search for when triaging streaming STT issues. Search daemon logs for the `stt-stream-session` and `deepgram-realtime` logger categories.

| Log message                                      | Logger               | Meaning                                              |
| ------------------------------------------------ | -------------------- | ---------------------------------------------------- |
| `STT stream session started`                     | `stt-stream-session` | Session initialized and `ready` event sent to client |
| `STT stream session idle timeout`                | `stt-stream-session` | No client activity for 60 seconds                    |
| `STT stream WebSocket closed`                    | `stt-stream-session` | Client or transport closed the connection            |
| `Streaming transcriber unavailable for provider` | `stt-stream-session` | Provider does not support streaming                  |
| `Failed to start STT stream session`             | `stt-stream-session` | Transcriber `start()` threw (auth, network, etc.)    |
| `Opening Deepgram realtime session`              | `deepgram-realtime`  | Deepgram WebSocket connection attempt                |
| `Deepgram realtime session closed unexpectedly`  | `deepgram-realtime`  | Provider-side disconnect with non-normal code        |
| `Deepgram realtime connect timeout`              | `deepgram-realtime`  | Could not connect to Deepgram within 10 seconds      |
| `Deepgram realtime inactivity timeout`           | `deepgram-realtime`  | No data from Deepgram for 30 seconds                 |
| `Opening upstream STT stream WS to runtime`      | `stt-stream-ws`      | Gateway opening upstream connection to daemon        |
| `STT stream WS: authentication failed`           | `stt-stream-ws`      | Client edge JWT validation failed                    |
| `STT stream pending message buffer overflow`     | `stt-stream-ws`      | Gateway buffer exceeded 100 messages                 |

### Expected Event Sequences

**Successful session (Deepgram):**

```
Client -> Gateway: WSS upgrade with ?provider=deepgram&mimeType=audio/pcm&sampleRate=16000
Gateway -> Daemon: WS upgrade to /v1/stt/stream with service token
Daemon: resolveStreamingTranscriber() -> DeepgramRealtimeTranscriber
Daemon -> Deepgram: WSS to wss://api.deepgram.com/v1/listen?model=nova-2&...
Deepgram -> Daemon: WS open
Daemon -> Client: {"type":"ready","provider":"deepgram"}
Client -> Daemon: binary audio frames (16-bit PCM)
Deepgram -> Daemon: {"type":"Results","is_final":false,...}  ->  Daemon -> Client: {"type":"partial","text":"hello","seq":0}
Deepgram -> Daemon: {"type":"Results","is_final":true,...}   ->  Daemon -> Client: {"type":"final","text":"hello world","seq":1}
Client -> Daemon: {"type":"stop"}
Daemon -> Deepgram: {"type":"CloseStream"}
Deepgram -> Daemon: WS close 1000
Daemon -> Client: {"type":"closed","seq":2}
Daemon: WS close 1000
```

**Successful session (Google Gemini):**

```
Client -> Gateway: WSS upgrade with ?provider=google-gemini&mimeType=audio/pcm
Gateway -> Daemon: WS upgrade to /v1/stt/stream with service token
Daemon: resolveStreamingTranscriber() -> GoogleGeminiLiveStreamingTranscriber
Daemon -> Gemini Live API: ai.live.connect (WebSocket)
Gemini Live API -> Daemon: onopen
Daemon -> Client: {"type":"ready","provider":"google-gemini"}
Client -> Daemon: binary PCM audio frames
Daemon -> Gemini Live API: session.sendRealtimeInput({audio: ...})
Gemini Live API -> Daemon: serverContent.inputTranscription.text "hello world"
Daemon -> Client: {"type":"partial","text":"hello world","seq":0}
Gemini Live API -> Daemon: serverContent.generationComplete (or turnComplete)
Daemon -> Client: {"type":"final","text":"hello world","seq":1}
Client -> Daemon: {"type":"stop"}
Daemon -> Gemini Live API: session.sendRealtimeInput({audioStreamEnd: true})
Gemini Live API -> Daemon: WS close 1000
Daemon -> Client: {"type":"closed","seq":2}
Daemon: WS close 1000
```

**Auth failure:**

```
Client -> Gateway: WSS upgrade with invalid/expired edge JWT
Gateway: "STT stream WS: authentication failed"
Gateway -> Client: HTTP 401 Unauthorized (no WebSocket upgrade)
Client: stream failure reported (statusCode 401)
Client: Falls back to batch STT path
```

**Unsupported provider (hypothetical provider with `conversationStreamingMode: "none"`):**

```
Client: streaming availability -> false (provider has conversationStreamingMode "none")
Client: Does not open WebSocket; uses batch STT path directly
```

**Provider disconnect mid-session (Deepgram):**

```
(session in progress, audio flowing)
Deepgram -> Daemon: WS close 1008 (auth error)
Daemon: "Deepgram realtime session closed unexpectedly" code=1008
Daemon -> Client: {"type":"error","category":"auth","message":"Deepgram WebSocket closed (code=1008, ...)","seq":N}
Daemon -> Client: {"type":"closed","seq":N+1}
Client: marks stream failed / inactive
Client: Falls back to batch STT on recording stop
```

### Common Failure Scenarios

| Symptom                                | Likely cause                                                                  | Diagnosis                                                                                                        |
| -------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| No streaming session opened            | Provider has `conversationStreamingMode: "none"` or STT not configured        | Check `services.stt.provider` config; check client streaming availability                                        |
| `ready` event never received           | Gateway cannot reach daemon, or daemon failed to start transcriber            | Check gateway logs for upstream connection errors; check daemon logs for `"Failed to start STT stream session"`  |
| Auth failure (HTTP 401 before upgrade) | Expired or invalid edge JWT; no `Authorization` header or `token` query param | Check gateway `stt-stream-ws` logs for `"authentication failed"` with reason                                     |
| Partials but no final (Deepgram)       | Deepgram session closed before client sent `stop`                             | Check for `"Deepgram realtime session closed unexpectedly"` or `"inactivity timeout"`                            |
| Slow partials (OpenAI Whisper)         | Expected: incremental-batch polls every ~1 second                             | This is by design for Whisper's incremental-batch mode. Reduce poll interval only for testing via stream options |
| Partials but no final (Google Gemini)  | Gemini Live session closed before turn completed                              | Check for `"Gemini Live session closed unexpectedly"` or `"Gemini Live inactivity timeout"` in daemon logs       |
| Idle timeout after 60 seconds          | Client stopped sending audio without sending `stop` event                     | Check client-side audio pipeline; ensure `stop` event is sent on recording end                                   |
| Buffer overflow (gateway)              | Upstream daemon connection slow to establish; client sending audio too fast   | Check gateway `"STT stream pending message buffer overflow"` log; check daemon startup time                      |
| Empty final transcript                 | Audio too short, no speech detected, or provider returned empty               | Check audio format (mimeType, sampleRate); try with known-good audio                                             |

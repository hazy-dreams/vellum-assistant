# Browser Use Architecture

## Overview

macOS-originated turns choose a browser backend from a three-tier chain, so the assistant prefers the user's real Chrome session over a sandboxed Playwright instance. The top tier, the host browser proxy, has two transports, both riding the SSE event hub:

1. **Chrome Extension**: when the Vellum Chrome Extension is installed and paired, `HostBrowserProxy` publishes `host_browser_request` frames to `assistantEventHub` targeted at the extension's SSE subscription; the extension executes CDP commands through `chrome.debugger` and POSTs results to `/v1/host-browser-result`.
2. **macOS desktop bridge**: when the macOS desktop client is connected but no extension is, the same publish targets the desktop client's SSE subscription; it executes CDP commands against the local Chrome and POSTs results the same way.

When neither is available, the chain falls through to cdp-inspect (direct Chrome DevTools Protocol attach) before resorting to the local Playwright browser.

This document describes the runtime architecture, backend precedence rules, transport matrix, and the manual QA playbook for verifying correct backend selection.

## Manual QA Checklist

### Scenario 1: Extension Connected (macOS)

**Setup:**

1. Pair the browser extension (self-hosted: the extension pairs itself through `POST /v1/pair`; cloud: sign in through the platform).
2. Verify the extension's SSE subscription is registered (runtime log `subscriber registered (client)` with `interfaceId: "chrome-extension"` and `capabilities: ["host_browser"]`).

**Test:**

1. Send a message that triggers browser automation (e.g. "navigate to example.com and take a screenshot").
2. Observe the assistant drives the user's real Chrome session (visible browser activity in the user's Chrome, not a separate Playwright window).

**Expected telemetry/log signals:**

- `cdp-factory` log: `CDP factory: built candidate list` with `candidates: [{kind: "extension", ...}, {kind: "cdp-inspect", ...}, {kind: "local", ...}]`
- `cdp-factory` log: `CDP factory: candidate succeeded, backend is now sticky` with `candidateKind: "extension"`
- No `browserManager` launch log (Playwright not started).
- The extension's SSE stream receives `host_browser_request` frames; results arrive as `POST /v1/host-browser-result`.

### Scenario 1b: macOS Host Browser Proxy (No Extension)

**Setup:**

1. macOS desktop client is running and connected to the assistant via SSE.
2. No browser extension is installed or connected.
3. Chrome is running on the desktop machine.

**Test:**

1. Send a message that triggers browser automation (e.g. "navigate to example.com and take a screenshot").
2. Observe the assistant drives the user's Chrome session via the macOS host browser proxy (the desktop client receives `host_browser_request` frames over SSE and executes CDP commands locally).

**Expected telemetry/log signals:**

- `cdp-factory` log: `CDP factory: built candidate list` with `candidates: [{kind: "host-bridge", ...}, {kind: "cdp-inspect", ...}, {kind: "local", ...}]`
- `cdp-factory` log: `CDP factory: candidate succeeded, backend is now sticky` with `candidateKind: "host-bridge"`
- No `browserManager` launch log (Playwright not started).
- The macOS client's SSE stream delivers the `host_browser_request` frames.
- No failover: the bridge is the first candidate and succeeds.

**Difference from Scenario 1:** Same transport, different target: with no chrome-extension client on the hub roster, `resolveTargetClient` selects the macOS desktop client, which registers every host-proxy capability including `host_browser`.

### Scenario 2: Extension Absent + cdp-inspect Enabled

**Setup:**

1. No browser extension connected (or extension not installed).
2. Launch Chrome with `--remote-debugging-port=9222`.
3. Optionally set `hostBrowser.cdpInspect.enabled: true` in config (or rely on `desktopAuto.enabled: true` default for macOS).

**Test:**

1. Send a message that triggers browser automation.
2. Observe the assistant attaches to the existing Chrome via CDP (commands execute in the already-running Chrome, not a new Playwright window).

**Expected telemetry/log signals:**

- `cdp-factory` log: `CDP factory: built candidate list` with `candidates: [{kind: "cdp-inspect", ...}, {kind: "local", ...}]`
- `cdp-factory` log: `CDP factory: candidate succeeded, backend is now sticky` with `candidateKind: "cdp-inspect"`
- No `browserManager` launch log (Playwright not started).
- cdp-inspect discovery log: successful WebSocket connection to `ws://localhost:9222/...`.

### Scenario 3: Extension Absent + cdp-inspect Disabled/Unavailable

**Setup:**

1. No browser extension connected.
2. Chrome NOT launched with `--remote-debugging-port` (the common default).
3. `desktopAuto.enabled: true` (default).

**Test:**

1. Send a message that triggers browser automation.
2. Observe the assistant opens a Playwright-managed Chromium window (sacrificial profile).

**Expected telemetry/log signals:**

- `cdp-factory` log: `CDP factory: built candidate list` with `candidates: [{kind: "cdp-inspect", reason: "desktopAuto: ..."}, {kind: "local", ...}]`
- `cdp-factory` log: `CDP factory: transport-level failure, failing over to next candidate` with `candidateKind: "cdp-inspect"`
- `cdp-factory` log: `CDP factory: recording desktop-auto cdp-inspect cooldown after transport failure`
- `cdp-factory` log: `CDP factory: candidate succeeded, backend is now sticky` with `candidateKind: "local"`
- `browserManager` launch log visible (Playwright starting).
- Subsequent turns within 30 seconds: `cdp-factory` log shows `desktop-auto cdp-inspect skipped (cooldown active)` and candidates are `[{kind: "local"}]` only.

### Verifying Which Backend Executed

In all scenarios, the definitive signal is the `cdp-factory` structured log:

```
CDP factory: candidate succeeded, backend is now sticky
  candidateKind: "extension" | "host-bridge" | "cdp-inspect" | "local"
  conversationId: "<id>"
  method: "<first CDP method called>"
```

Filter runtime logs with:

```bash
grep -h "cdp-factory" "$VELLUM_WORKSPACE_DIR"/data/logs/assistant-*.log
```

## Known UX considerations

### `chrome.debugger` infobar

When the Chrome extension calls
`chrome.debugger.attach(target, requiredVersion)`, Chrome displays a
persistent yellow infobar at the top of the affected tab saying "Vellum
started debugging this browser." This is an intentional security
mitigation; it cannot be suppressed via the public MV3 API.

Chrome API notes:

- `chrome.debugger.attach(target, requiredVersion, callback)`: three-
  argument form, no options parameter. Chrome 120+.
  (https://developer.chrome.com/docs/extensions/reference/api/debugger)
- There is no `{ silent: true }` option on attach.
- The `--silent-debugger-extension-api` command-line flag exists for
  Chromium but (a) requires the user to launch Chrome with the flag,
  (b) is not enabled by default in stable channels, and (c) is not
  something we can enforce on end users.
- Chrome 126+ added `chrome.debugger.attach` acceptance via `targetId`
  / `tabId` but did not add a silent-mode option.
- Closing the infobar does not detach the debugger; it is purely
  informational.

Decision: accept the infobar; no public API exists to suppress it. End-user messaging in the
Mac app popup should explain that the banner is expected and normal
when Vellum is driving the browser.

Alternatives considered:

- Playwright / `chrome --remote-debugging-port` in a sacrificial profile
  avoids the infobar but requires installing Chromium and is out-of-
  scope.
- The assistant-local `cdp-inspect` backend attaches to an existing
  Chrome instance via `chrome://inspect` / `--remote-debugging-port`
  and avoids the per-tab debugger infobar entirely. It is implemented
  and opt-in via `hostBrowser.cdpInspect.enabled`; see
  [the `cdp-inspect` backend doc](../../docs/browser-use-cdp-inspect-backend.md)
  for setup, security trade-offs, and troubleshooting. Note that in auto
  mode it is also the next candidate after `host-bridge` when the
  extension is disconnected at the start of an operation (see the
  steady-state contract above).

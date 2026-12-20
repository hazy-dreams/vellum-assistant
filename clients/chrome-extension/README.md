# Vellum Assistant Chrome Extension

MV3 Chrome extension that connects your browser to a running Vellum assistant via a WebSocket relay. It discovers assistants from the local lockfile, handles auth automatically, and maintains a persistent background connection.

## Install from Chrome Web Store

Install the [Vellum Assistant](https://chromewebstore.google.com/detail/vellum-assistant-browser/hphbdmpffeigpcdjkckleobjmhhokpne) extension directly from the Chrome Web Store. This is the recommended approach for most users — no developer mode required.

## Development

### Prerequisites

- Bun installed and on `PATH`
- Chrome with Developer mode enabled (`chrome://extensions`)
- At least one running assistant (local or cloud-managed)

If Bun isn't on your PATH:

```bash
export PATH="$HOME/.bun/bin:$PATH"
```

### Build & Load

```bash
cd clients/chrome-extension
bash build.sh
```

Then in Chrome:
1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked**
4. Select `clients/chrome-extension/dist`

### Dev Loop

After editing extension code:

```bash
cd clients/chrome-extension
bash build.sh
```

Then in `chrome://extensions`, click **Reload** on the unpacked extension.

## Usage

1. Open the extension popup.
2. Select an assistant (if more than one is available).
3. Click **Connect**.

That's it. The extension auto-reconnects on browser restarts, network drops, silent SSE stalls (no events or heartbeats), and assistant restarts. Click **Pause** to intentionally stop the relay.

## Environment Selector

The popup's **Advanced** section includes an **Environment** dropdown that lets you switch between `local`, `dev`, `staging`, and `production` without rebuilding the extension. This controls which cloud API and web URLs are used for sign-in, pairing, and relay connections.

### Precedence rules

The effective environment is resolved in this order:

| Priority | Source | Description |
|---|---|---|
| 1 (highest) | Popup override | Selected in the dropdown, persisted in `chrome.storage.local` |
| 2 | Build-time default | Injected via `--define process.env.VELLUM_ENVIRONMENT=...` at bundle time |
| 3 (fallback) | Hard-coded default | `dev` |

## Debugging

- **Service worker logs:** `chrome://extensions` > extension card > **Service worker** link
- **Popup logs:** Open popup > right-click > **Inspect**

## Extension ID

Chrome assigns each extension a unique 32-character ID. Non-production builds inject a deterministic `key` into the manifest from [`extension-environments.json`](./extension-environments.json), so every developer running the same environment gets the same stable extension ID — no manual setup needed.

Each environment also gets its own icon set (under `icons/<env>/`), making it easy to distinguish side-by-side installs at a glance.

## WorkOS redirect URIs (REQUIRED dashboard step)

Cloud sign-in uses app-held PKCE against WorkOS User Management. The extension
authorizes via `chrome.identity.launchWebAuthFlow` and WorkOS redirects back to
a fixed `chromiumapp.org` URL — `https://<extension-id>.chromiumapp.org/cloud-auth`.

**Each of these exact URLs MUST be registered as a redirect on the WorkOS User
Management application for its environment.** Sign-in fails at the WorkOS
authorize step (`redirect_uri` not allowed) until the URL is registered. The
extension id is fixed per environment (deterministic `key` in
[`extension-environments.json`](./extension-environments.json) for non-prod; the
CWS signing key for production):

| Environment | Extension ID | Redirect URI to register |
|---|---|---|
| production | `hphbdmpffeigpcdjkckleobjmhhokpne` | `https://hphbdmpffeigpcdjkckleobjmhhokpne.chromiumapp.org/cloud-auth` |
| staging | `idpcnibfinmkdhlpenkglianflkbhfim` | `https://idpcnibfinmkdhlpenkglianflkbhfim.chromiumapp.org/cloud-auth` |
| dev | `kajfcoaefacmjgdaloeafnpcfaeahcio` | `https://kajfcoaefacmjgdaloeafnpcfaeahcio.chromiumapp.org/cloud-auth` |
| local | `gfcldmjjhcginboeldmknclbjilohcbn` | `https://gfcldmjjhcginboeldmknclbjilohcbn.chromiumapp.org/cloud-auth` |

Register each redirect on the WorkOS UM app that backs the corresponding
platform environment (production WorkOS app for `production`, etc.). The
production extension id is assigned by the Chrome Web Store; if it ever changes,
update the production row above and re-register.

## Troubleshooting

| Error | Cause / Fix |
|---|---|
| `failed to reach assistant at http://127.0.0.1:<port>/...` | Assistant not running, wrong port, or firewall blocking. |
| `Automatic cloud sign-in failed` | Use "Re-sign in" in the popup's Troubleshooting section, then click Connect. |
| `Automatic local pairing failed` | Use "Re-pair" in the popup's Troubleshooting section, then click Connect. |

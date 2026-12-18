# Running your own copy

This repository is a personal fork of Vellum Assistant, maintained to run one assistant locally on a Mac. You can fork it or clone it and run your own assistant. Nothing in the repository belongs to a particular person: your assistant's settings, memory, credentials and conversations are created on your machine when you set it up, and they never live in Git.

The official Vellum downloads, cloud sign-in and `bun install -g vellum` package in the main [README](README.md) install upstream Vellum, not this fork. Use the steps below instead.

> **Status:** these steps are written from the code. Nobody has yet run them from scratch on a clean Mac. If a step doesn't match what you see, please open an issue.

## What you need

- A Mac with Apple silicon.
- Bun, at the version pinned in `.tool-versions`. `setup.sh` installs it if it is missing.
- A model subscription or key. This fork is set up for a **Claude subscription** through Claude Code (see [assistant/docs/claude-subscription.md](assistant/docs/claude-subscription.md)), with a ChatGPT subscription as an option. Regular provider API keys also work.
- Xcode Command Line Tools, only if you build the desktop app.

## 1. Install and hatch the assistant

```sh
git clone https://github.com/<you>/vellum-assistant.git
cd vellum-assistant
./setup.sh
source ~/.zshrc   # or open a new terminal so `vellum` is on PATH
vellum hatch
```

`vellum hatch` creates a new assistant on this Mac and starts its services. During onboarding the assistant writes its own personality files (`SOUL.md`, `IDENTITY.md`) and you become its **guardian**, the one person it takes instructions from.

Day to day:

```sh
vellum wake    # start the services
vellum sleep   # stop them, keeping all data
```

### Update to a new release

```sh
vellum upgrade --dry-run   # build and check the newest release, change nothing
vellum upgrade             # switch to it
vellum rollback            # go back to the version you had before
```

`vellum upgrade` downloads the newest release of this repository from its GitHub releases page and builds it in its own folder next to the running version, while the assistant keeps running. It then waits up to 10 minutes for the assistant to finish what it is doing, backs up your data, switches over, and checks that everything comes back up: the assistant itself, the web app through `vellum tunnel` or the local proxy, and every channel that was ready (Slack, iMessage and so on). Only what worked before the switch is checked, so a feature you never set up can't fail an upgrade. If something stopped working, it switches back to the version you had. `--version v1.2.3` picks a specific release.

Only two versions are kept: the one running and the one before it, which `vellum rollback` returns to. From the first upgrade on, the `vellum` command always runs from the live version, so the command and the assistant never disagree. Your clone stays as it is; `git pull` there no longer changes what runs.

To update from a different fork, set `VELLUM_RELEASES_REPO=<owner>/<repo>` when you run `vellum upgrade`. The app's update banner and Settings look up releases in `RUNTIME_RELEASES_REPO` (`clients/web/src/lib/local-runtime-upgrade.ts`), so change it there too before building your own app. If you change the code yourself, skip `vellum upgrade` and keep running from your clone (`vellum sleep`, `git pull` or your edits, `vellum wake`).

### Open the app

Build the web app once, then open it in your browser:

```sh
(cd clients/web && bun run openapi-ts && VITE_PLATFORM_MODE=false bun run build)
vellum client --interface web
```

`vellum client` on its own opens a terminal chat instead. Settings, sign-ins and the forms the assistant asks you to fill in live in the web app (or the desktop app, step 4).

### Point the `assistant` command at your assistant

The `assistant` command (settings, credentials, contacts) doesn't find the instance `vellum hatch` created by itself; without these variables it looks in `~/.vellum/workspace` and fails. Set them in each terminal where you use it, replacing `<name>` with your assistant's name from `vellum ps`:

```sh
export INSTANCE="$HOME/.local/share/vellum/assistants/<name>/.vellum"
export VELLUM_WORKSPACE_DIR="$INSTANCE/workspace"
export GATEWAY_SECURITY_DIR="$INSTANCE/protected"
export CREDENTIAL_SECURITY_DIR="$INSTANCE/protected"
export CES_BOOTSTRAP_SOCKET_DIR="$INSTANCE/protected/credential-executor"
assistant --help
```

These match what `vellum wake` gives the assistant's own services (`cli/src/lib/local.ts`). If you set `XDG_DATA_HOME`, use that instead of `~/.local/share`.

### Use it from your phone or another computer

The assistant only listens on the machine it runs on (`127.0.0.1`), so other devices, even on the same network, can't reach it directly. To use it elsewhere, open a tunnel and pair the device. With [Tailscale](https://tailscale.com) installed and signed in on both, plus nginx (`brew install nginx`):

```sh
vellum tunnel <name> --provider tailscale
```

Then open **Settings > General > Pair a device** in the web app and scan the code with your phone, or paste the link into the other computer. A Tailscale tunnel is reachable only from your own devices. `--provider cloudflare` or `--provider ngrok` gives the assistant a public address instead, which webhook integrations need.

**On a server** (a VPS, say), it works the same way: hatch the assistant there, open the tunnel from the server and pair your devices. The tunnel connects from inside the server, so no port needs opening. If something on another machine has to reach the gateway directly, such as a load balancer that handles HTTPS, set `GATEWAY_HOST=0.0.0.0` wherever the services start, for example `GATEWAY_HOST=0.0.0.0 vellum wake` or an `Environment=GATEWAY_HOST=0.0.0.0` line in a systemd unit. The setting isn't saved, so set it every time. The gateway itself speaks plain HTTP, so firewall its port (7830 unless you chose another) to that one machine. Docker installs (`vellum hatch --remote docker`) already set it.

## 2. Choose a model

Sign in to Claude Code on the same Mac with your Claude subscription, then pick Claude in **Settings → AI** in the web app. The details and limits are in [assistant/docs/claude-subscription.md](assistant/docs/claude-subscription.md). To use ChatGPT instead, sign in to your ChatGPT subscription from the same settings page; the model list comes from OpenAI's live list.

## 3. Optional: text your assistant over iMessage

The iMessage channel uses [Linq](https://linqapp.com) to give your assistant a phone line. The assistant only answers one direct chat: you, texting its line, using iMessage. Group chats, other senders and SMS-only messages are ignored. Design notes are in [docs/juno-imessage-home-channel.md](docs/juno-imessage-home-channel.md).

1. **Get a Linq line and API token.** Create a Linq account and note your line's number (for example `+15555550100`).
2. **Store the token** as the credential `linq:api_token`. From a terminal with the variables from step 1 set, run the command below. It prints a one-time link; open it and paste the token there, so it never lands in your shell history or a chat:

   ```sh
   assistant credentials prompt --service linq --field api_token --label "Linq API token"
   ```

3. **Register your own iMessage address as the guardian's.** This opens a form in the web app, so keep it open; enter the phone number or email you use for iMessage and keep "mark verified" checked:

   ```sh
   assistant contacts prompt --channel imessage --role guardian --verify
   ```

4. **Start the chat.** Text the Linq line once from your phone, then look up that chat's ID (a UUID) in Linq's dashboard, CLI or API.
5. **Turn the channel on** with your own values, then restart:

   ```sh
   assistant config set imessage '{"enabled":true,"line":"+15555550100","guardianHandle":"+15555550123","chatId":"<chat UUID>"}'
   vellum sleep && vellum wake
   ```

At startup the gateway asks Linq to confirm that this exact direct chat exists between the line and your address, and it checks the guardian binding from step 3. If either check fails, iMessage stays off and the gateway log says why. Once it's on, each reply paragraph arrives as its own text, and approvals and alerts can reach you there too: reply with the option number.

## 4. Optional: build the desktop app

The app is an Electron window around the web UI. The build command is in the "Building the macOS app" section of [JUNO.md](JUNO.md). A plain build is signed ad hoc (no Apple Developer account needed), so macOS asks you to allow it once under **System Settings → Privacy & Security → Open Anyway**. Install it in `/Applications` yourself; the app doesn't move itself there.

### Optional: let the app update itself

A plain build never checks for updates. To ship updates to your own Macs, you need a feed (any https folder; a GitHub release works) and a signing identity that stays the same from release to release. The identity can be self-signed: macOS's update engine only checks that each new version is signed by the same certificate as the running one.

1. **Create the identity once** on the Mac that builds releases. It prints the two values to export:

   ```sh
   bash clients/macos/scripts/create-signing-identity.sh "My Vellum Code Signing"
   ```

   Keep that Mac's keychain safe. Anyone with the key can publish updates your app will accept; if you lose it, each Mac needs one manual reinstall. The signing keychain locks again after a restart; the script prints the command that unlocks it.

   **To let GitHub publish for you**, export the identity and save it as two repository secrets (**Settings → Secrets and variables → Actions**): `MAC_SIGNING_P12`, the output of `base64 -i signing.p12`, and `MAC_SIGNING_P12_PASSWORD`, the password you exported it with:

   ```sh
   security export -k <signing keychain> -t identities -f pkcs12 -P <password> -o signing.p12
   ```

   From then on `.github/workflows/fork-release.yaml` checks every 4 hours and, when `main` has changed since the latest release, does steps 2 and 3 itself: it builds and signs the next patch version and publishes it as latest, together with the source `vellum upgrade` builds from. If nothing changed it does nothing. Delete `signing.p12` afterwards. GitHub pauses scheduled workflows in public repositories after 60 days without commits; re-enable it on the Actions tab.

2. **Build a release** with a version higher than the installed one and your feed baked in. For a GitHub fork, the feed is the latest release's download folder:

   ```sh
   export VELLUM_UPDATE_FEED_URL=https://github.com/<you>/vellum-assistant/releases/latest/download/
   export VELLUM_APP_VERSION=<new version>
   export VELLUM_PRIVATE_CLI_ENTRY=bundled
   (cd clients/macos && bun run pack && bun scripts/release-artifacts.ts)
   ```

   `release-artifacts.ts` checks the app was packed with the same feed, adds the updater's settings file, re-signs the app with your identity (keeping each part's entitlements), checks the result, and writes a zip plus `production-mac.yml` to `clients/macos/dist-release/`.

3. **Publish** both files as assets of a new GitHub release and mark it latest. The release is public if your fork is, so check that the app contains nothing private first.

4. **Install the first update-capable version by hand** (unzip it into `/Applications`). From then on the app checks the feed at launch and periodically, downloads new versions in the background and installs them when you quit or pick restart in the update notice.

One feed serves one architecture (Apple silicon by default). Updates only work while the app runs from a writable folder such as `/Applications`, not straight from Downloads.

## What stays on your machine

- Settings: `config.json` in your assistant's workspace (including the iMessage line, chat ID and your address).
- Credentials: the local credential store, never in config files or Git.
- Memory, conversations and personality files: the assistant's workspace under `~/.local/share/vellum/`.

None of these are committed. Before you push changes to a public fork, check your diff for phone numbers, emails, chat IDs and local paths; test fixtures use reserved `555-01xx` numbers, `example.com` emails and all-zero UUIDs (the repo's pre-commit hook enforces the first two).

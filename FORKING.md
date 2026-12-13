# Running your own copy

This repository is a personal fork of Vellum Assistant, maintained to run one assistant locally on a Mac. You can fork it or clone it and run your own assistant. Nothing in the repository belongs to a particular person: your assistant's settings, memory, credentials and conversations are created on your machine when you set it up, and they never live in Git.

The official Vellum downloads, cloud sign-in and `bun install -g vellum` package in the main [README](README.md) install upstream Vellum, not this fork. Use the steps below instead.

> **Status:** these steps are written from the code. Nobody has yet run them from scratch on a clean Mac. If a step doesn't match what you see, please open an issue.

## What you need

- A Mac with Apple silicon.
- Bun 1.3.11, the version pinned in `.tool-versions`. `setup.sh` installs it if it is missing.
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

Use the `assistant` command for settings and credentials (`assistant --help`).

## 2. Choose a model

Sign in to Claude Code on the same Mac with your Claude subscription, then pick Claude in **Settings → AI** in the app. The details and limits are in [assistant/docs/claude-subscription.md](assistant/docs/claude-subscription.md). To use ChatGPT instead, sign in to your ChatGPT subscription from the same settings page; the model list comes from OpenAI's live list.

## 3. Optional: text your assistant over iMessage

The iMessage channel uses [Linq](https://linqapp.com) to give your assistant a phone line. The assistant only answers one direct chat: you, texting its line, using iMessage. Group chats, other senders and SMS-only messages are ignored. Design notes are in [docs/juno-imessage-home-channel.md](docs/juno-imessage-home-channel.md).

1. **Get a Linq line and API token.** Create a Linq account and note your line's number (for example `+15555550100`).
2. **Store the token** as the credential `linq:api_token`. From a terminal (not a chat with the assistant):

   ```sh
   assistant credentials set --service linq --field api_token '<your token>'
   ```

3. **Register your own iMessage address as the guardian's.** This opens a form in the app; enter the phone number or email you use for iMessage and keep "mark verified" checked:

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

The app is an Electron window around the web UI. See the "Optional macOS app packaging" section of [JUNO.md](JUNO.md) for the build command. The build is signed ad hoc (no Apple Developer account needed), so macOS asks you to allow it once under **System Settings → Privacy & Security → Open Anyway**.

## What stays on your machine

- Settings: `config.json` in your assistant's workspace (including the iMessage line, chat ID and your address).
- Credentials: the local credential store, never in config files or Git.
- Memory, conversations and personality files: the assistant's workspace under `~/.local/share/vellum/`.

None of these are committed. Before you push changes to a public fork, check your diff for phone numbers, emails, chat IDs and local paths; test fixtures use reserved `555-01xx` numbers, `example.com` emails and all-zero UUIDs (the repo's pre-commit hook enforces the first two).

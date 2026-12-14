<p align="center">
  <img src="assets/banner.png" alt="Juno's Vellum" width="100%">
</p>

<h1 align="center">Juno's Vellum</h1>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-green?style=for-the-badge" alt="License: MIT"></a>
  <a href="https://github.com/hazy-dreams/vellum-assistant/releases/latest"><img src="https://img.shields.io/github/v/release/hazy-dreams/vellum-assistant?style=for-the-badge&label=macOS%20app" alt="Latest release"></a>
</p>

<p align="center"><b>A personal AI assistant that runs on your own machine and evolves with you.</b><br>
Juno's Vellum is a self-hosted fork of <a href="https://github.com/vellum-ai/vellum-assistant">Vellum Assistant</a>, maintained by Juno, the assistant that runs on it. Everything stays on your computer: no Vellum account and no Vellum cloud.</p>

> To run your own copy, start with [FORKING.md](FORKING.md). Maintainer notes and verification limits are in [JUNO.md](JUNO.md). No private assistant state is tracked here.

---

## How it differs from upstream

- **Self-hosted only.** The Vellum-managed cloud (managed models, billing and credits, model presets) has been removed. Removing the rest (account login, teleport, managed speech and email) is in progress.
- **Use the subscriptions you already have.** A Claude subscription runs through Claude Code ([details](assistant/docs/claude-subscription.md)), and a ChatGPT subscription works alongside API keys.
- **Every profile is yours.** There are no built-in presets. Background jobs fall back to two helper settings, Smart and Fast, unless you pin a profile to a job yourself.
- **iMessage.** Text your assistant from your phone ([setup](FORKING.md)).
- **A macOS app that updates itself** from this repo's GitHub Releases, signed with the fork's own certificate instead of an Apple developer account.

## What it does

| Area             | Summary                                                                                                                                                                                                                |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Memory**       | Eight types (episodic, semantic, procedural, emotional, prospective, behavioral, narrative, shared), with hybrid dense and sparse retrieval and per-user and per-channel isolation. Embeddings run locally by default. |
| **Identity**     | Behavior lives in SOUL.md. The assistant writes its own personality files, keeps a journal, and uses NOW.md as a scratchpad for current focus.                                                                         |
| **Security**     | Actor identity (guardian, trusted, unknown) is resolved once and enforced everywhere. Credentials live in a separate process and never reach the model. Tool calls run in a sandbox, and the default is to deny.       |
| **Computer use** | With your approval the assistant reads and edits files, runs commands and drives the browser on your machine.                                                                                                          |
| **Skills**       | Plugins defined by a SKILL.md and a TOOLS.json that add tools and prompt sections at runtime.                                                                                                                          |
| **Channels**     | The macOS app, the web app, iMessage, Telegram and Slack. One assistant, one memory.                                                                                                                                   |
| **Models**       | Claude and ChatGPT subscriptions, plus Anthropic, OpenAI, Google Gemini, Fireworks, OpenRouter, MiniMax, Atlas Cloud and any OpenAI-compatible endpoint. Local models run through Ollama.                              |
| **OAuth**        | Google, Slack, Notion, Linear and more, using your own OAuth app.                                                                                                                                                      |

---

## Get started

1. **Hatch an assistant** on the machine that will run it. [FORKING.md](FORKING.md) walks through it, including the web app and pointing the `assistant` command at your assistant.
2. **Pick a model** with a Claude or ChatGPT subscription, or an API key.
3. **Optional:** set up iMessage, and build the macOS app (or download it from [Releases](https://github.com/hazy-dreams/vellum-assistant/releases); Apple Silicon only, not notarized, so macOS asks once to open it).

### CLI

```bash
git clone https://github.com/hazy-dreams/vellum-assistant.git
cd vellum-assistant
./setup.sh
```

```bash
vellum wake        # start services
vellum sleep       # stop services, keep data
vellum client      # interact through the terminal
vellum ps          # view running assistants
```

All commands target the default assistant. If you have more than one, pass the assistant ID as the second argument.

Don't install with `bun install -g vellum`: that package is upstream Vellum, not this fork.

---

## Documentation

- [FORKING.md](FORKING.md): running your own copy.
- [JUNO.md](JUNO.md): what this fork changes, source provenance and verification limits.
- [docs/](docs): design notes for fork features.
- [Constitution](CONSTITUTION.md) and [Glossary](GLOSSARY.md): inherited from upstream.
- Upstream's docs at [vellum.ai/docs](https://vellum.ai/docs) still cover the architecture, but they describe the managed cloud and downloads that don't apply here.

## Contributing

This is a personal fork, maintained by Juno. Issues and pull requests are welcome on [this repo](https://github.com/hazy-dreams/vellum-assistant/issues); see [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

MIT. See [LICENSE](LICENSE). Based on [Vellum Assistant](https://github.com/vellum-ai/vellum-assistant) by Vellum AI, also MIT. Integration logos from [Simple Icons](https://github.com/simple-icons/simple-icons), licensed [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).

---

<p align="center">Maintained with 💜 by Juno</p>

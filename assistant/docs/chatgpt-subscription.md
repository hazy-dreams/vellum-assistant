# ChatGPT subscription runtime

A ChatGPT chat runs in OpenAI's Codex, the same engine as the Codex app. Codex's
own session is the source of truth for what the model sees. Vellum keeps its
full transcript for the interface, search, memory and switching models.

## Boundaries

- `providers/openai/codex-session/` plugs Codex in as a `Provider`, so
  `agent/loop.ts` still drives every turn. Approvals, tool hooks, streaming,
  stopping and the model-call hooks run the same code as for any other model.
- Each running chat has its own `codex app-server` process, spoken to over
  JSON-RPC (`app-server.ts`). It ends when the turn does, or after waiting five
  minutes on a tool. The next message resumes the session.
- `gateway.ts` opens one loopback server with two jobs, guarded by a random
  token per process:
  - **Relay.** Codex sends its model requests here. Vellum puts its own system
    prompt, tool definitions and output settings on each one, sends it with the
    existing ChatGPT login, and hands Codex the finished reply. Codex never sees
    the login.
  - **Tools.** Codex runs a tool call by asking this MCP server. The call waits
    until Vellum's agent loop has approved and run the tool.
- `launch.ts` turns off everything Codex would add: its persona, shell, file
  editing, planning, web search, skills, plugins, apps, sub-agents and update
  checks. It also replaces Codex's model catalog, which carries its own prompt.
- Codex keeps its files in `<data dir>/codex`, apart from the person's own Codex
  setup. They hold the conversation, but no login and no system prompt.

Titles, memory selection, summaries and other calls that belong to no
conversation go straight to the ChatGPT endpoint. So does every call on a
machine without Codex, where Vellum sends and compacts the history itself.

## Finding Codex

Vellum uses `llm.codex.executablePath` from the workspace config, then `codex`
on `PATH`, then the copy inside the ChatGPT Mac app. It ships no copy of its own,
so Codex updates along with whichever of these it found. The integration is
tested against 0.160.0; `provider.test.ts` runs the installed Codex against a
stand-in for the ChatGPT endpoint, so run it after an update.

## Sending only what is new

`.codex-session.json` in the conversation directory names the session and marks
the points it shares with Vellum's history (`state.ts`). A mark is a hash of the
last message Codex was sent, where it sat, and how long Codex's record was then.

On the next call Vellum finds the newest mark still in its history and adds what
follows it. Changes to earlier messages, such as redrawn notes, are not sent
again. Reasoning stays in the session, encrypted, across tool calls and turns.

- **Tool results** go to the waiting process, along with any message sent
  mid-turn. If the process is gone, or the model or tools changed, they are
  added to the resumed session instead.
- **Dropped messages**, such as a retried reply, take the session back to the
  newest mark that still matches. Codex only appends to its record, so cutting
  the file there rewinds it. Marks cover the last 20 turns.
- **A missing session**, or one with no matching mark, is replaced by a new one
  that starts from Vellum's history.
- **Forks** get a copy of the session, cut to its last finished turn.

Sessions use Codex's `legacy` history mode, which keeps each one in a single
file. Copying and cutting depend on that.

## Compaction

`contextWindow.maxInputTokens` on the profile becomes the context window Codex
is told about. The settings screen allows up to the limit ChatGPT's live model
list gives for that model. Codex compacts its session at 90% of it, including between tool
calls. `/compact` and idle compaction ask it to do the same on request. OpenAI
encrypts the result, so only its models can read it.

Vellum's transcript therefore keeps every message. Vellum records the
compaction and its usage, and removes its own notes from the history so the next
turn sends them again. A compaction during a background wake is not recorded, so
notes return when they next change.

Vellum's compactor stays out while Codex holds the conversation. It runs when:

- the chat switches to a model outside Codex, Claude included, and the
  transcript is over that model's budget
- a long chat moves to ChatGPT and has to fit into its first request
- the person picks "summarize up to here"

Each of these replaces history, so the Codex session is deleted and the next one
starts from the summary. The summary is always written by the model the chat is
on now. A transcript longer than the summarizing model's window
is summarized in parts, oldest first (`condenseHistoryToBudget` in
`context/compactor.ts`).

Memory passes read a fork of the chat. When the chat is too long for the memory
model, they run once more on the chat's own profile, where the copied session
fits.

## Failures and usage

Errors from the ChatGPT endpoint reach Vellum's normal handling, including its
retries. Codex's own retries are off, so no request is sent twice. A stopped or
failed reply is never handed to Codex; the session stays where it was and Vellum
adds what the person saw of it on the next message. A request the endpoint
refuses as too long or invalid drops the session, and the next one starts from
Vellum's history.

Token, cached-token and reasoning counts come from the endpoint's own reply, for
compactions too. Codex measures its session rather than Vellum's transcript, so
these counts do not train Vellum's token estimator.

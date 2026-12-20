# Assistant CLI

Commands here act on one running assistant. Creating, starting and retiring instances belongs in `cli/`.

- Never add an `assistant contacts` command that writes contact access control (risk ceilings or any new ACL). Those writes belong on `gateway contacts`.
- A resource namespace exposes create, get/list, update and delete. If a verb is missing on purpose, say so in the namespace help text.
- Run daemon logic in-process, lazily imported inside the action, when that saves an IPC round trip. Use IPC when the daemon owns the state.
- Never call the gateway HTTP API from a command.
- Suppress `cli/no-daemon-internals` only for execution-free data that command registration needs synchronously, and say why.
- Put new operations on the shared routes. Use `src/ipc/routes/` only when the operation must not be reachable over HTTP.
- Error messages say what failed and which command to run next.
- Do not leave a forwarding shim for a removed command unless it has a documented removal date.
- Add every new command path, with its risk, to `gateway/src/risk/command-registry/commands/assistant.ts`. Unlisted paths inherit the parent's rating, usually low.
- Send results through `writeOutput`, or branch on `shouldOutputJson`, so `--json` works.
- Report failed IPC calls with `exitFromIpcResult` so exit codes stay consistent.
- Options that take an ID name the command that lists those IDs.

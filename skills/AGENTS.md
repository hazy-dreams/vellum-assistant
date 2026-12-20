# Skills

- Never ask for a secret in chat. Collect it with `assistant credentials prompt` or the `channel_setup` surface. Exit 130 means the user declined, not an error.
- Use `assistant credentials set --generated` only for values the assistant generated or received from an API, never for anything the user typed or pasted.
- A script that sends, deletes, buys or does anything else irreversible gates on `assistant ui confirm`. An instruction in SKILL.md is not a gate. Denied, cancelled and timed out all mean stop.
- Inline `!` commands run when the skill loads, without the bash permission path. Outside a container nothing sandboxes them, so each one runs as ordinary code on the host.
- Keep skills portable: relative paths, no interactive terminal prompts, no new assistant tools, and no installing CLIs for the user.
- Describe an action instead of naming a tool, unless the tool ships with the skill.
- Plugins for keyed APIs declare `credentialKeyPatterns` so their keys are redacted.
- Retrieval sees only the description and hints, never the body, and cuts the card at 500 characters (900 for `always-candidate`). Check wording with `bun run probe:skill-retrieval` in `assistant/`.
- `avoid-when` text attracts the words it contains. Name the other skill instead.
- Pin script dependencies in the import path. No `package.json`, `bun.lock` or `TOOLS.json` in a skill.

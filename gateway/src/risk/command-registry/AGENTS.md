# Command Registry: Agent Instructions

- `low` is read-only. `medium` changes state, has network side effects, or writes non-destructively. `high` exposes secrets, destroys data, changes privilege or trust, runs arbitrary code, or may be irreversible.
- When unsure, pick the higher risk and add a rule that lowers it for known safe forms.
- List subcommands explicitly: an unlisted one silently takes its parent's risk. Set `reason` when the risk is not obvious.
- Name `ArgRule.id` as `command:descriptor`, for example `curl:upload-file`.
- `commands/assistant.ts` lists every `assistant` CLI path, including feature-gated groups.

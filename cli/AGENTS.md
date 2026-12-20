# Lifecycle CLI

Commands here manage assistant instances. State inside a running assistant belongs in `assistant/src/cli/`.

- A command that deletes, retires, archives or removes assistant state prints the resolved identity first and asks for confirmation. `--yes` is only for automation or clients that already confirmed.
- Ordinary lifecycle commands never generate a replacement signing key. Use `resolveExistingLocalSigningKey()`, and stop if the key is missing, unreadable or conflicting.
- Only explicit `wake --repair-guardian` may replace an unresolvable key. Warn that clients must sign in again, stop both services, and save the host key before restarting.
- Do not add reads or writes under an instance's `.vellum/`; pass configuration through environment variables. `~/.vellum/device.json` is shared and exempt.
- Docker backups live on the workspace volume. Destroying that volume loses the data and its backups.
- Use `resolveProcessState()` to decide whether to start or restart a service. `isProcessAlive()` is for killing one regardless of health.
- `bundledDependencies` only nests a `file:` package that is also a direct dependency, so a package `src/` never imports can still belong in `package.json`.
- Resolve assistant names with `lookupAssistantByIdentifier()` or `resolveTargetAssistant()`, and store only the resolved ID in `activeAssistant`.
- Never expose a destructive lifecycle action as a `vellum client` slash command.
- No skill or integration names, and no imports from `skills/`. Use generic names for variables, mounts and devices.
- Every entry in `commands` has a line in `printHelp`.

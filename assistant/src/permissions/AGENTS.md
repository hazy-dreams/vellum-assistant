# Permissions

The gateway decides how risky a call is, including trust rules and thresholds. The assistant decides whether to allow, prompt or deny. See [docs/architecture/security.md](../../docs/architecture/security.md).

- If a tool's risk is wrong, fix it in `gateway/src/risk/` or the tool's `defaultRiskLevel`. Don't correct or re-check it here, even as defense in depth.
- Classify once per tool call and pass the result along. Don't cache it in the daemon: rules, config and skill content change underneath it.
- `applyBashSymlinkEscapeCheck` is the only local adjustment, because it needs the assistant's filesystem. It may only revoke auto-approve.

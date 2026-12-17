---
name: self-upgrade
description: Upgrade the assistant to the latest release with `vellum upgrade`, which switches to it and rolls back on failure
compatibility: "Designed for Vellum personal assistants"
metadata:
  emoji: "⬆️"
  vellum:
    category: "system"
    display-name: "Self Upgrade"
---

You are upgrading the assistant you run on. `vellum upgrade` builds the new release next to the running one, waits for the assistant to finish what it is doing, backs up, switches, checks that the assistant, its web app and every channel that was ready come back, and switches back on its own if anything doesn't. Use the `bash` tool for each step and confirm it succeeds before the next one.

## Step 1: Check what would change

```bash
vellum upgrade --dry-run
```

This builds and checks the newest release without touching the running assistant. Tell the user the current and target versions. If it says the assistant is already up to date, stop here. If it fails, report the error and stop.

## Step 2: Start the upgrade in the background

The upgrade restarts the assistant, which ends this conversation's current process, so it must run in the background with its output in a log file:

```bash
LOG="$HOME/.vellum-upgrade-$(date +%Y%m%d-%H%M%S).log"
nohup vellum upgrade > "$LOG" 2>&1 &
echo "$LOG"
```

Tell the user the upgrade has started, that the assistant will be unavailable for a minute or two, and where the log is. Then end your turn: the upgrade waits for this reply to finish before it restarts anything.

## After the restart

When the user writes again, read the end of the log and report:

- the previous and new version
- whether it succeeded, or that it switched back to the previous version and why

`vellum rollback` returns to the previous version if the user wants to undo the upgrade. Only the live version and the one before it are kept.

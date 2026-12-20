---
name: cli-testing
description: >
  Manually test a Vellum assistant end to end from the CLI, without the desktop
  or web app. Use when verifying assistant behavior, reproducing a bug, or
  smoke-testing a change.
---

# CLI Testing

Test on a throwaway instance, and name it in every command so nothing reaches another assistant on the same machine.

1. Export one LLM provider key (names in `cli/src/shared/provider-env-vars.ts`) before hatching. Docker must be running.
2. Hatch from source: `vellum hatch --remote docker --source . --name clitest`. Without `--source` or `--watch` it pulls published images and tests released code. If the output says it fell back to pulling images, your changes are not under test.
3. Do not pass `-d`: detached mode defers provider credential setup. `--watch` stays in the foreground, so use `--source` for scripted runs.
4. Hatching makes `clitest` the active assistant, so unnamed `vellum` commands go to it until you retire it.
5. `vellum message clitest "<text>"` returns before the reply. Stream `vellum events clitest` in the background first, then read the reply there.
6. Assert on something the assistant must generate ("What is 6 times 7?"), never on a word from the prompt: `vellum events` echoes the prompt.
7. Always finish with `vellum retire clitest --yes`. It deletes the instance's volumes, so check the name.

Use `vellum hatch --name clitest` (local mode, host processes) only when Docker is unavailable.

To test CLI changes themselves, note that `vellum` hands every command to the live release's CLI when the active assistant is an upgraded local install (`cli/src/lib/live-cli.ts`).

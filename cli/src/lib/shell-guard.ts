/**
 * The assistant's own shell commands run under a guard on macOS
 * (assistant/src/tools/terminal/shell-guard.ts). It blocks stopping the
 * assistant, and one started inside it could not write its own database. It also
 * blocks writing to the installed versions and the backups.
 */
export function assertOutsideShellGuard(): void {
  if (process.env.VELLUM_SHELL_GUARD) {
    throw new Error(
      "The assistant's shell can't start, stop, upgrade or back up an assistant. Run this in a terminal, or with the assistant's host_bash tool.",
    );
  }
}

/** Whether a process ID still names a process, including one we may not signal. */
export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists, but belongs to another user or is outside our sandbox.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Whether a process ID still names a process. `kill(pid, 0)` sends no signal.
 * EPERM means the process exists but we may not signal it, because it belongs
 * to another user or runs outside our sandbox, so it counts as alive.
 */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

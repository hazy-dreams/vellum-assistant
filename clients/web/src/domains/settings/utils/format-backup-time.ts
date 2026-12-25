/** A backup's date and time, or a dash when there is none to show. */
export function formatBackupTime(value: unknown): string {
  if (value === null || value === undefined) {
    return "—";
  }
  let str = String(value);
  if (!/Z|[+-]\d{2}:?\d{2}$/.test(str)) {
    str = str + "Z";
  }
  const d = new Date(str);
  if (Number.isNaN(d.getTime())) {
    return "—";
  }
  return d.toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

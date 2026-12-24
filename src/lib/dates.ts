/**
 * Due dates are calendar days, not instants. Reading one in the browser's time
 * zone turned "Dec 15" (stored at UTC) into "Dec 14" for anyone in the US, so
 * they're always read and written by their UTC calendar date.
 */

/** A stored due date as the day the admin picked. */
export function formatDueDate(value: string | null | undefined, fallback = "—"): string {
  if (!value) return fallback;
  return new Date(value).toLocaleDateString(undefined, { timeZone: "UTC" });
}

/** A date input's "YYYY-MM-DD" as noon UTC, which is that same day everywhere. */
export function dueDateToIso(day: string): string {
  return `${day}T12:00:00.000Z`;
}

/**
 * French-locale date formatting shared by every page.
 *
 * All three helpers return `fallback` for a null/empty input, and echo the raw string
 * back when it isn't a parseable date (so a malformed API value stays visible rather
 * than rendering as "Invalid Date").
 */

function parse(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Date only, long month: `5 juillet 2026`. */
export function formatDate(value: string | null | undefined, fallback = "—"): string {
  if (!value) return fallback;
  const date = parse(value);
  if (!date) return value;
  return date.toLocaleDateString("fr-FR", { day: "2-digit", month: "long", year: "numeric" });
}

/** Compact date + time, all numeric: `05/07/2026 14:30`. */
export function formatDateTime(value: string | null | undefined, fallback = "—"): string {
  if (!value) return fallback;
  const date = parse(value);
  if (!date) return value;
  return date.toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
}

/**
 * Date + time down to the second: `05/07/2026 14:30:12`. Used where the exact instant
 * matters — audit logs, server events, metrics snapshots.
 */
export function formatTimestamp(value: string | null | undefined, fallback = "—"): string {
  if (!value) return fallback;
  const date = parse(value);
  if (!date) return value;
  return date.toLocaleString("fr-FR");
}

/** Date + time with a spelled-out month, for detail views: `5 juillet 2026 14:30`. */
export function formatDateTimeLong(value: string | null | undefined, fallback = "—"): string {
  if (!value) return fallback;
  const date = parse(value);
  if (!date) return value;
  return date.toLocaleString("fr-FR", {
    day: "2-digit",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

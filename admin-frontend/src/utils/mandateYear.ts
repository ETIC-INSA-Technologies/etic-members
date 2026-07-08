/**
 * Mandate ("school") year helpers. Format is `YYYY-YYYY` (cahier §8.7),
 * e.g. `2026-2027`.
 *
 * Mandate years are delimited by the **mandate changeover date** (MM-DD, an
 * admin setting — default 1st April): the mandate year `YYYY-(YYYY+1)` starts
 * on the changeover day of year `YYYY`. Example with the default: mandate
 * 2026-2027 starts on 2026-04-01, preceded by mandate 2025-2026.
 *
 * The authoritative current year is computed server-side (it reads the live
 * setting) and exposed as `current` by `GET /mandate/mandate-years`; prefer it
 * when available. This local helper is the fallback, using the default
 * changeover date.
 */
export function getCurrentMandateYear(
  reference: Date = new Date(),
  changeover: string = "04-01",
): string {
  const [mm, dd] = changeover.split("-").map(Number);
  const year = reference.getFullYear();
  const month = reference.getMonth() + 1; // 1-12
  const started = month > mm || (month === mm && reference.getDate() >= dd);
  return started ? `${year}-${year + 1}` : `${year - 1}-${year}`;
}

export function isValidMandateYear(value: string): boolean {
  const match = /^(\d{4})-(\d{4})$/.exec(value.trim());
  if (!match) return false;
  return Number(match[2]) === Number(match[1]) + 1;
}

/** Sorts school years descending (most recent first), tolerant of malformed values. */
export function compareMandateYearsDesc(a: string, b: string): number {
  const yearOf = (value: string) => Number(value.slice(0, 4)) || 0;
  return yearOf(b) - yearOf(a);
}

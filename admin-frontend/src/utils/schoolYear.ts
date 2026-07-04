/**
 * French academic ("school") year helpers. Format is `YYYY-YYYY`
 * (cahier §8.7), e.g. `2026-2027`. The academic year is conventionally
 * considered to start in September.
 */
export function getCurrentSchoolYear(reference: Date = new Date()): string {
  const year = reference.getFullYear();
  const month = reference.getMonth() + 1; // 1-12
  return month >= 9 ? `${year}-${year + 1}` : `${year - 1}-${year}`;
}

export function isValidSchoolYear(value: string): boolean {
  const match = /^(\d{4})-(\d{4})$/.exec(value.trim());
  if (!match) return false;
  return Number(match[2]) === Number(match[1]) + 1;
}

/** Sorts school years descending (most recent first), tolerant of malformed values. */
export function compareSchoolYearsDesc(a: string, b: string): number {
  const yearOf = (value: string) => Number(value.slice(0, 4)) || 0;
  return yearOf(b) - yearOf(a);
}

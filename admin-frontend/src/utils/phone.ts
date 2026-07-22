/**
 * Phone numbers are stored in E.164 (e.g. `+33655189245`). For display, a French
 * metropolitan number reads far better in national format — `06 55 18 92 45` — with
 * the leading 0 and space-separated pairs.
 *
 * Display only: keep the E.164 value for storage, `tel:` links and search. Numbers that
 * are not French metropolitan (`+33` + 9 digits) are returned unchanged, so an overseas
 * or foreign number still shows its valid international form.
 */
export function formatPhoneDisplay(e164: string | null | undefined): string {
  if (!e164) return "";
  const match = /^\+33(\d{9})$/.exec(e164);
  if (!match) return e164;
  // "+33 6 55 18 92 45" -> national "0655189245" -> grouped "06 55 18 92 45".
  const national = `0${match[1]}`;
  return national.replace(/(\d{2})(?=\d)/g, "$1 ");
}

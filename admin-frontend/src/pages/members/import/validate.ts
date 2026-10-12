import { canonicalValue } from "./csv";
import type { MemberImportFieldSpec, MemberImportRowIn } from "../../../types/api";

/**
 * Instant, client-side validation of the import table.
 *
 * It exists to make correcting a row feel immediate — the message appears as you type,
 * without a round trip. It is **not** the authority: `POST /members/import/validate` runs
 * the same rules server-side (plus the ones only the database can answer: conflicts with
 * existing members, exact phone normalisation) and the commit re-runs them a third time.
 * Everything checked here is a rule the server enforces too (services/member_import.py).
 */

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// A phone is only screened for shape here (digits, spaces, +, separators); the server does
// the real E.164 parsing and hands back the normalised number.
const PHONE_RE = /^\+?[\d\s().-]{6,}$/;
const DATE_RE = /^(\d{4}-\d{2}-\d{2}|\d{2}[/.-]\d{2}[/.-]\d{4})$/;

/** Field-level errors for one row, keyed by field: `{ email: "Champ obligatoire." }`. */
export function validateRow(
  values: Record<string, string | null>,
  fields: MemberImportFieldSpec[],
): Record<string, string> {
  const errors: Record<string, string> = {};

  for (const field of fields) {
    const value = (values[field.key] ?? "").trim();

    if (!value) {
      if (field.required) errors[field.key] = "Champ obligatoire.";
      continue;
    }
    if (field.max_length !== null && value.length > field.max_length) {
      errors[field.key] = `Trop long : ${value.length} caractères (maximum ${field.max_length}).`;
      continue;
    }
    if (field.kind === "email" && !EMAIL_RE.test(value)) {
      errors[field.key] = "Adresse e-mail invalide.";
    } else if (field.kind === "phone" && !PHONE_RE.test(value)) {
      errors[field.key] = "Numéro de téléphone invalide.";
    } else if (field.kind === "date" && !DATE_RE.test(value)) {
      errors[field.key] = "Date invalide. Formats acceptés : JJ/MM/AAAA ou AAAA-MM-JJ.";
      // An enum is judged through its aliases, exactly as the server judges it — « Mme » is a
      // valid civility, not a typo. Being one notch stricter here would flag, in red, a cell the
      // import would then accept without blinking.
    } else if (
      field.kind === "enum" &&
      !(field.options ?? []).includes(canonicalValue(field, value))
    ) {
      errors[field.key] = `Valeur invalide. Valeurs autorisées : ${(field.options ?? []).join(", ")}.`;
    }
  }

  return errors;
}

/**
 * How much of a server verdict survives an edit.
 *
 * The server answers the whole table at once, but almost everything it says about a line
 * concerns *that* line only: its field errors, the member its e-mail matches, the values the
 * import would change on them. Dropping every verdict because one cell changed — which is what
 * comparing the whole table's JSON amounts to — makes the table lie for the length of a debounce:
 * a line about to update Camille Durand goes back to announcing « Création » until the next
 * answer lands. It also re-renders all five hundred lines, twice per burst of typing.
 *
 * One thing the server says *does* depend on the other lines: whether the line's e-mail appears
 * twice in the file. Hence two checks — a line's verdict is still good when its own content is
 * unchanged *and* its e-mail is duplicated now exactly when it was at the time of the verdict.
 */

/** Identifies one line's content: what the server's row-local verdict was computed from. */
export function rowSignature(row: MemberImportRowIn): string {
  // The position is part of the line's content: changing it changes the verdict (a member who
  // already holds another position this year, a position since deleted…).
  return JSON.stringify([row.mode, row.values, row.position_id ?? null, row.position_name ?? null]);
}

/** The e-mail as the duplicate hunt compares it (the server's `_row_email`, trimmed as well). */
export function emailKey(row: MemberImportRowIn): string {
  return (row.values.email ?? "").trim().toLowerCase();
}

/** The lines each (non-skipped, non-empty) e-mail sits on — the basis of the duplicate hunt. */
function rowKeysByEmail(rows: MemberImportRowIn[]): Map<string, string[]> {
  const byEmail = new Map<string, string[]>();
  for (const row of rows) {
    if (row.mode === "skip") continue;
    const email = emailKey(row);
    if (!email) continue;
    byEmail.set(email, [...(byEmail.get(email) ?? []), row.key]);
  }
  return byEmail;
}

/**
 * The *cross-line* part of the verdict, and nothing else: the e-mails that sit on more than one
 * (non-skipped) line.
 *
 * Compared e-mail by e-mail, not as a whole: ignoring one of two lines that share an address
 * resolves that duplicate, which concerns those two lines and no other. Signing the whole set —
 * as a previous version did — dropped the verdict of all five hundred lines at the very moment
 * the admin was fixing duplicates one « Ignorer » at a time.
 */
export function duplicatedEmails(rows: MemberImportRowIn[]): Set<string> {
  const duplicated = new Set<string>();
  for (const [email, keys] of rowKeysByEmail(rows)) {
    if (keys.length > 1) duplicated.add(email);
  }
  return duplicated;
}

/** Keys of the rows whose e-mail appears on another non-skipped row of the same file. */
export function duplicateKeys(rows: MemberImportRowIn[]): Set<string> {
  const duplicates = new Set<string>();
  for (const keys of rowKeysByEmail(rows).values()) {
    if (keys.length > 1) keys.forEach((key) => duplicates.add(key));
  }
  return duplicates;
}

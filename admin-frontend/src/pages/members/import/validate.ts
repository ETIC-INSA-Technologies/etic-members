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
    } else if (field.kind === "enum" && !(field.options ?? []).includes(value)) {
      errors[field.key] = `Valeur invalide. Valeurs autorisées : ${(field.options ?? []).join(", ")}.`;
    }
  }

  return errors;
}

/** Keys of the rows whose e-mail appears on another non-skipped row of the same file. */
export function duplicateKeys(rows: MemberImportRowIn[]): Set<string> {
  const byEmail = new Map<string, string[]>();
  for (const row of rows) {
    if (row.mode === "skip") continue;
    const email = (row.values.email ?? "").trim().toLowerCase();
    if (!email) continue;
    byEmail.set(email, [...(byEmail.get(email) ?? []), row.key]);
  }
  const duplicates = new Set<string>();
  for (const keys of byEmail.values()) {
    if (keys.length > 1) keys.forEach((key) => duplicates.add(key));
  }
  return duplicates;
}

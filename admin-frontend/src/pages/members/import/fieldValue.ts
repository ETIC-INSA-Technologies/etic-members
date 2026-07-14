import { GENDER_LABELS, MEMBER_STATUS_LABELS } from "../../../types/api";

/**
 * The human wording of every code an imported cell may hold, keyed by field.
 *
 * An import row carries what the *database* stores — « female », « active » — because that is
 * what the commit sends back and what the server validates. Showing that raw is a leak: the admin
 * reads « female » in the table, in the diff and in the recap, while every other screen of the
 * application says « Mme ». The codes stay in the data; the wording is added on the way out, in
 * one place, from the very maps the rest of the UI uses.
 *
 * A field absent from this table (`text`, `date`, `phone`…) needs no translation — its value is
 * already what the admin typed.
 */
const ENUM_LABELS: Record<string, Record<string, string>> = {
  gender: GENDER_LABELS,
  status: MEMBER_STATUS_LABELS,
};

/**
 * What to *show* for a value the import holds. Unknown codes are returned as-is rather than
 * hidden: a cell the file filled with garbage must stay visible — that is precisely what the
 * admin has to see to fix it.
 */
export function displayValue(fieldKey: string, value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  return ENUM_LABELS[fieldKey]?.[value] ?? value;
}

/** Same, but for a slot the import leaves empty — a recap reads better with a word than a blank. */
export function displayValueOrEmpty(fieldKey: string, value: string | null | undefined): string {
  return displayValue(fieldKey, value) || "vide";
}

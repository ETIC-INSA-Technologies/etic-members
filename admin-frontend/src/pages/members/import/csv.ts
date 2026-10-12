import type { MemberImportFieldSpec } from "../../../types/api";

/**
 * CSV reading and column mapping for the member-import utility.
 *
 * The file is parsed in the browser so the table can be shown and corrected without a
 * round trip; the server re-validates every value it is later sent (services/member_import).
 * The expected format is the one Google Workspace uses for its bulk user upload, so a
 * single file feeds both Google and ETIC Members — which is why the mapping works on
 * Google's header names ("First Name [Required]", "Mobile Phone"…) rather than ours.
 */

/** Files above this are not a member list — reading one would freeze the tab (decoded, then
 *  walked character by character) long before the row cap could say so. 500 members weigh a
 *  few dozen kilobytes. */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

/**
 * Decode a dropped file to text.
 *
 * `File.text()` always decodes as UTF-8, silently turning bytes it can't make sense of into
 * « � ». Excel, in a French locale, exports CSV as CP1252 by default — so « Noé Lefèvre » would
 * import as « No�  Lef�vre » with no error anywhere. So: decode strictly as UTF-8, and on
 * failure fall back to CP1252 — the two agree on all of ASCII, so a plain file reads the same
 * either way.
 */
export async function readCsvFile(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    // Not valid UTF-8 — almost certainly what Excel calls « CSV » on a French Windows.
    return new TextDecoder("windows-1252").decode(buffer);
  }
}

/**
 * Split CSV text into rows of cells (RFC 4180: quoted fields, "" escapes, embedded commas
 * and newlines). `delimiter` defaults to the one sniffed from the header line — Excel in a
 * French locale exports with semicolons, Google with commas.
 */
export function parseCsv(text: string, delimiter?: string): string[][] {
  // Strip the UTF-8 BOM Excel prepends, else the first header would read "﻿First Name".
  const input = text.replace(/^﻿/, "");
  const sep = delimiter ?? sniffDelimiter(input);

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];

    if (quoted) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          cell += '"'; // "" inside a quoted field is a literal quote
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }

    if (char === '"') {
      quoted = true;
    } else if (char === sep) {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      // Close the row on CR, LF or CRLF alike.
      if (char === "\r" && input[i + 1] === "\n") i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  // Drop blank lines: a trailing newline, or the empty lines Excel likes to append.
  return rows.filter((r) => r.some((value) => value.trim() !== ""));
}

/** Pick the separator the header line actually uses (comma, semicolon or tab). */
function sniffDelimiter(text: string): string {
  const header = text.split(/\r?\n/, 1)[0] ?? "";
  const counts = [",", ";", "\t"].map((sep) => ({
    sep,
    // Count only outside quotes, so a name like "Durand, Camille" doesn't win the vote.
    n: header.split('"').filter((_, i) => i % 2 === 0).join("").split(sep).length - 1,
  }));
  const best = counts.sort((a, b) => b.n - a.n)[0];
  return best.n > 0 ? best.sep : ",";
}

/** Serialise rows back to CSV text (used to build the downloadable sample file). */
export function toCsv(rows: string[][]): string {
  return rows
    .map((row) =>
      row
        .map((cell) => (/[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell))
        .join(","),
    )
    .join("\r\n");
}

/**
 * Compare two column headers the way a human would: Google annotates its headers
 * ("Email Address [Required]") and Excel adds stray case, accents and punctuation.
 * Everything but the letters and digits is noise here.
 */
export function normaliseHeader(header: string): string {
  return header
    .replace(/\[[^\]]*\]/g, " ") // drop Google's [Required] / [UPLOAD ONLY] annotations
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // strip accents: "Prénom" === "prenom"
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** A CSV column recognised as feeding an ETIC field. */
export interface MappedColumn {
  index: number;
  header: string;
  field: string;
  label: string;
  /** Position of this header in the field's preference list — lower wins (see {@link rowValues}). */
  rank: number;
}

export interface ColumnMapping {
  /** Recognised columns, in file order. Several may feed the same field. */
  recognised: MappedColumn[];
  /** Headers with no ETIC counterpart. They never fail the import — they are just unused. */
  ignored: string[];
  /** ETIC fields no column of this file fills. */
  missingFields: MemberImportFieldSpec[];
}

/**
 * Map a file's header row onto the ETIC fields.
 *
 * A field may accept several headers (Google spreads phone numbers over Mobile / Recovery /
 * Work / Home): the spec lists them in preference order, every matching column is kept, and
 * each one remembers its rank so {@link rowValues} can pick the best-ranked *filled* cell
 * for each member individually.
 */
export function mapColumns(headers: string[], fields: MemberImportFieldSpec[]): ColumnMapping {
  const recognised: MappedColumn[] = [];
  const ignored: string[] = [];
  const filled = new Set<string>();

  // Header -> (field, rank). The ETIC field name itself is always accepted ("first_name",
  // "birth_date"…) — that is what a file exported from ETIC Members would carry — and it
  // ranks last, behind every header the spec names explicitly.
  const specByHeader = new Map<string, { field: MemberImportFieldSpec; rank: number }>();
  for (const field of fields) {
    field.csv_headers.forEach((header, rank) => {
      const key = normaliseHeader(header);
      // First spec listing a header wins it, so two fields can't fight over one column.
      if (!specByHeader.has(key)) specByHeader.set(key, { field, rank });
    });
    const own = normaliseHeader(field.key);
    if (!specByHeader.has(own)) {
      specByHeader.set(own, { field, rank: field.csv_headers.length });
    }
  }

  headers.forEach((header, index) => {
    const match = specByHeader.get(normaliseHeader(header));
    if (!match) {
      ignored.push(header);
      return;
    }
    recognised.push({
      index,
      header,
      field: match.field.key,
      label: match.field.label,
      rank: match.rank,
    });
    filled.add(match.field.key);
  });

  return { recognised, ignored, missingFields: fields.filter((f) => !filled.has(f.key)) };
}

/**
 * Pull one member's values out of a CSV line. When several columns feed the same field, the
 * best-ranked column that actually carries a value for *this* member wins: a member with no
 * mobile but a work number still gets a phone.
 */
export function rowValues(
  cells: string[],
  mapping: ColumnMapping,
  fields: MemberImportFieldSpec[],
): Record<string, string | null> {
  const best = new Map<string, { rank: number; value: string }>();

  for (const column of mapping.recognised) {
    const value = (cells[column.index] ?? "").trim();
    if (!value) continue;
    const current = best.get(column.field);
    if (!current || column.rank < current.rank) {
      best.set(column.field, { rank: column.rank, value });
    }
  }

  const values: Record<string, string | null> = {};
  for (const field of fields) {
    const value = best.get(field.key)?.value ?? null;
    values[field.key] = value === null ? null : canonicalValue(field, value);
  }
  return values;
}

/**
 * The row's position, from the file's « Poste » cell: the id of the position bearing exactly that
 * name — when it is the only one, board positions included, and outside the board — or else the
 * name itself, which the server resolves or rejects with a reason (a board position, a typo, an
 * ambiguous name). The same rule as the server's: `positions` is *every* position, so a name a
 * board seat shares stays ambiguous here too. Never a guess: « membre si » is not « Membre SI ».
 */
export function resolvePositionCell(
  name: string | null | undefined,
  positions: { id: string; name: string; is_board: boolean }[],
): { position_id: string | null; position_name: string | null } {
  const cell = name?.trim() || null;
  if (cell === null) return { position_id: null, position_name: null };
  const matches = positions.filter((position) => position.name === cell);
  return matches.length === 1 && !matches[0].is_board
    ? { position_id: matches[0].id, position_name: null }
    : { position_id: null, position_name: cell };
}

/**
 * Turn what a human wrote into the value the column stores — « Mme » into « female ».
 *
 * A spreadsheet cell says « Mme », never « female »: that is the whole point of the aliases the
 * server ships with each field spec (`option_aliases`). Canonicalising here, as the file is read,
 * is what keeps the table honest — left as-is, « Mme » matches no option of the cell's `<select>`,
 * so the cell renders **blank**, and the row is flagged « Valeur invalide » for a value the server
 * would have accepted without blinking. An unknown value is returned untouched: it is a real error
 * and must stay visible (see `CellInput`).
 */
export function canonicalValue(field: MemberImportFieldSpec, value: string): string {
  if (field.kind !== "enum") return value;
  return field.option_aliases?.[value.trim().toLowerCase()] ?? value;
}

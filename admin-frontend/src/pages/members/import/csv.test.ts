import { describe, expect, it } from "vitest";
import { canonicalValue, mapColumns, normaliseHeader, parseCsv, readCsvFile, resolvePositionCell, rowValues, toCsv } from "./csv";
import { findDuplicates, rowErrors, rowSignature, validateRow } from "./validate";
import type { MemberImportFieldSpec, MemberImportRowIn } from "../../../types/api";

const keysOf = (rows: MemberImportRowIn[]) => findDuplicates(rows).keys;
const emailsOf = (rows: MemberImportRowIn[]) => findDuplicates(rows).emails;

/** The subset of the served schema these tests exercise (same shape as /members/import/schema). */
const FIELDS: MemberImportFieldSpec[] = [
  {
    key: "email",
    label: "E-mail",
    required: true,
    kind: "email",
    max_length: 320,
    options: null,
    option_aliases: null,
    help: null,
    csv_headers: ["Email Address", "Email"],
  },
  {
    key: "first_name",
    label: "Prénom",
    required: false,
    kind: "text",
    max_length: 255,
    options: null,
    option_aliases: null,
    help: null,
    csv_headers: ["First Name", "Prénom"],
  },
  {
    key: "phone",
    label: "Téléphone",
    required: false,
    kind: "phone",
    max_length: 30,
    options: null,
    option_aliases: null,
    help: null,
    csv_headers: ["Mobile Phone", "Recovery Phone", "Work Phone"],
  },
  {
    key: "status",
    label: "Statut",
    required: false,
    kind: "enum",
    max_length: null,
    options: ["active", "alumni", "disabled"],
    option_aliases: null,
    help: null,
    csv_headers: ["Status"],
  },
  {
    key: "gender",
    label: "Civilité",
    required: false,
    kind: "enum",
    max_length: null,
    options: ["male", "female"],
    // Served with the spec, so the browser canonicalises the cell exactly as the server would.
    option_aliases: { male: "male", m: "male", mme: "female", female: "female" },
    help: null,
    csv_headers: ["Civilité", "Genre"],
  },
];

describe("parseCsv", () => {
  it("reads quoted fields, escaped quotes and embedded separators", () => {
    const rows = parseCsv('a,b\n"Durand, Camille","say ""hi"""');
    expect(rows).toEqual([
      ["a", "b"],
      ["Durand, Camille", 'say "hi"'],
    ]);
  });

  it("handles CRLF, a UTF-8 BOM and trailing blank lines", () => {
    const rows = parseCsv("﻿First Name,Email\r\nCamille,c@etic-insa.com\r\n\r\n");
    expect(rows).toEqual([
      ["First Name", "Email"],
      ["Camille", "c@etic-insa.com"],
    ]);
  });

  it("sniffs the semicolon separator Excel writes in a French locale", () => {
    expect(parseCsv("First Name;Email\nCamille;c@etic-insa.com")).toEqual([
      ["First Name", "Email"],
      ["Camille", "c@etic-insa.com"],
    ]);
  });

  it("is not fooled by a comma inside a quoted header cell", () => {
    // The delimiter vote must ignore what is inside quotes, else this file reads as CSV.
    expect(parseCsv('"Name, full";Email\nCamille;c@etic-insa.com')[1]).toEqual([
      "Camille",
      "c@etic-insa.com",
    ]);
  });

  it("round-trips through toCsv", () => {
    const rows = [
      ["First Name", "Note"],
      ["Camille", 'a, b "c"'],
    ];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });
});

describe("normaliseHeader", () => {
  it("drops Google's bracketed annotations, case and accents", () => {
    expect(normaliseHeader("Email Address [Required]")).toBe("email address");
    expect(normaliseHeader("Recovery Phone [MUST BE IN THE E.164 FORMAT]")).toBe("recovery phone");
    expect(normaliseHeader("Prénom")).toBe("prenom");
    expect(normaliseHeader("first_name")).toBe("first name");
  });
});

describe("mapColumns", () => {
  it("recognises Google headers and lists the rest as ignored", () => {
    const mapping = mapColumns(
      ["First Name [Required]", "Email Address [Required]", "Password [Required]", "Department"],
      FIELDS,
    );

    expect(mapping.recognised.map((c) => c.field)).toEqual(["first_name", "email"]);
    // An unknown column must never fail the import — it is simply unused.
    expect(mapping.ignored).toEqual(["Password [Required]", "Department"]);
    // The fields this file leaves empty, so the UI can say so.
    expect(mapping.missingFields.map((f) => f.key)).toEqual(["phone", "status", "gender"]);
  });
});

describe("rowValues", () => {
  const headers = ["Email Address", "Mobile Phone", "Work Phone", "Department"];
  const mapping = mapColumns(headers, FIELDS);

  it("prefers the best-ranked phone column", () => {
    const values = rowValues(["c@etic-insa.com", "0612345678", "0102030405", "ETIC"], mapping, FIELDS);
    expect(values.phone).toBe("0612345678"); // Mobile Phone outranks Work Phone
  });

  it("falls back to the next column when the preferred one is empty for that member", () => {
    const values = rowValues(["c@etic-insa.com", "", "0102030405", "ETIC"], mapping, FIELDS);
    expect(values.phone).toBe("0102030405");
  });

  it("leaves an unfilled field null and never carries an ignored column over", () => {
    const values = rowValues(["c@etic-insa.com", "", "", "ETIC"], mapping, FIELDS);
    expect(values).toEqual({
      email: "c@etic-insa.com",
      first_name: null,
      phone: null,
      status: null,
      gender: null,
    });
  });
});

describe("canonicalValue", () => {
  const gender = FIELDS.find((f) => f.key === "gender")!;

  it("maps what a human writes onto what the column stores", () => {
    // A spreadsheet cell says « Mme », never « female ». Left as-is it matched no option of the
    // cell's <select>, which therefore rendered blank — a row that *looked* like it had no
    // civility, yet was flagged « Valeur invalide » for one the server accepts.
    expect(canonicalValue(gender, "Mme")).toBe("female");
    expect(canonicalValue(gender, " M ")).toBe("male");
    expect(canonicalValue(gender, "female")).toBe("female");
  });

  it("leaves a genuinely unknown value untouched, so the error stays visible", () => {
    expect(canonicalValue(gender, "Autre")).toBe("Autre");
  });

  it("and validateRow accepts the aliases, exactly as the server does", () => {
    expect(validateRow({ email: "c@etic-insa.com", gender: "Mme" }, FIELDS).gender).toBeUndefined();
    expect(validateRow({ email: "c@etic-insa.com", gender: "Autre" }, FIELDS).gender).toBeDefined();
  });
});

describe("validateRow", () => {
  it("requires the e-mail and checks each field's format", () => {
    expect(validateRow({ email: "" }, FIELDS).email).toBe("Champ obligatoire.");
    expect(validateRow({ email: "nope" }, FIELDS).email).toBeDefined();
    expect(validateRow({ email: "c@etic-insa.com", phone: "abc" }, FIELDS).phone).toBeDefined();
    expect(validateRow({ email: "c@etic-insa.com", status: "retraité" }, FIELDS).status).toBeDefined();
  });

  it("enforces the database column widths", () => {
    const errors = validateRow({ email: "c@etic-insa.com", first_name: "x".repeat(256) }, FIELDS);
    expect(errors.first_name).toContain("Trop long");
  });

  it("accepts a valid row", () => {
    const errors = validateRow(
      { email: "c@etic-insa.com", first_name: "Camille", phone: "06 12 34 56 78", status: "active" },
      FIELDS,
    );
    expect(errors).toEqual({});
  });
});

describe("rowErrors", () => {
  const row = (values: Record<string, string | null>, mode: MemberImportRowIn["mode"] = "import") =>
    ({ key: "a", mode, values, position_id: null, position_name: null }) as MemberImportRowIn;

  it("returns the same object for an untouched line, and recomputes for a new one", () => {
    const line = row({ email: "nope" });
    const first = rowErrors(line, FIELDS);
    expect(first.email).toBeDefined();
    expect(rowErrors(line, FIELDS)).toBe(first);
    expect(rowErrors({ ...line, values: { email: "c@etic-insa.com" } }, FIELDS).email).toBeUndefined();
  });

  it("reports nothing on an ignored line", () => {
    expect(rowErrors(row({ email: "" }, "skip"), FIELDS)).toEqual({});
  });
});

describe("findDuplicates keys", () => {
  const row = (key: string, email: string, mode: MemberImportRowIn["mode"] = "import") => ({
    key,
    mode,
    values: { email },
    position_id: null,
    position_name: null,
  });

  it("flags every row sharing an e-mail, case-insensitively", () => {
    const keys = keysOf([
      row("a", "dup@etic-insa.com"),
      row("b", "DUP@etic-insa.com"),
      row("c", "other@etic-insa.com"),
    ]);
    expect(keys).toEqual(new Set(["a", "b"]));
  });

  it("ignores skipped rows: an excluded line cannot duplicate anything", () => {
    const keys = keysOf([
      row("a", "dup@etic-insa.com"),
      row("b", "dup@etic-insa.com", "skip"),
    ]);
    expect(keys.size).toBe(0);
  });
});

/**
 * These two checks decide how much of a server verdict survives an edit. Get them wrong in one
 * direction and the table keeps showing a verdict that no longer applies (it would announce
 * « Mise à jour de Camille Durand » for an address since retyped); get them wrong in the other and
 * every line loses its verdict on every keystroke, which is what used to make the whole table
 * briefly claim « Création » on lines that were about to update an existing member.
 */
describe("verdict freshness signatures", () => {
  const row = (
    key: string,
    values: Record<string, string | null>,
    mode: MemberImportRowIn["mode"] = "import",
    position_id: string | null = null,
  ): MemberImportRowIn => ({ key, mode, values, position_id, position_name: null });

  it("rowSignature changes when the line's own content changes", () => {
    const before = row("a", { email: "c@etic-insa.com", phone: "0612345678" });
    const sameContent = row("a", { email: "c@etic-insa.com", phone: "0612345678" });
    const edited = row("a", { email: "c@etic-insa.com", phone: "0698765432" });
    const ignored = row("a", { email: "c@etic-insa.com", phone: "0612345678" }, "skip");

    expect(rowSignature(before)).toBe(rowSignature(sameContent));
    expect(rowSignature(before)).not.toBe(rowSignature(edited));
    // Ignoring a line changes what the server would say about it.
    expect(rowSignature(before)).not.toBe(rowSignature(ignored));
    // So does choosing a position: the member may already hold another one this year.
    const placed = row("a", { email: "c@etic-insa.com", phone: "0612345678" }, "import", "p-1");
    expect(rowSignature(before)).not.toBe(rowSignature(placed));
  });

  it("duplicatedEmails only tracks the e-mails that sit on more than one line", () => {
    const rows = [
      row("a", { email: "a@etic-insa.com", first_name: "Camille" }),
      row("b", { email: "b@etic-insa.com" }),
    ];
    // Nothing here is duplicated, so nothing about these lines constrains the others: renaming,
    // ignoring or even deleting a line that duplicates nobody must leave every verdict standing.
    expect(emailsOf(rows).size).toBe(0);
    expect(
      emailsOf([row("a", { email: "a@etic-insa.com", first_name: "Camille-Rose" })]).size,
    ).toBe(0);
    expect(emailsOf([row("a", { email: "a@etic-insa.com" }, "skip")]).size).toBe(0);
  });

  it("a duplicate appearing or disappearing changes it for that e-mail only", () => {
    const other = row("c", { email: "other@etic-insa.com" });
    const one = [row("a", { email: "dup@etic-insa.com" }), other];
    const two = [...one, row("b", { email: "DUP@etic-insa.com" })];

    // Line "a" is untouched, yet it has just become a duplicate: its verdict cannot be kept.
    expect(rowSignature(one[0])).toBe(rowSignature(two[0]));
    expect(emailsOf(one).has("dup@etic-insa.com")).toBe(false);
    // Case-insensitive, exactly like the server's own duplicate hunt.
    expect(emailsOf(two)).toEqual(new Set(["dup@etic-insa.com"]));

    // Ignoring one of the two resolves the duplicate, which concerns both lines — and only them:
    // "other" reads the same answer before and after, so its verdict stands.
    const resolved = [...one, row("b", { email: "DUP@etic-insa.com" }, "skip")];
    expect(emailsOf(resolved).size).toBe(0);
    expect(emailsOf(two).has("other@etic-insa.com")).toBe(
      emailsOf(resolved).has("other@etic-insa.com"),
    );
  });
});

describe("readCsvFile", () => {
  it("reads a UTF-8 file", async () => {
    const file = new File(["Prénom\nNoé"], "membres.csv", { type: "text/csv" });
    expect(await readCsvFile(file)).toBe("Prénom\nNoé");
  });

  it("falls back to CP1252 — what French Excel calls « CSV »", async () => {
    // « Prénom;Noé » encoded the way Excel writes it on a French Windows: the accented
    // characters are single CP1252 bytes, which are not valid UTF-8. Decoded as UTF-8 they
    // would come out as « Pr�nom », and that is what would land in the members table.
    const cp1252 = new Uint8Array([
      0x50, 0x72, 0xe9, 0x6e, 0x6f, 0x6d, 0x3b, 0x4e, 0x6f, 0xe9,
    ]);
    const file = new File([cp1252], "membres.csv", { type: "text/csv" });

    const text = await readCsvFile(file);
    expect(text).toBe("Prénom;Noé");
    expect(text).not.toContain("\uFFFD");
  });
});

describe("resolvePositionCell", () => {
  const positions = [
    { id: "p-si", name: "Membre SI", is_board: false },
    { id: "p-m1", name: "Membre", is_board: false },
    { id: "p-m2", name: "Membre", is_board: false },
    { id: "p-pres", name: "Président", is_board: true },
    { id: "p-tres-ca", name: "Trésorerie", is_board: true },
    { id: "p-tres", name: "Trésorerie", is_board: false },
  ];

  it("matches the exact name only, trimmed", () => {
    expect(resolvePositionCell("  Membre SI ", positions)).toEqual({
      position_id: "p-si",
      position_name: null,
    });
    // Not the exact name: left to the server, which says why — never guessed.
    expect(resolvePositionCell("membre si", positions)).toEqual({
      position_id: null,
      position_name: "membre si",
    });
  });

  it("keeps an ambiguous name as a name", () => {
    expect(resolvePositionCell("Membre", positions)).toEqual({
      position_id: null,
      position_name: "Membre",
    });
  });

  it("resolves a board seat like any position, and counts it for ambiguity", () => {
    expect(resolvePositionCell("Président", positions)).toEqual({
      position_id: "p-pres",
      position_name: null,
    });
    // One board seat and one ordinary position share the name: ambiguous, as server-side.
    expect(resolvePositionCell("Trésorerie", positions)).toEqual({
      position_id: null,
      position_name: "Trésorerie",
    });
  });

  it("an empty cell is the neutral choice", () => {
    expect(resolvePositionCell(null, positions)).toEqual({ position_id: null, position_name: null });
    expect(resolvePositionCell("  ", positions)).toEqual({ position_id: null, position_name: null });
  });
});

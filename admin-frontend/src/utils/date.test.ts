import { describe, expect, it } from "vitest";

import { formatDate, formatDateTime, formatDateTimeLong, formatTimestamp } from "./date";

/**
 * The exact French output depends on the Node build's ICU data, so asserting
 * "5 juillet 2026" would break on an environment change rather than on a bug.
 * What these helpers actually promise — and what the pages rely on — is the
 * null/fallback/passthrough contract, which is locale-independent.
 */
const formatters = [
  ["formatDate", formatDate],
  ["formatDateTime", formatDateTime],
  ["formatTimestamp", formatTimestamp],
  ["formatDateTimeLong", formatDateTimeLong],
] as const;

describe.each(formatters)("%s", (_name, format) => {
  it("returns the default dash for a null, undefined or empty input", () => {
    expect(format(null)).toBe("—");
    expect(format(undefined)).toBe("—");
    expect(format("")).toBe("—");
  });

  it("honours a custom fallback", () => {
    expect(format(null, "jamais")).toBe("jamais");
  });

  it("echoes an unparseable value back instead of rendering 'Invalid Date'", () => {
    expect(format("pas-une-date")).toBe("pas-une-date");
  });

  it("renders something other than the fallback for a valid ISO instant", () => {
    const rendered = format("2026-07-05T14:30:12Z");
    expect(rendered).not.toBe("—");
    expect(rendered).not.toBe("2026-07-05T14:30:12Z");
    expect(rendered).not.toMatch(/Invalid Date/);
  });
});

describe("formatDate vs formatTimestamp", () => {
  it("only the timestamp variants carry a time", () => {
    const iso = "2026-07-05T14:30:12Z";
    expect(formatDate(iso)).not.toMatch(/\d:\d/);
    expect(formatTimestamp(iso)).toMatch(/\d:\d/);
  });
});

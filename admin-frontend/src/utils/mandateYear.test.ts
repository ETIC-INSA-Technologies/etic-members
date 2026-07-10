import { describe, expect, it } from "vitest";

import {
  compareMandateYearsDesc,
  getCurrentMandateYear,
  isValidMandateYear,
} from "./mandateYear";

// Built with the local-time constructor, as the helper reads local getFullYear/getMonth/getDate.
const on = (year: number, month: number, day: number) => new Date(year, month - 1, day);

describe("getCurrentMandateYear", () => {
  it("starts the new mandate on the changeover day itself", () => {
    // Default changeover is 1 April: the 1st already belongs to the new mandate.
    expect(getCurrentMandateYear(on(2026, 4, 1))).toBe("2026-2027");
  });

  it("still reports the previous mandate the day before changeover", () => {
    expect(getCurrentMandateYear(on(2026, 3, 31))).toBe("2025-2026");
  });

  it("spans the new year without rolling over", () => {
    // January 2027 is still inside the mandate that began in April 2026.
    expect(getCurrentMandateYear(on(2027, 1, 15))).toBe("2026-2027");
    expect(getCurrentMandateYear(on(2026, 12, 31))).toBe("2026-2027");
  });

  it("honours a custom changeover date", () => {
    // With a 1st September changeover, August is still the previous mandate.
    expect(getCurrentMandateYear(on(2026, 8, 31), "09-01")).toBe("2025-2026");
    expect(getCurrentMandateYear(on(2026, 9, 1), "09-01")).toBe("2026-2027");
  });
});

describe("isValidMandateYear", () => {
  it("accepts consecutive years", () => {
    expect(isValidMandateYear("2026-2027")).toBe(true);
    expect(isValidMandateYear("  2026-2027 ")).toBe(true);
  });

  it("rejects a non-consecutive span", () => {
    expect(isValidMandateYear("2026-2028")).toBe(false);
    expect(isValidMandateYear("2027-2026")).toBe(false);
  });

  it("rejects malformed shapes", () => {
    expect(isValidMandateYear("2026")).toBe(false);
    expect(isValidMandateYear("26-27")).toBe(false);
    expect(isValidMandateYear("2026/2027")).toBe(false);
    expect(isValidMandateYear("")).toBe(false);
  });
});

describe("compareMandateYearsDesc", () => {
  it("sorts most recent first", () => {
    const sorted = ["2024-2025", "2026-2027", "2025-2026"].sort(compareMandateYearsDesc);
    expect(sorted).toEqual(["2026-2027", "2025-2026", "2024-2025"]);
  });

  it("pushes malformed values last rather than throwing", () => {
    const sorted = ["oops", "2026-2027"].sort(compareMandateYearsDesc);
    expect(sorted).toEqual(["2026-2027", "oops"]);
  });
});

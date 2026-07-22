import { describe, expect, it } from "vitest";

import { formatPhoneDisplay } from "./phone";

describe("formatPhoneDisplay", () => {
  it("formats a French metropolitan number in national format", () => {
    expect(formatPhoneDisplay("+33655189245")).toBe("06 55 18 92 45");
    expect(formatPhoneDisplay("+33123456789")).toBe("01 23 45 67 89");
  });

  it("returns non-French numbers unchanged", () => {
    expect(formatPhoneDisplay("+14155552671")).toBe("+14155552671");
    expect(formatPhoneDisplay("+590590123456")).toBe("+590590123456"); // Guadeloupe (+590)
  });

  it("handles empty/nullish values", () => {
    expect(formatPhoneDisplay("")).toBe("");
    expect(formatPhoneDisplay(null)).toBe("");
    expect(formatPhoneDisplay(undefined)).toBe("");
  });

  it("leaves a malformed +33 value untouched rather than mis-grouping it", () => {
    expect(formatPhoneDisplay("+3312345")).toBe("+3312345");
  });
});

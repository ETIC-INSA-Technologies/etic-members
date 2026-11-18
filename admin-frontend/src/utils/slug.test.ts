import { describe, expect, it } from "vitest";

import { toSnakeCode, toSnakeCodeInput } from "./slug";

// The backend rejects any code that isn't `^[a-z0-9_]+$` with a 422, so the real
// contract this helper must honour is: whatever a human types, the output matches.
const BACKEND_CODE_PATTERN = /^[a-z0-9_]+$/;

describe("toSnakeCode", () => {
  it("folds accents and punctuation to snake_case", () => {
    expect(toSnakeCode("Pôle Événementiel")).toBe("pole_evenementiel");
    expect(toSnakeCode("Communication & Design")).toBe("communication_design");
  });

  it("collapses runs of separators instead of repeating underscores", () => {
    expect(toSnakeCode("Trésorier   —  Adjoint")).toBe("tresorier_adjoint");
  });

  it("trims leading and trailing separators", () => {
    expect(toSnakeCode("  !Bureau!  ")).toBe("bureau");
  });

  it("leaves an already-valid code untouched", () => {
    expect(toSnakeCode("secretaire_general")).toBe("secretaire_general");
  });

  it.each([
    "Pôle Événementiel",
    "Communication & Design",
    "  !Bureau!  ",
    "Trésorier — Adjoint",
    "Résumé 2026",
    "ÉTIC/INSA",
  ])("produces a code the backend accepts: %s", (input) => {
    expect(toSnakeCode(input)).toMatch(BACKEND_CODE_PATTERN);
  });

  it("returns an empty string when nothing survives folding", () => {
    // The caller must treat this as "no code" — it would be a 422 if submitted.
    expect(toSnakeCode("!!!")).toBe("");
    expect(toSnakeCode("   ")).toBe("");
  });
});

describe("toSnakeCodeInput", () => {
  it("keeps a trailing separator so the next keystroke can follow it", () => {
    expect(toSnakeCodeInput("pole_")).toBe("pole_");
    expect(toSnakeCodeInput("pole-")).toBe("pole_");
    expect(toSnakeCodeInput("pole ")).toBe("pole_");
  });

  it("lets a code with separators be typed one key at a time", () => {
    let value = "";
    for (const key of "Pôle-Com x") value = toSnakeCodeInput(value + key);
    expect(value).toBe("pole_com_x");
  });

  it("drops leading separators and collapses runs", () => {
    expect(toSnakeCodeInput("_-a__-b")).toBe("a_b");
  });
});

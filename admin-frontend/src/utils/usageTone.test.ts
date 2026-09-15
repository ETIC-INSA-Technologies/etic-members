import { describe, expect, it } from "vitest";
import { usageTone } from "./usageTone";

describe("usageTone", () => {
  it("reste normal sous 80 %, avertit dès 80 %, alerte dès 90 %", () => {
    expect(usageTone(0)).toBe("ok");
    expect(usageTone(0.79)).toBe("ok");
    expect(usageTone(0.8)).toBe("warn");
    expect(usageTone(0.89)).toBe("warn");
    expect(usageTone(0.9)).toBe("danger");
    expect(usageTone(2.1)).toBe("danger");
  });

  it("est neutre sans mesure", () => {
    expect(usageTone(null)).toBe("neutral");
    expect(usageTone(undefined)).toBe("neutral");
    expect(usageTone(Number.NaN)).toBe("neutral");
  });
});

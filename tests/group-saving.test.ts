import { describe, it, expect } from "vitest";
import { groupSavingOf } from "../src/lib/services/documents";

/** The "You saved" figure of a price-group bill (modules/pricing.md). */
describe("price-group saving", () => {
  const normal = new Map([[1, "60.0000"], [2, "35.0000"]]);
  it("is the normal price less what each line cost", () => {
    expect(groupSavingOf([{ variationId: 1, quantity: "2.0000", lineTotal: "100.0000" }, { variationId: 2, quantity: "3.0000", lineTotal: "90.0000" }], normal).toFixed(2)).toBe("35.00");
  });
  it("never counts a dearer line or an unknown item against it", () => {
    expect(groupSavingOf([{ variationId: 1, quantity: "1.0000", lineTotal: "80.0000" }, { variationId: 9, quantity: "1.0000", lineTotal: "10.0000" }], normal).toFixed(2)).toBe("0.00");
  });
});

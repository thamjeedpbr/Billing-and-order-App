import { describe, expect, it } from "vitest";
import Decimal from "decimal.js";
import { profitPercent } from "@/lib/profit";

describe("profitPercent", () => {
  it("is the margin over purchase", () => expect(profitPercent(new Decimal(150), new Decimal(100))).toBe("50.0000"));
  it("is 0 with no purchase price", () => expect(profitPercent(new Decimal(10), new Decimal(0))).toBe("0.0000"));
  it("is held at 999.9999 so numeric(7,4) fits", () => expect(profitPercent(new Decimal(50), new Decimal(1))).toBe("999.9999"));
  it("goes negative down to -100", () => expect(profitPercent(new Decimal(0), new Decimal(10))).toBe("-100.0000"));
});

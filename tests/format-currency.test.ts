import { describe, expect, it } from "vitest";
import { asciiMoney, displayCurrency, money, placeSymbol } from "@/lib/format";
import { COUNTRIES } from "@/lib/countries-data";

// amounts print with the business's currency symbol, on the side Settings › Business says (lib/format.ts)
describe("currency symbol", () => {
  it("defaults to rupees, before the amount, in lakh grouping", () => {
    expect(displayCurrency()).toEqual({ code: "INR", symbol: "₹", placement: "before" });
    expect(money(123456.5)).toBe("₹1,23,456.50");
    expect(asciiMoney(1234)).toBe("Rs. 1,234.00");
  });

  it("keeps an Arabic symbol apart from the digits so it can't swap sides", () => {
    const s = placeSymbol("100.00", "ر.س", "before");
    expect(s).toBe("⁨ر.س⁩ 100.00");
    expect(placeSymbol("100.00", "ر.س", "after")).toBe("100.00 ⁨ر.س⁩");
  });

  it("the Saudi ﷼ sign is kept apart and spaced too", () => {
    expect(placeSymbol("100.00", "\ufdfc", "before")).toBe("\u2068\ufdfc\u2069\u00a0100.00");
  });

  it("a new Saudi business gets the official riyal sign ⃁ (U+20C1)", () => {
    expect(COUNTRIES.find((c) => c.code === "SA")?.currencySymbol).toBe("⃁");
  });

  it("puts a space after a symbol of letters, none after a sign", () => {
    expect(placeSymbol("5.00", "SAR", "before")).toBe("SAR 5.00");
    expect(placeSymbol("5.00", "$", "before")).toBe("$5.00");
    expect(placeSymbol("5.00", "⃁", "before")).toBe("⃁5.00");
    expect(placeSymbol("5.00", "€", "after")).toBe("5.00 €");
  });

  it("a symbol passed in wins over the business's", () => {
    expect(money(10, "د.إ")).toContain("د.إ");
  });
});

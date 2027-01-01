import { describe, it, expect } from "vitest";
import { D, billMath } from "../src/components/pos/types";
import { computeTotals } from "../src/lib/services/documents";

/** The counter's bill discount (Classic cart, Simple pay sheet) must show what the server will charge. */
describe("billMath", () => {
  const show = (sub: string, type: "" | "fixed" | "percentage", value: string, round = false) => {
    const r = billMath(D(sub), type, value, round);
    return [r.disc.toFixed(2), r.total.toFixed(2)];
  };
  it("takes money or a percentage off, rounds to whole when the shop does", () => {
    expect(show("450", "fixed", "20")).toEqual(["20.00", "430.00"]);
    expect(show("450", "percentage", "10")).toEqual(["45.00", "405.00"]);
    expect(show("99.90", "percentage", "7.5", true)).toEqual(["7.49", "92.00"]);
    expect(show("450", "fixed", "")).toEqual(["0.00", "450.00"]);
    expect(show("50", "fixed", "80")[1]).toBe("0.00"); // never below zero; the server refuses it
  });
  it("agrees with the server's total", () => {
    for (const [type, value, round] of [["fixed", "20", false], ["percentage", "12.5", false], ["percentage", "33.33", true]] as const) {
      const line = { lineTotal: "333.35", lineTax: "0", taxRate: "0", taxBreakup: [] } as unknown as Parameters<typeof computeTotals>[0][number];
      const server = computeTotals([line], { discountType: type, discountValue: Number(value), shippingCharges: 0, roundToWhole: round } as Parameters<typeof computeTotals>[1]);
      expect(Number(billMath(D("333.35"), type, value, round).total)).toBe(Number(server.grandTotal));
    }
  });
});

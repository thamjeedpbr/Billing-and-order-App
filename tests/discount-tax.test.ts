import { describe, it, expect } from "vitest";
import { computeTotals, taxDiscountFactor, type ComputedLine } from "../src/lib/services/documents";

/** A line at 18% GST (CGST 9 + SGST 9), `inc` tax-inclusive for the whole line. */
const line = (inc: number): ComputedLine => {
  const tax = (inc * 18) / 118;
  return {
    lineNo: 1, variationId: 1, description: null, note: null, unitId: null, quantity: "1", unitPriceBeforeDiscount: String(inc), lineDiscountType: null, lineDiscountValue: "0",
    unitPriceExc: (inc - tax).toFixed(4), taxCategoryId: 1, taxRate: "18", unitTax: tax.toFixed(4),
    taxBreakup: [{ component: "CGST", rate: 9, amount: (tax / 2).toFixed(4) }, { component: "SGST", rate: 9, amount: (tax / 2).toFixed(4) }],
    unitPriceInc: String(inc), lineTotal: String(inc), lineTax: tax.toFixed(4), lineExc: (inc - tax).toFixed(4), lotNumber: null, mfgDate: null, expiryDate: null, sellPriceInc: null,
  } as ComputedLine;
};

describe("bill-level discount and GST (§15(3))", () => {
  it("lowers the tax by the discount's share; the grand total is unchanged", () => {
    const t = computeTotals([line(1180)], { discountType: "fixed", discountValue: 118 });
    expect(Number(t.grandTotal)).toBe(1062);
    expect(Number(t.taxAmount)).toBeCloseTo(162, 4); // 180 × (1 − 118/1180)
    expect(t.taxBreakup.reduce((a, c) => a + Number(c.amount), 0)).toBeCloseTo(162, 4);
    // taxable value after discount + tax = what the customer pays
    expect(1000 * 0.9 + Number(t.taxAmount)).toBeCloseTo(1062, 4);
  });
  it("percentage discounts too, and no discount leaves the tax alone", () => {
    expect(Number(computeTotals([line(1180)], { discountType: "percentage", discountValue: 10 }).taxAmount)).toBeCloseTo(162, 4);
    expect(Number(computeTotals([line(1180)], {}).taxAmount)).toBeCloseTo(180, 4);
  });
  it("a return on a bill from before keeps the old rule", () => {
    expect(Number(computeTotals([line(1180)], { discountType: "fixed", discountValue: 118, discountReducesTax: false }).taxAmount)).toBeCloseTo(180, 4);
  });
  it("taxDiscountFactor reads the share back from the stored figures", () => {
    const t = computeTotals([line(1180)], { discountType: "fixed", discountValue: 118 });
    expect(taxDiscountFactor(t, [{ quantity: "1", unitTax: line(1180).unitTax }]).toNumber()).toBeCloseTo(0.9, 4);
    expect(taxDiscountFactor({ taxAmount: "180" }, [{ quantity: "1", unitTax: line(1180).unitTax }]).toNumber()).toBeCloseTo(1, 4);
    expect(taxDiscountFactor({ taxAmount: "0" }, []).toNumber()).toBe(1);
  });
});

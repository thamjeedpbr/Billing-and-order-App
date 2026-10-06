import { describe, expect, it } from "vitest";
import { fyRange, normBillNo, supplierBillRule } from "@/lib/supplier-bill";

describe("supplier bill no. rule", () => {
  it("defaults: optional, unique", () => {
    expect(supplierBillRule({})).toEqual({ required: false, unique: true });
    expect(supplierBillRule(null)).toEqual({ required: false, unique: true });
    expect(supplierBillRule({ purchases: { supplier_bill: { required: true, unique: false } } })).toEqual({ required: true, unique: false });
  });
  it("FY range follows the business FY start month", () => {
    expect(fyRange("2026-10-06", 4)).toEqual({ from: "2026-04-01", to: "2027-04-01", label: "2026-27" });
    expect(fyRange("2027-03-31", 4)).toEqual({ from: "2026-04-01", to: "2027-04-01", label: "2026-27" });
    expect(fyRange("2027-04-01", 4).from).toBe("2027-04-01");
    expect(fyRange("2026-01-15", 1)).toEqual({ from: "2026-01-01", to: "2027-01-01", label: "2026-27" });
  });
  it("normalises bill numbers for comparison", () => {
    expect(normBillNo("  INV-12a ")).toBe("inv-12a");
    expect(normBillNo(null)).toBe("");
  });
});

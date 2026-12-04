import { describe, it, expect } from "vitest";
import { chargeSummary, monthsOf, nextPeriodStart, periodOf, type ChargeTerms } from "../src/lib/uae/charges";

/** docs/37 §12.6 — what a company on Quikpair's provider may send and owes for e-invoices. */
const terms = (o: Partial<ChargeTerms> = {}): ChargeTerms => ({ billing: "included", billsIncluded: 100, billsPer: "month", pricePerBill: "0.50", overLimit: "charge", warnPct: 80, ...o });
const counts = (sent: number, added = 0, paidForExtras = "0") => ({ sent, added, paidForExtras });

describe("UAE e-invoice charges", () => {
  it("names the period in the business's time zone", () => {
    const at = new Date("2026-12-31T21:30:00Z"); // 1 Jan 2027 01:30 in Dubai
    expect(periodOf(at, "Asia/Dubai", "month")).toBe("2027-01");
    expect(periodOf(at, "UTC", "month")).toBe("2026-12");
    expect(periodOf(at, "Asia/Dubai", "year")).toBe("2027");
    expect(monthsOf("2026-12")).toEqual(["2026-12"]);
    expect(monthsOf("2026")).toHaveLength(12);
    expect(nextPeriodStart("2026-12")).toBe("2027-01-01");
    expect(nextPeriodStart("2026-04")).toBe("2026-05-01");
    expect(nextPeriodStart("2026")).toBe("2027-01-01");
  });

  it("counts included + added, warns, then charges each extra", () => {
    expect(chargeSummary("2026-12", terms(), counts(50))).toMatchObject({ allowed: 100, extra: 0, state: "ok", usedPct: 50, due: "0.00", canSend: true });
    expect(chargeSummary("2026-12", terms(), counts(80))).toMatchObject({ state: "warn" });
    expect(chargeSummary("2026-12", terms(), counts(100))).toMatchObject({ state: "full", extra: 0, canSend: true });
    expect(chargeSummary("2026-12", terms(), counts(312, 200))).toMatchObject({ allowed: 300, extra: 12, extraCharge: "6.00", due: "6.00", state: "over" });
    expect(chargeSummary("2026-12", terms(), counts(312, 200, "4.00"))).toMatchObject({ due: "2.00" });
    expect(chargeSummary("2026-12", terms(), counts(312, 200, "10.00"))).toMatchObject({ due: "0.00" }); // overpaid is not negative
  });

  it("money is exact (no float drift)", () => {
    expect(chargeSummary("2026-12", terms({ pricePerBill: "0.1", billsIncluded: 0 }), counts(3)).extraCharge).toBe("0.30");
    expect(chargeSummary("2026-12", terms({ pricePerBill: "0.3333" }), counts(103)).extraCharge).toBe("1.00");
  });

  it("stops at the limit on hold, until bills are added", () => {
    expect(chargeSummary("2026-12", terms({ overLimit: "hold" }), counts(99))).toMatchObject({ canSend: true });
    expect(chargeSummary("2026-12", terms({ overLimit: "hold" }), counts(100))).toMatchObject({ canSend: false, state: "full", hold: true });
    expect(chargeSummary("2026-12", terms({ overLimit: "hold" }), counts(100, 50))).toMatchObject({ canSend: true, allowed: 150 });
  });

  it("charges every bill on per-bill, nothing on not charged", () => {
    expect(chargeSummary("2026-12", terms({ billing: "per_bill" }), counts(10))).toMatchObject({ included: 0, allowed: 0, extra: 10, extraCharge: "5.00", state: "ok", canSend: true });
    expect(chargeSummary("2026-12", terms({ billing: "per_bill" }), counts(10, 4))).toMatchObject({ extra: 6, extraCharge: "3.00" });
    expect(chargeSummary("2026-12", terms({ billing: "per_bill", overLimit: "hold" }), counts(0))).toMatchObject({ canSend: false });
    expect(chargeSummary("2026-12", terms({ billing: "none", overLimit: "hold" }), counts(5000))).toMatchObject({ allowed: null, due: "0.00", state: "free", canSend: true });
  });
});

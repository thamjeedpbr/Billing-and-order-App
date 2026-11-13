import { describe, it, expect } from "vitest";
import { cheapestCover, lateFee, quoteLine, quoteRental, rentalHours, spread } from "../src/lib/services/rental-pricing";

/** modules/rental.md §Pricing — the cheapest-cover solver and the order totals (pure). */
const H = 3600000;
const t0 = new Date("2026-11-01T08:00:00Z");
const at = (hours: number, mins = 0) => new Date(t0.getTime() + hours * H + mins * 60000);
const dayWeek = [{ tier: "day", hours: 24, price: 500 }, { tier: "week", hours: 168, price: 2500 }];

describe("rental pricing", () => {
  it("9 days with day ₹500 / week ₹2,500 → 1 week + 2 days = ₹3,500", () => {
    const c = cheapestCover(dayWeek, 9 * 24);
    expect(c.total).toBe("3500.00");
    expect(c.label).toBe("1 week + 2 days");
    expect(c.parts.map((p) => [p.tier, p.units])).toEqual([["week", 1], ["day", 2]]);
  });

  it("a week costs less than 7 days; 13 days is cheaper as 2 weeks", () => {
    expect(cheapestCover(dayWeek, 7 * 24).label).toBe("1 week");
    expect(cheapestCover(dayWeek, 13 * 24)).toMatchObject({ total: "5000.00", label: "2 weeks" });
  });

  it("hours → tiers: 26 hours with hour ₹100 / day ₹500 = 1 day + 2 hours; 30 hours = 2 days; 10 hours = 1 day (cheaper than 10 hours)", () => {
    const r = [{ tier: "hour", hours: 1, price: 100 }, { tier: "day", hours: 24, price: 500 }];
    expect(cheapestCover(r, 26)).toMatchObject({ total: "700.00", label: "1 day + 2 hours" });
    expect(cheapestCover(r, 30)).toMatchObject({ total: "1000.00", label: "2 days" });
    expect(cheapestCover(r, 10)).toMatchObject({ total: "500.00", label: "1 day" });
    expect(cheapestCover(r, 4)).toMatchObject({ total: "400.00", label: "4 hours" });
  });

  it("tie on money: fewer units, then larger tiers", () => {
    const r = [{ tier: "half_day", hours: 12, price: 250 }, { tier: "day", hours: 24, price: 500 }];
    expect(cheapestCover(r, 24).label).toBe("1 day");
  });

  it("grace minutes do not add a tier", () => {
    expect(rentalHours(t0, at(24, 20), 30)).toBe(24);
    expect(rentalHours(t0, at(24, 20), 0)).toBe(25);
    const q = quoteLine({ rates: [{ tier: "day", hours: 24, price: 500 }], start: t0, end: at(24, 20), qty: 1, insurance: false, graceMinutes: 30 });
    expect(q).toMatchObject({ rent: "500.00", label: "1 day" });
    const noGrace = quoteLine({ rates: [{ tier: "day", hours: 24, price: 500 }], start: t0, end: at(24, 20), qty: 1, insurance: false, graceMinutes: 0 });
    expect(noGrace).toMatchObject({ rent: "1000.00", label: "2 days" });
  });

  it("line: qty, insurance on the same tiers, override", () => {
    const r = [{ tier: "day", hours: 24, price: 500, insurancePrice: 50 }, { tier: "week", hours: 168, price: 2500, insurancePrice: 200 }];
    const q = quoteLine({ rates: r, start: t0, end: at(9 * 24), qty: 2, insurance: true });
    expect(q).toMatchObject({ rent: "7000.00", insurance: "600.00" });
    expect(quoteLine({ rates: r, start: t0, end: at(24), qty: 1, insurance: false, priceOverride: 400 })).toMatchObject({ rent: "400.00", computedRent: "500.00", insurance: "0.00" });
  });

  it("late fee: nothing within grace, the cover of the extra hours after it", () => {
    const r = [{ tier: "hour", hours: 1, price: 100 }, { tier: "day", hours: 24, price: 500 }];
    expect(lateFee(r, t0, at(0, 25), 1, 30).amount).toBe("0.00");
    expect(lateFee(r, t0, at(2, 10), 1, 30)).toMatchObject({ hours: 2, amount: "200.00" });
    expect(lateFee(r, t0, at(26), 3, 0)).toMatchObject({ amount: String((500 + 200) * 3) + ".00" });
  });

  it("order: discount on the pre-tax subtotal, then delivery and pickup", () => {
    const q = quoteRental({ lines: [{ rent: 3500, insurance: 500, deposit: 2000 }, { rent: 1000, insurance: 0, deposit: 0 }], discountType: "percentage", discountValue: 10, deliveryCharge: 200, pickupCharge: 100 });
    expect(q).toMatchObject({ subtotal: "5000.00", discount: "500.00", total: "4800.00", deposit: "2000.00" });
    expect(quoteRental({ lines: [{ rent: 100, insurance: 0 }], discountType: "fixed", discountValue: 500 }).discount).toBe("100.00");
  });

  it("spread shares to the paisa", () => {
    const parts = spread(100, [1, 1, 1]);
    expect(parts.map(String)).toEqual(["33.33", "33.33", "33.34"]);
  });
});

import { addonUnitPrice, longestTier } from "../src/lib/services/rental-pricing";
describe("add-on prices", () => {
  const H = { hour: 1, half_day: 12, day: 24, week: 168, fortnight: 360, month: 720 };
  const parts = [{ tier: "week", hours: 168 }, { tier: "day", hours: 24 }];
  it("free / flat / longest tier / smallest tier fallback", () => {
    expect(addonUnitPrice({ pricing: "free" }, parts, H)).toBe("0.00");
    expect(addonUnitPrice({ pricing: "flat", flatPrice: 75 }, parts, H)).toBe("75.00");
    expect(addonUnitPrice({ pricing: "tier", tierPrices: { day: 50, week: 200 } }, parts, H)).toBe("200.00");
    expect(addonUnitPrice({ pricing: "tier", tierPrices: { day: 50 } }, parts, H)).toBe("50.00");
    expect(addonUnitPrice({ pricing: "tier", tierPrices: { month: 900, fortnight: 500 } }, parts, H)).toBe("500.00");
    expect(longestTier(parts)).toBe("week");
  });
});

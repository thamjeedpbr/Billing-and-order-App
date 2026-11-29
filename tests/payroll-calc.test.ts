import { describe, expect, it } from "vitest";
import { calcPay, periodFor, dayCount, type PayRow } from "@/lib/payroll-calc";

const row = (o: Partial<PayRow> = {}): PayRow => ({
  effectiveFrom: "2026-01-01", basis: "monthly", rate: "3000", payCycle: "monthly", hoursPerDay: "8", dayRule: "calendar",
  overtimeRate: null, advanceRecovery: null, ...o,
});
const nov = { periodFrom: "2026-11-01", periodTo: "2026-11-30", joinedOn: null, leftOn: null };

describe("payroll maths (docs/32 §7.2)", () => {
  it("a whole month is exactly the monthly rate; a joiner is paid their share of the month", () => {
    expect(calcPay({ ...nov, pay: [row()] })!.gross).toBe("3000.00");
    // joined on the 21st: 10 of 30 days
    const j = calcPay({ ...nov, joinedOn: "2026-11-21", pay: [row()] })!;
    expect(j.gross).toBe("1000.00");
    expect(j.employedDays).toBe(10);
    // left on 14 Feb (28 days): 14/28 = half
    expect(calcPay({ periodFrom: "2026-02-01", periodTo: "2026-02-28", joinedOn: null, leftOn: "2026-02-14", pay: [row()] })!.gross).toBe("1500.00");
    // fixed 30: 14 days of February = 14/30
    expect(calcPay({ periodFrom: "2026-02-01", periodTo: "2026-02-28", joinedOn: null, leftOn: "2026-02-14", pay: [row({ dayRule: "fixed_30" })] })!.gross).toBe("1400.00");
    // not employed in the period, or no pay set yet: nothing
    expect(calcPay({ ...nov, joinedOn: "2026-12-01", pay: [row()] })).toBeNull();
    expect(calcPay({ ...nov, pay: [row({ effectiveFrom: "2026-12-01" })] })).toBeNull();
  });

  it("daily, hourly, weekly and yearly pay", () => {
    const d = calcPay({ ...nov, pay: [row({ basis: "daily", rate: "100" })] })!;
    expect(d.units).toBe("30"); expect(d.gross).toBe("3000.00");
    expect(calcPay({ ...nov, units: 24, pay: [row({ basis: "daily", rate: "100" })] })!.gross).toBe("2400.00");
    expect(calcPay({ ...nov, units: "100.5", pay: [row({ basis: "hourly", rate: "20" })] })!.gross).toBe("2010.00");
    expect(calcPay({ periodFrom: "2026-11-23", periodTo: "2026-11-29", joinedOn: null, leftOn: null, pay: [row({ basis: "weekly", rate: "700", payCycle: "weekly" })] })!.gross).toBe("700.00");
    expect(calcPay({ ...nov, pay: [row({ basis: "yearly", rate: "36000" })] })!.gross).toBe("3000.00");
  });

  it("a raise in the middle of the month pays each part at its own rate", () => {
    const r = calcPay({ ...nov, pay: [row(), row({ effectiveFrom: "2026-11-16", rate: "3600" })] })!;
    // 15 days at 3000/30 + 15 days at 3600/30
    expect(r.gross).toBe("3300.00");
    expect(r.parts.filter((p) => p.type === "basic")).toHaveLength(2);
    expect(r.rate).toBe("3600.00");
  });

  it("allowances, overtime, unpaid leave, extras and deductions", () => {
    const r = calcPay({
      ...nov, pay: [row()], unpaidDays: 3, overtimeHours: 10,
      allowances: [{ name: "Housing", calc: "fixed", amount: "600", startsOn: null, endsOn: null }, { name: "Transport", calc: "percent_of_basic", amount: "10", startsOn: null, endsOn: null }],
      items: [{ kind: "earning", name: "Bonus", amount: "200", startsOn: null, endsOn: null }, { kind: "deduction", name: "Mess", amount: "150", startsOn: null, endsOn: null }, { kind: "deduction", name: "Old", amount: "99", startsOn: null, endsOn: "2026-10-31" }],
    })!;
    // basic 3000 − leave 3 × 100 + housing 600 + transport 300 + OT 10 × (100/8 × 1.5 = 18.75) + bonus 200
    expect(r.gross).toBe("3987.50");
    expect(r.deductions).toBe("150.00");
    expect(r.net).toBe("3837.50");
    expect(r.parts.map((p) => p.type)).toEqual(["basic", "unpaid_leave", "allowance", "allowance", "overtime", "earning", "deduction"]);
    // a joiner gets their share of a monthly allowance too
    expect(calcPay({ ...nov, joinedOn: "2026-11-16", pay: [row()], allowances: [{ name: "Housing", calc: "fixed", amount: "600", startsOn: null, endsOn: null }] })!.gross).toBe("1800.00");
  });

  it("an advance is set off up to their cap, never more than they owe or are paid", () => {
    expect(calcPay({ ...nov, pay: [row()], advanceOpen: 5000 })!.advance).toBe("3000.00");
    expect(calcPay({ ...nov, pay: [row({ advanceRecovery: "500" })], advanceOpen: 2000 })!.advance).toBe("500.00");
    expect(calcPay({ ...nov, pay: [row({ advanceRecovery: "500" })], advanceOpen: 2000, advance: 0 })!.net).toBe("3000.00");
    expect(calcPay({ ...nov, pay: [row()], advanceOpen: 200, advance: 900 })!.advance).toBe("200.00");
  });

  it("works out the period for each cycle", () => {
    expect(periodFor("monthly", "2026-02-10")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(periodFor("weekly", "2026-11-28")).toEqual({ from: "2026-11-23", to: "2026-11-29" });
    expect(dayCount(periodFor("fortnightly", "2026-11-28").from, periodFor("fortnightly", "2026-11-28").to)).toBe(14);
    expect(periodFor("yearly", "2026-06-01")).toEqual({ from: "2026-01-01", to: "2026-12-31" });
  });
});

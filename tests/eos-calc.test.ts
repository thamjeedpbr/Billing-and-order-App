import { describe, it, expect } from "vitest";
import { leaveOnLeaving, eosCalc, eosDefaults, eosKindFor, serviceWords } from "../src/lib/eos-calc";

/** docs/32 §9 — end-of-service money by country (figures worked out separately). */
describe("end of service", () => {
  it("Saudi: ½ month for 5 years then a month; resigning keeps ⅔ after 5–10 years, nothing under 2", () => {
    const sa = eosDefaults("SA");
    const ended = eosCalc(sa, 3750, "2019-09-01", "2026-12-15", "terminated");
    expect(ended.amount).toBe("17984.59");
    const resigned = eosCalc(sa, 3750, "2019-09-01", "2026-12-15", "resigned");
    expect(resigned.amount).toBe("11989.73");
    expect(resigned.shareWords).toMatch(/⅔/);
    expect(eosCalc(sa, 3000, "2025-01-01", "2026-06-30", "resigned").amount).toBe("0.00");
    expect(eosCalc(sa, 3000, "2025-01-01", "2026-06-30", "terminated").amount).toBe("2243.84");
    expect(eosCalc(sa, 3750, "2019-09-01", "2026-12-15", "contract_end").amount).toBe("17984.59");
  });
  it("UAE: 21 days a year then 30, from 1 year, capped at 2 years' wage", () => {
    const ae = eosDefaults("AE");
    expect(eosCalc(ae, 10000, "2014-01-01", "2025-12-31", "resigned").amount).toBe("103642.71");
    expect(eosCalc(ae, 10000, "2025-03-01", "2025-12-31", "terminated").amount).toBe("0.00");
    const long = eosCalc(ae, 10000, "2000-01-01", "2025-12-31", "terminated");
    expect([long.amount, long.capped]).toEqual(["240000.00", true]);
  });
  it("India: 15 ÷ 26 a completed year (over six months counts), from 5 years, capped", () => {
    const ind = eosDefaults("IN");
    const r = eosCalc(ind, 30000, "2019-01-01", "2025-07-31", "resigned");
    expect([r.countedYears, r.amount]).toEqual([7, "121153.85"]);
    expect(eosCalc(ind, 30000, "2022-01-01", "2025-12-31", "terminated").amount).toBe("0.00");
    expect(eosCalc(ind, 900000, "1990-01-01", "2025-12-31", "terminated").amount).toBe("2000000.00");
  });
  it("defaults by country, none, and service words", () => {
    expect(eosKindFor("SA")).toBe("SA");
    expect(eosKindFor("GB")).toBe("none");
    expect(eosCalc(eosDefaults("none"), 5000, "2010-01-01", "2025-01-01", "terminated").amount).toBe("0.00");
    expect(eosCalc(eosDefaults("SA"), 5000, null, "2025-01-01", "terminated").words).toMatch(/joining date/);
    expect(serviceWords("2019-09-01", "2026-12-15")).toBe("7 years 3 months 15 days");
  });
  it("earns leave by the day in the year they leave", () => {
    // joined this year on 20 Nov, leaves 28 Nov: 9 of 365 days of 15 → 0.37
    expect(leaveOnLeaving({ name: "Earned", entitled: 15, carried: 0, taken: 0 }, "2026-11-20", "2026-11-28").left).toBe(0.37);
    // a full year's service before: 1 Jan → 30 Jun 2026 = 181/365 of 30, plus 5 carried, less 10 taken
    const r = leaveOnLeaving({ name: "Annual", entitled: 30, carried: 5, taken: 10 }, "2019-03-01", "2026-06-30");
    expect(r.left).toBe(9.88);
    expect(r.words).toBe("Annual: 30 a year × 181/365 = 14.88 + 5 carried − 10 taken = 9.88");
    // took more than earned → nothing, never below 0
    expect(leaveOnLeaving({ name: "Annual", entitled: 30, carried: 0, taken: 20 }, "2019-03-01", "2026-03-31").left).toBe(0);
    // leap year: 366 days
    expect(leaveOnLeaving({ name: "Annual", entitled: 366, carried: 0, taken: 0 }, null, "2028-01-10").left).toBe(10);
  });
});

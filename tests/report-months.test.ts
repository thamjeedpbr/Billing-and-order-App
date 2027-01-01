import { describe, it, expect } from "vitest";
import { lastMonths } from "../src/lib/reports/periods";

describe("lastMonths (product purchase vs sale columns)", () => {
  it("ends with the current month, oldest first", () => {
    expect(lastMonths("2026-12-15", 3).map((m) => m.key)).toEqual(["2026-10", "2026-11", "2026-12"]);
  });
  it("crosses a year and gives each month's first and last day", () => {
    const m = lastMonths("2026-02-10", 3);
    expect(m.map((x) => x.label)).toEqual(["Dec 2025", "Jan 2026", "Feb 2026"]);
    expect(m[0]).toMatchObject({ from: "2025-12-01", to: "2025-12-31" });
    expect(m[2]).toMatchObject({ from: "2026-02-01", to: "2026-02-28" });
  });
  it("one month is just this month; leap February has 29 days", () => {
    expect(lastMonths("2028-02-29", 1)).toEqual([{ key: "2028-02", label: "Feb 2028", from: "2028-02-01", to: "2028-02-29" }]);
  });
});

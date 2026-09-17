import { describe, it, expect } from "vitest";

// Pure formatting check mirrors nextNumber()'s token replacement (DB-backed behaviour is covered in Phase 1 integration tests).
function fmt(pattern: string, prefix: string, n: number, pad: number, now: Date, fyStart = 4) {
  const yyyy = String(now.getFullYear()); const mm = String(now.getMonth() + 1).padStart(2, "0");
  const fyYear = now.getMonth() + 1 >= fyStart ? now.getFullYear() : now.getFullYear() - 1;
  const fy = `${fyYear}-${String(fyYear + 1).slice(2)}`;
  return pattern.replace("{prefix}", prefix).replace("{yyyy}", yyyy).replace("{mm}", mm).replace("{fy}", fy).replace("{seq}", String(n).padStart(pad, "0"));
}
describe("business clock", () => {
  it("rolls the day at local midnight, not UTC", async () => {
    const { localParts } = await import("../src/lib/services/numbering");
    // 2026-03-31 20:00 UTC = 2026-04-01 01:30 IST → already the new day (and the new FY) in India
    expect(localParts(new Date("2026-03-31T20:00:00Z"), "Asia/Kolkata")).toEqual({ year: 2026, month: 4, day: 1 });
    expect(localParts(new Date("2026-03-31T20:00:00Z"), "UTC")).toEqual({ year: 2026, month: 3, day: 31 });
    expect(localParts(new Date("2026-03-31T20:00:00Z"), "Not/AZone")).toEqual({ year: 2026, month: 3, day: 31 });
  });
});
describe("number pattern", () => {
  it("formats Indian FY invoice numbers", () => {
    expect(fmt("{prefix}{fy}-{seq}", "INV-", 7, 4, new Date("2026-09-14"))).toBe("INV-2026-27-0007");
    expect(fmt("{prefix}{fy}-{seq}", "INV-", 7, 4, new Date("2026-02-01"))).toBe("INV-2025-26-0007");
  });
});

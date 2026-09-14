import { describe, it, expect } from "vitest";

// Pure formatting check mirrors nextNumber()'s token replacement (DB-backed behaviour is covered in Phase 1 integration tests).
function fmt(pattern: string, prefix: string, n: number, pad: number, now: Date, fyStart = 4) {
  const yyyy = String(now.getFullYear()); const mm = String(now.getMonth() + 1).padStart(2, "0");
  const fyYear = now.getMonth() + 1 >= fyStart ? now.getFullYear() : now.getFullYear() - 1;
  const fy = `${fyYear}-${String(fyYear + 1).slice(2)}`;
  return pattern.replace("{prefix}", prefix).replace("{yyyy}", yyyy).replace("{mm}", mm).replace("{fy}", fy).replace("{seq}", String(n).padStart(pad, "0"));
}
describe("number pattern", () => {
  it("formats Indian FY invoice numbers", () => {
    expect(fmt("{prefix}{fy}-{seq}", "INV-", 7, 4, new Date("2026-09-14"))).toBe("INV-2026-27-0007");
    expect(fmt("{prefix}{fy}-{seq}", "INV-", 7, 4, new Date("2026-02-01"))).toBe("INV-2025-26-0007");
  });
});

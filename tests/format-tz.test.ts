import { describe, expect, it } from "vitest";
import { displayTimeZone, fmtDate, fmtDateTime, fmtTime } from "@/lib/format";

// dates and times print on the business's clock (its country's time zone, editable in Settings › Business)
describe("business time zone", () => {
  const at = "2026-03-31T20:30:00Z"; // 02:00 on 1 Apr in India, 00:30 on 1 Apr in Dubai, 20:30 on 31 Mar in London

  it("defaults to India when no business is known", () => {
    expect(displayTimeZone()).toBe("Asia/Kolkata");
    expect(fmtDate(at)).toBe("01/04/2026");
  });

  it("prints a moment in the zone it is given", () => {
    expect(fmtTime(at, "Asia/Dubai")).toMatch(/^12:30\s?am$/i);
    expect(fmtTime(at, "Asia/Kolkata")).toMatch(/^02:00\s?am$/i);
    expect(fmtDate(at, "Europe/London")).toBe("31/03/2026");
    expect(fmtDateTime(at, "Asia/Riyadh")).toContain("31 Mar 2026");
  });

  it("keeps a calendar day as it is in every zone", () => {
    expect(fmtDate("2026-03-31", "America/New_York")).toBe("31/03/2026");
    expect(fmtDate("2026-03-31", "Asia/Tokyo")).toBe("31/03/2026");
  });

  it("falls back to India for an unknown zone instead of throwing", () => {
    expect(fmtDate(at, "Not/AZone")).toBe("01/04/2026");
  });
});

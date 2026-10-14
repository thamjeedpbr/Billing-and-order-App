import { describe, expect, it } from "vitest";
import { atLocalDate, localDay } from "@/lib/dates";

describe("atLocalDate (business clock, server in UTC)", () => {
  it("keeps the picked day for entries made just after local midnight", () => {
    // 02:00 IST on 7 Oct = 20:30 UTC on 6 Oct
    const now = new Date("2026-10-06T20:30:00Z");
    const at = atLocalDate("2026-10-07", "Asia/Kolkata", now);
    expect(localDay(at, "Asia/Kolkata")).toBe("2026-10-07");
    expect(at.toISOString()).toBe("2026-10-06T20:30:00.000Z");
  });
  it("backdated day keeps the time of day", () => {
    const now = new Date("2026-10-06T20:30:00Z"); // 02:00 IST
    const at = atLocalDate("2026-09-30", "Asia/Kolkata", now);
    expect(localDay(at, "Asia/Kolkata")).toBe("2026-09-30");
  });
  it("evening entries stay on their day", () => {
    const now = new Date("2026-10-06T17:00:00Z"); // 22:30 IST
    expect(localDay(atLocalDate("2026-10-06", "Asia/Kolkata", now), "Asia/Kolkata")).toBe("2026-10-06");
  });
  it("passes full date-times through", () => {
    expect(atLocalDate("2026-10-06T10:00:00.000Z").toISOString()).toBe("2026-10-06T10:00:00.000Z");
  });
  it("reads a datetime-local value (no zone) as wall time on the business clock", () => {
    expect(atLocalDate("2026-10-06T09:30", "Asia/Kolkata").toISOString()).toBe("2026-10-06T04:00:00.000Z");
    expect(atLocalDate("2026-10-07T00:15:30", "Asia/Kolkata").toISOString()).toBe("2026-10-06T18:45:30.000Z");
  });
  it("works for other zones", () => {
    const now = new Date("2026-10-06T03:00:00Z"); // 23:00 on 5 Oct in New York (EDT)
    expect(localDay(atLocalDate("2026-10-05", "America/New_York", now), "America/New_York")).toBe("2026-10-05");
  });
});

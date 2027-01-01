import { describe, expect, it } from "vitest";
import { LATEST_SEND_HOURS, scheduleOfKind, scheduleWords, sendAt, sendScheduleOf } from "@/lib/einv/send-schedule";

// docs/36 §7, docs/37 §12.8 — when ZATCA / ASP sends happen
const RIYADH = "Asia/Riyadh"; // UTC+3, no summer time
const at = (iso: string) => new Date(iso);

describe("sendScheduleOf", () => {
  it("is straight away when nothing or something broken is stored", () => {
    expect(sendScheduleOf({}, "zatca")).toEqual({ mode: "instant", times: [], b2b: "instant" });
    expect(sendScheduleOf(null, "uae")).toEqual({ mode: "instant", times: [] });
    expect(sendScheduleOf({ zatca: { sendSchedule: { mode: "scheduled", times: [] } } }, "zatca").mode).toBe("instant");
    expect(sendScheduleOf({ zatca: { sendSchedule: { mode: "scheduled", times: ["25:00", 7] } } }, "zatca").mode).toBe("instant");
  });
  it("keeps valid times once, in order, under its own key", () => {
    const st = { zatca: { phase2: true, sendSchedule: { mode: "scheduled", times: ["23:00", "09:30", "23:00", "bad"] } }, uae: {} };
    expect(sendScheduleOf(st, "zatca")).toEqual({ mode: "scheduled", times: ["09:30", "23:00"], b2b: "instant" });
    expect(sendScheduleOf(st, "uae").mode).toBe("instant");
  });
});

describe("B2B and B2C on their own", () => {
  it("B2B goes straight away unless chosen, and can wait while B2C goes now", () => {
    const both = sendScheduleOf({ zatca: { sendSchedule: { mode: "scheduled", times: ["23:00"], b2b: "scheduled" } } }, "zatca");
    expect([scheduleOfKind(both, "standard").mode, scheduleOfKind(both, "simplified").mode]).toEqual(["scheduled", "scheduled"]);
    const b2cOnly = sendScheduleOf({ zatca: { sendSchedule: { mode: "scheduled", times: ["23:00"] } } }, "zatca");
    expect([scheduleOfKind(b2cOnly, "standard").mode, scheduleOfKind(b2cOnly, "simplified").mode]).toEqual(["instant", "scheduled"]);
    const b2bOnly = sendScheduleOf({ zatca: { sendSchedule: { mode: "instant", times: ["23:00"], b2b: "scheduled" } } }, "zatca");
    expect(sendAt(scheduleOfKind(b2bOnly, "standard"), RIYADH, at("2026-12-05T06:00:00Z"))?.toISOString()).toBe("2026-12-05T20:00:00.000Z");
    expect(sendAt(scheduleOfKind(b2bOnly, "simplified"), RIYADH, at("2026-12-05T06:00:00Z"))).toBeNull();
    // no times: everything straight away; the UAE has no B2B choice
    expect(sendScheduleOf({ zatca: { sendSchedule: { mode: "instant", times: [], b2b: "scheduled" } } }, "zatca").b2b).toBe("instant");
    expect(sendScheduleOf({ uae: { sendSchedule: { mode: "scheduled", times: ["23:00"], b2b: "scheduled" } } }, "uae")).toEqual({ mode: "scheduled", times: ["23:00"] });
  });
});

describe("sendAt", () => {
  const nightly = { mode: "scheduled" as const, times: ["23:00"] };
  it("is null (now) when sending straight away", () => {
    expect(sendAt({ mode: "instant", times: ["23:00"] }, RIYADH, at("2026-12-05T06:00:00Z"))).toBeNull();
  });
  it("waits for the next set time on the business clock", () => {
    // 09:00 in Riyadh → 23:00 the same day = 20:00 UTC
    expect(sendAt(nightly, RIYADH, at("2026-12-05T06:00:00Z"))?.toISOString()).toBe("2026-12-05T20:00:00.000Z");
    // two times: 10:00 → 13:00
    expect(sendAt({ mode: "scheduled", times: ["13:00", "23:00"] }, RIYADH, at("2026-12-05T07:00:00Z"))?.toISOString()).toBe("2026-12-05T10:00:00.000Z");
    // 14:00, after the only time of the day → 09:00 tomorrow (19 h, inside the limit)
    expect(sendAt({ mode: "scheduled", times: ["09:00"] }, RIYADH, at("2026-12-05T11:00:00Z"))?.toISOString()).toBe("2026-12-06T06:00:00.000Z");
  });
  it("never waits more than the latest-send hours (ZATCA's 24-hour limit)", () => {
    // 23:05 in Riyadh: the next 23:00 is 23 h 55 min away → sent 20 h after the sale
    const made = at("2026-12-05T20:05:00Z");
    expect(sendAt(nightly, RIYADH, made)?.toISOString()).toBe(new Date(made.getTime() + LATEST_SEND_HOURS * 3_600_000).toISOString());
    // made exactly at the set time: that one has gone, so the cap applies
    const onTime = at("2026-12-05T20:00:00Z");
    expect(sendAt(nightly, RIYADH, onTime)!.getTime() - onTime.getTime()).toBe(LATEST_SEND_HOURS * 3_600_000);
  });
  it("follows the business time zone, not the server's", () => {
    // 22:00 UTC is 02:00 in Dubai (UTC+4) and 03:30 in India: 06:00 local the same local day
    expect(sendAt({ mode: "scheduled", times: ["06:00"] }, "Asia/Dubai", at("2026-12-05T22:00:00Z"))?.toISOString()).toBe("2026-12-06T02:00:00.000Z");
    expect(sendAt({ mode: "scheduled", times: ["06:00"] }, "Asia/Kolkata", at("2026-12-05T22:00:00Z"))?.toISOString()).toBe("2026-12-06T00:30:00.000Z");
  });
});

describe("scheduleWords", () => {
  it("reads the schedule out", () => {
    expect(scheduleWords({ mode: "instant", times: [] })).toBe("Straight away");
    expect(scheduleWords({ mode: "scheduled", times: ["23:00"] })).toBe("At 23:00");
    expect(scheduleWords({ mode: "scheduled", times: ["09:00", "13:00", "23:00"] })).toBe("At 09:00, 13:00 and 23:00");
  });
});

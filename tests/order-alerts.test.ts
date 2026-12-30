import { describe, expect, it } from "vitest";
import { alertAfter, canAlert, DEFAULT_ACCEPT, DEFAULT_ALERTS, orderAcceptOf, orderAlertsOf, ringing, shopOpen, usesNewOrders } from "../src/lib/order-alerts";

describe("order alerts: the rules", () => {
  it("fills in what isn't saved, and falls back when what is saved is broken", () => {
    expect(orderAlertsOf(null)).toEqual(DEFAULT_ALERTS);
    expect(orderAlertsOf({ orderAlerts: { staff: true } })).toEqual({ ...DEFAULT_ALERTS, staff: true });
    expect(orderAlertsOf({ orderAlerts: { sound: "horn" } })).toEqual(DEFAULT_ALERTS);
    expect(orderAcceptOf({ orderAccept: { minutes: 0 } })).toEqual(DEFAULT_ACCEPT);
  });

  it("who hears an order, and when", () => {
    const cashier = { roleIds: [2], admin: false, accepts: true }, cook = { roleIds: [3], admin: false, accepts: false }, owner = { roleIds: [1], admin: true, accepts: true };
    expect([cashier, cook, owner].map((w) => alertAfter(DEFAULT_ALERTS, w))).toEqual([0, null, 0]);
    const some = { ...DEFAULT_ALERTS, roleIds: [2], ownerMinutes: 5 };
    expect([cashier, cook, owner].map((w) => alertAfter(some, w))).toEqual([0, null, 5]);
    expect(alertAfter({ ...some, owner: false }, owner)).toBeNull();
    expect(alertAfter({ ...DEFAULT_ALERTS, enabled: false }, owner)).toBeNull();
  });

  it("a shop with no online store and no staff alerts never asks the server", () => {
    expect(usesNewOrders(DEFAULT_ALERTS, DEFAULT_ACCEPT, false)).toBe(false);
    expect(usesNewOrders(DEFAULT_ALERTS, { ...DEFAULT_ACCEPT, staff: "staff" }, false)).toBe(true);
    expect(canAlert(DEFAULT_ALERTS, false)).toBe(false);
    expect(canAlert({ ...DEFAULT_ALERTS, staff: true }, false)).toBe(true);
  });

  it("how long it rings", () => {
    const o = { auto: false };
    expect(ringing(o, "until", 0, 9e9)).toBe(true);
    expect([59_000, 61_000].map((t) => ringing(o, "minute", 0, t))).toEqual([true, false]);
    expect([1_000, 5_000].map((t) => ringing(o, "once", 0, t))).toEqual([true, false]);
    expect(ringing({ auto: true }, "until", 0, 5_000)).toBe(false); // accepted by itself: rings once
  });

  it("shop hours, in the shop's time zone and past midnight", () => {
    const hours = [{ day: 3, open: "09:00", close: "21:00", closed: false }, { day: 4, open: "18:00", close: "02:00", closed: false }, { day: 5, open: "09:00", close: "21:00", closed: true }];
    const at = (iso: string) => shopOpen(hours, new Date(iso), "Asia/Kolkata");
    expect(at("2026-12-30T03:29:00Z")).toBe(false); // Wed 8:59
    expect(at("2026-12-30T03:30:00Z")).toBe(true);
    expect(at("2026-12-30T15:30:00Z")).toBe(false); // Wed 21:00
    expect(at("2026-12-31T20:00:00Z")).toBe(true); // Fri 1:30, still Thursday's evening
    expect(at("2027-01-01T06:00:00Z")).toBe(false); // Friday is closed
  });
});

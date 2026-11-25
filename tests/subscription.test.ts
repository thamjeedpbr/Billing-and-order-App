import { describe, it, expect } from "vitest";
import { PERMISSIONS } from "@/lib/auth/permissions";
import { extendPeriod, keepWhenReadOnly, planModules, subscriptionState } from "@/lib/platform/subscription";

/** Plan standing and read-only (docs/19 §6). */
const plan = { name: "Shop Basic", graceDays: 15, features: {} };
const now = new Date("2026-10-15T06:00:00Z");
const day = (n: number) => new Date(now.getTime() + n * 86400_000);

describe("subscription state", () => {
  it("no subscription = unmanaged, full access", () => {
    const s = subscriptionState(null, null, now);
    expect(s.state).toBe("unmanaged"); expect(s.readOnly).toBe(false);
  });
  it("trial / active until the end, then past due for the grace days, then expired read-only", () => {
    expect(subscriptionState({ status: "trial", periodEnd: day(3) }, plan, now)).toMatchObject({ state: "trial", readOnly: false, daysLeft: 3 });
    expect(subscriptionState({ status: "active", periodEnd: day(10) }, plan, now)).toMatchObject({ state: "active", readOnly: false, daysLeft: 10 });
    expect(subscriptionState({ status: "active", periodEnd: day(-2) }, plan, now)).toMatchObject({ state: "past_due", readOnly: false, daysLeft: 13 });
    expect(subscriptionState({ status: "active", periodEnd: day(-16) }, plan, now)).toMatchObject({ state: "expired", readOnly: true });
    expect(subscriptionState({ status: "trial", periodEnd: day(-16) }, plan, now).readOnly).toBe(true); // an ended trial too
  });
  it("one-time plans never end; suspended / cancelled are read-only at once", () => {
    expect(subscriptionState({ status: "active", periodEnd: null }, plan, now)).toMatchObject({ state: "active", readOnly: false, daysLeft: null });
    expect(subscriptionState({ status: "suspended", periodEnd: day(100) }, plan, now)).toMatchObject({ state: "suspended", readOnly: true });
    expect(subscriptionState({ status: "cancelled", periodEnd: day(100) }, plan, now).readOnly).toBe(true);
  });
});

describe("read-only permissions", () => {
  const keys = PERMISSIONS.map((p) => p.key);
  it("keeps looking, printing, exporting and reports", () => {
    for (const k of ["dashboard.view", "sale.view_all", "sale.print", "sale.download_pdf", "report.profit_loss", "contact.view_ledger", "account.view", "location.access_all"]) expect(keepWhenReadOnly(k), k).toBe(true);
  });
  it("keeps a connected AI assistant, view-only like the browser (docs/26 §3)", () => {
    expect(keepWhenReadOnly("ai.connect")).toBe(true);
  });
  it("drops every write and the data-entry screens", () => {
    for (const k of ["sale.create", "sale.cancel", "sale.add_payment", "purchase.create", "purchase.receive", "stock.adjust.create", "expense.create", "payment.pay_contact_due", "account.journal.create", "user.create", "settings.business", "pos.access", "kitchen.kds.access", "sale.return.create"]) expect(keepWhenReadOnly(k), k).toBe(false);
    // nothing that creates, edits, deletes, cancels, pays or receives survives
    const leaked = keys.filter(keepWhenReadOnly).filter((k) => /(^|_)(create|update|delete|cancel|add|payment|edit|receive|merge|import|manage|close|open|deposit|withdraw|transfer)(_|$)/.test(k.split(".").pop()!));
    expect(leaked).toEqual([]);
  });
});

describe("periods and modules", () => {
  it("a payment extends from the later of now and the current end", () => {
    expect(extendPeriod(day(10), "monthly", 1, now)?.toISOString().slice(0, 10)).toBe("2026-11-25");
    expect(extendPeriod(day(-40), "monthly", 1, now)?.toISOString().slice(0, 10)).toBe("2026-11-15");
    expect(extendPeriod(null, "yearly", 2, now)?.toISOString().slice(0, 10)).toBe("2028-10-15");
    expect(extendPeriod(null, "none", 1, now)).toBeNull();
    // month ends clamp instead of spilling into the next month
    const jan31 = new Date("2027-01-31T10:00:00Z");
    expect(extendPeriod(jan31, "monthly", 1, new Date("2027-01-01T00:00:00Z"))?.toISOString()).toBe("2027-02-28T10:00:00.000Z");
    expect(extendPeriod(new Date("2028-01-31T10:00:00Z"), "monthly", 1, new Date("2028-01-01T00:00:00Z"))?.toISOString().slice(0, 10)).toBe("2028-02-29");
    expect(extendPeriod(new Date("2027-08-31T10:00:00Z"), "quarterly", 1, new Date("2027-08-01T00:00:00Z"))?.toISOString().slice(0, 10)).toBe("2027-11-30");
  });
  it("modules outside the plan are off; no list = the business's own choice", () => {
    expect(planModules({ kitchen: true, lanes: true }, { modules: ["kitchen"] })).toEqual({ kitchen: true, lanes: false });
    expect(planModules({ kitchen: true }, {})).toEqual({ kitchen: true });
  });
});

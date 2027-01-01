import { describe, expect, it } from "vitest";
import { editDaysOf, editWindowMessage, finalEditable, inEditWindow, resolveEditDays } from "@/lib/sale-rules";

const DAY = 86400000;
const now = Date.parse("2026-12-15T10:00:00Z");

describe("edit / delete window (Settings › Business, transaction_edit_days)", () => {
  it("allows a bill inside the window and refuses an older one", () => {
    expect(inEditWindow(new Date(now - 29 * DAY), 30, now)).toBe(true);
    expect(inEditWindow(new Date(now - 30 * DAY), 30, now)).toBe(true);
    expect(inEditWindow(new Date(now - 31 * DAY), 30, now)).toBe(false);
  });
  it("0 days turns edit and delete off", () => {
    expect(inEditWindow(new Date(now), 0, now)).toBe(false);
    expect(editWindowMessage(0, "purchase")).toMatch(/turned off/);
    expect(editWindowMessage(7, "invoice")).toMatch(/7 days/);
  });
  it("finalEditable uses the same window", () => {
    const sale = { status: "final", finalisedAt: new Date(now - 10 * DAY), docDate: new Date(now - 10 * DAY), isKitchenOrder: false, tokenNo: null, parentId: null, returns: [] };
    expect(finalEditable(sale, 30, now)).toBe(true);
    expect(finalEditable(sale, 5, now)).toBe(false);
    expect(finalEditable({ ...sale, returns: [{ status: "final" }] }, 30, now)).toBe(false);
  });
  it("each role has its own days; Admin has no limit; the longest of several roles counts", () => {
    expect(resolveEditDays(false, [{ editDays: 1 }], 30)).toBe(1);
    expect(resolveEditDays(false, [{ editDays: null }], 30)).toBe(30);
    expect(resolveEditDays(false, [{ editDays: 0 }], 30)).toBe(0);
    expect(resolveEditDays(false, [{ editDays: 1 }, { editDays: 7 }], 30)).toBe(7);
    expect(resolveEditDays(false, [], null)).toBe(30);
    const old = new Date(now - 2000 * DAY);
    expect(inEditWindow(old, resolveEditDays(true, [{ editDays: 1 }], 0), now)).toBe(true); // Admin, even with the company at 0
    expect(inEditWindow(old, resolveEditDays(false, [{ editDays: -1 }], 0), now)).toBe(true);
    expect(editDaysOf({ editDays: 1, business: { transactionEditDays: 30 } })).toBe(1);
    expect(editDaysOf({ business: { transactionEditDays: 9 } })).toBe(9);
  });
});

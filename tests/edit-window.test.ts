import { describe, expect, it } from "vitest";
import { editWindowMessage, finalEditable, inEditWindow } from "@/lib/sale-rules";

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
});

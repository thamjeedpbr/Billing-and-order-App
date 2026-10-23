import { describe, it, expect } from "vitest";
import { resolvePromisedAt } from "../src/lib/services/kitchen";
import { renderKot, renderBill } from "../src/lib/services/print";

describe("kitchen logic", () => {
  it("resolves promised time based on longest prep time and location default", () => {
    const lines = [
      { preparationTimeMinutes: 10 },
      { preparationTimeMinutes: 25 },
      { preparationTimeMinutes: 5 },
    ];
    const locationSettings = { kitchen: { default_ready_minutes: 15 } };
    const before = new Date();
    const promised = resolvePromisedAt(locationSettings, lines);
    const diffMins = Math.round((promised.getTime() - before.getTime()) / 60000);
    expect(diffMins).toBe(25);
  });

  it("uses default ready minutes if all product prep times are lower", () => {
    const lines = [
      { preparationTimeMinutes: 5 },
      { preparationTimeMinutes: 8 },
    ];
    const locationSettings = { kitchen: { default_ready_minutes: 20 } };
    const before = new Date();
    const promised = resolvePromisedAt(locationSettings, lines);
    const diffMins = Math.round((promised.getTime() - before.getTime()) / 60000);
    expect(diffMins).toBe(20);
  });
});

describe("printing logic", () => {
  it("renders plain-text KOT with token, station, and items", () => {
    const kot = renderKot({
      tokenNo: "042",
      orderType: "takeaway",
      tableName: null,
      kind: "new",
      stationName: "Cutting Station 1",
      promisedAt: new Date("2026-09-15T12:30:00Z"),
      lines: [
        { name: "Fresh Chicken", quantity: "1.5", unit: "kg", note: "skinless, curry cut", modifiers: null },
        { name: "Chicken Liver", quantity: "0.5", unit: "kg", note: null, modifiers: null },
      ],
      serverName: "Cashier 1",
      createdAt: new Date("2026-09-15T12:10:00Z"),
    });

    expect(kot).toContain("Token: 042");
    expect(kot).toContain("STATION: CUTTING STATION 1");
    expect(kot).toContain("TAKEAWAY");
    expect(kot).toContain("1.5kg Fresh Chicken");
    expect(kot).toContain("Note: skinless, curry cut");
    expect(kot).toContain("0.5kg Chicken Liver");
  });

  it("renders plain-text bill with totals and payments", () => {
    const bill = renderBill({
      businessName: "Fresh Chicken Stall",
      locationName: "Kakkanad Branch",
      address: "Main Road, Kakkanad",
      docNo: "INV-2026-0001",
      tokenNo: "042",
      docDate: new Date("2026-09-15T12:15:00Z"),
      customerName: "Walk-in",
      lines: [
        { name: "Chicken Curry Cut", qty: "1.5000", price: "240.00", total: "360.00" },
      ],
      subtotal: "360.00",
      discount: "0.00",
      tax: "0.00",
      grandTotal: "360.00",
      payments: [
        { method: "Cash", amount: "360.00" },
      ],
      change: "0.00",
      footerText: "Thank you for visiting!",
    });

    expect(bill).toContain("Fresh Chicken Stall");
    expect(bill).toContain("INV-2026-0001");
    expect(bill).toContain("Token:   042");
    expect(bill).toContain("Chicken Curry Cut");
    expect(bill).toContain("360.00");
    expect(bill).toContain("Thank you for visiting!");
  });
});

import { describe, expect, it } from "vitest";
import { companyFeatures, locationLimit, planLocations, subscriptionState } from "../src/lib/platform/subscription";
import { locations } from "../src/lib/crud/configs";

const plan = (maxLocations?: number | null) => ({ name: "Shop", graceDays: 0, features: { maxLocations } });
const sub = (maxLocations?: number) => ({ status: "active", periodEnd: null, moduleOverrides: { add: ["rental"], ...(maxLocations ? { maxLocations } : {}) } });

describe("locations per company (docs/19 §14)", () => {
  it("gives everyone 2, with or without a plan", () => {
    expect(locationLimit(null)).toBe(2);
    expect(locationLimit(subscriptionState(null, null))).toBe(2);
    expect(locationLimit(subscriptionState(sub(), plan(null)))).toBe(2);
    expect(locationLimit(subscriptionState(sub(), plan(1)))).toBe(2);
  });
  it("takes a bigger number from the plan, and the company's own number over both", () => {
    expect(planLocations({ maxLocations: 5 })).toBe(5);
    expect(locationLimit(subscriptionState(sub(), plan(5)))).toBe(5);
    expect(locationLimit(subscriptionState(sub(7), plan(5)))).toBe(7);
    expect(locationLimit(subscriptionState(sub(1), plan(5)))).toBe(1);
    expect(companyFeatures({ modules: ["printer"] }, { maxLocations: 4 })).toEqual({ modules: ["printer"], maxLocations: 4 });
  });
  it("refuses a location past the limit", async () => {
    const tx = (n: number) => ({ execute: async () => [], select: () => ({ from: () => ({ where: async () => [{ n }] }) }) }) as never;
    const session = (max?: number) => ({ business: { id: 1 }, permissions: new Set(), denied: new Set(), sub: subscriptionState(sub(max), plan(null)) }) as never;
    await expect(locations.guardInsert!(tx(1), session(), {})).resolves.toBeUndefined();
    await expect(locations.guardInsert!(tx(2), session(), {})).rejects.toThrow("You can have 2 locations");
    await expect(locations.guardInsert!(tx(2), session(3), {})).resolves.toBeUndefined();
    await expect(locations.guardInsert!(tx(5), session(3), {})).rejects.toThrow("You can have 3 locations");
  });
});

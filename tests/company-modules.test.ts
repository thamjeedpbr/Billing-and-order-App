import { describe, it, expect } from "vitest";
import { allowedModules, effectiveModules, moduleOfPermission, OPTIONAL_MODULES } from "../src/lib/modules/registry";
import { companyFeatures, subscriptionState } from "../src/lib/platform/subscription";

describe("a company's own module changes on top of its plan (docs/19 §13)", () => {
  it("adds and removes modules from the plan's list", () => {
    expect(allowedModules(["kitchen", "printer"], { add: ["lanes"], remove: ["printer"] })).toEqual(["kitchen", "lanes"]);
    expect(allowedModules(["kitchen"], {})).toEqual(["kitchen"]);
    expect(allowedModules(["kitchen"], null)).toEqual(["kitchen"]);
  });
  it("an all-modules plan stays unlimited unless something is removed", () => {
    expect(allowedModules(null, { add: ["lanes"] })).toBeNull();
    const all = allowedModules(null, { remove: ["kitchen"] })!;
    expect(all).not.toContain("kitchen");
    expect(all.length).toBe(OPTIONAL_MODULES.length - 1);
  });
  it("reaches the session's features through subscriptionState", () => {
    const st = subscriptionState({ status: "active", periodEnd: null, moduleOverrides: { add: ["rental"] } }, { name: "Shop", graceDays: 0, features: { modules: ["printer"], maxUsers: 3 } });
    expect(st.features).toEqual({ modules: ["printer", "rental"], maxUsers: 3, maxLocations: 2 });
    expect(effectiveModules({ rental: true, kitchen: true }, st.features.modules)).toEqual({ rental: true, kitchen: false });
    expect(companyFeatures({ maxUsers: 2 }, null)).toEqual({ maxUsers: 2, maxLocations: 2 });
  });
});

describe("lane reports are a module of their own", () => {
  it("maps lanes.reports.* to lane_reports and the rest of lanes to lanes", () => {
    expect(moduleOfPermission("lanes.reports.own")).toBe("lane_reports");
    expect(moduleOfPermission("lanes.trip.start")).toBe("lanes");
    expect(moduleOfPermission("kitchen.kds.access")).toBe("kitchen");
  });
  it("needs lanes on", () => {
    expect(effectiveModules({ lane_reports: true, lanes: false }, null).lane_reports).toBe(false);
    expect(effectiveModules({ lane_reports: true, lanes: true }, null).lane_reports).toBe(true);
  });
});

describe("a company's own price (docs/19 §3)", () => {
  it("falls back to the plan's price and period", async () => {
    const { companyPrice } = await import("../src/lib/platform/subscription");
    expect(companyPrice({ price: "1000.0000", period: "monthly" }, null)).toEqual({ price: "1000.0000", period: "monthly", custom: false });
    expect(companyPrice({ price: "1000", period: "monthly" }, { customPrice: "10200.0000", customPeriod: "yearly" })).toEqual({ price: "10200.0000", period: "yearly", custom: true });
    expect(companyPrice({ price: "1000", period: "monthly" }, { customPrice: null, customPeriod: "monthly" }).custom).toBe(false);
  });
  it("a one-time plan stays one-time", async () => {
    const { companyPrice } = await import("../src/lib/platform/subscription");
    expect(companyPrice({ price: "5000", period: "none" }, { customPrice: "4000", customPeriod: "yearly" })).toEqual({ price: "4000", period: "none", custom: true });
  });
});

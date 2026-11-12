import { describe, it, expect } from "vitest";
import { effectiveModules, normaliseEnabled, OPTIONAL_MODULES } from "../src/lib/modules/registry";
import { SHOP_TYPE_KEYS, shopTypeModules } from "../src/lib/modules/shop-types";
import { PLAN_TEMPLATES, templateModules } from "../src/lib/platform/plan-templates";
import { planModules } from "../src/lib/platform/subscription";
import { OPTIONAL_MODULES as FROM_PERMISSIONS } from "../src/lib/auth/permissions";
import { OPTIONAL_MODULES as FROM_PLATFORM } from "../src/lib/platform/constants";
import { duplicateSerials, isValidImei, normaliseSerial, parseSerialList } from "../src/lib/serials";

describe("module registry (docs/25 §3.3)", () => {
  it("is the one list everyone reads", () => {
    expect(FROM_PERMISSIONS).toBe(OPTIONAL_MODULES);
    expect(FROM_PLATFORM).toBe(OPTIONAL_MODULES);
    expect(OPTIONAL_MODULES).toEqual(expect.arrayContaining(["kitchen", "printer", "delivery", "manufacturing", "lanes", "commissions"]));
  });

  it("the plan is a ceiling: it switches modules off but never rewrites the business's switches", () => {
    const mine = { kitchen: true, lanes: true, commissions: false };
    expect(effectiveModules(mine, null)).toEqual(mine);
    expect(effectiveModules(mine, ["kitchen"])).toEqual({ kitchen: true, lanes: false, commissions: false });
    expect(planModules(mine, { modules: ["lanes", "commissions"] })).toEqual({ kitchen: false, lanes: true, commissions: false });
    expect(mine).toEqual({ kitchen: true, lanes: true, commissions: false });
  });

  it("normalises to a full map and drops unknown keys", () => {
    const n = normaliseEnabled({ kitchen: true, nonsense: true } as Record<string, boolean>);
    expect(Object.keys(n).sort()).toEqual([...OPTIONAL_MODULES].sort());
    expect(n.kitchen).toBe(true);
    expect((n as Record<string, boolean>).nonsense).toBeUndefined();
  });
});

describe("shop types and plan templates (docs/25 §3)", () => {
  it("presets only modules that exist today", () => {
    for (const t of SHOP_TYPE_KEYS) for (const k of Object.keys(shopTypeModules(t))) expect(OPTIONAL_MODULES).toContain(k);
    expect(shopTypeModules("restaurant")).toMatchObject({ kitchen: true, printer: true, delivery: true, lanes: false });
    expect(shopTypeModules("mobile_shop")).toMatchObject({ repair: true, used_devices: true, printer: true, commissions: true, kitchen: false, rental: false });
  });
  it("templates keep only modules in the registry; Everything stays every module", () => {
    const mobile = PLAN_TEMPLATES.find((t) => t.key === "mobile_shop")!;
    expect(templateModules(mobile)).toEqual(["repair", "used_devices", "printer", "commissions"]);
    expect(templateModules(PLAN_TEMPLATES.find((t) => t.key === "everything")!)).toBeNull();
    expect(new Set(PLAN_TEMPLATES.map((t) => t.key)).size).toBe(PLAN_TEMPLATES.length);
  });
});

describe("serial helpers", () => {
  it("normalises, splits pasted lists and spots repeats", () => {
    expect(normaliseSerial(" 3569 3803-5643 809 ")).toBe("356938035643809");
    expect(parseSerialList("a1, b2\nc3;;\t d4")).toEqual(["A1", "B2", "C3", "D4"]);
    expect(duplicateSerials(["a1", "A1", "b2"])).toEqual(["A1"]);
  });
  it("checks the IMEI check digit", () => {
    expect(isValidImei("356938035643809")).toBe(true);
    expect(isValidImei("356938035643808")).toBe(false);
    expect(isValidImei("12345")).toBe(false);
  });
});

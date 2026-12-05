import { describe, it, expect } from "vitest";
import { planRequirements, whatCanIMake, PlanCalcError, type CalcRecipe, type CalcInput } from "../src/lib/services/planning-calc";

// modules/production-planning.md, the mock-up's example: coconut → copra → oil, and banana chips
const COCONUT = 1, COPRA = 2, OIL = 3, CAKE = 4, HUSK = 5, BANANA = 6, PALM = 7, SALT = 8, POUCH = 9, CHIPS = 10;
const p = (variationId: number, name: string, unit = "kg") => ({ productId: variationId, variationId, name, unit });

const copraRecipe: CalcRecipe = { id: 11, name: "Dried coconut → copra (100 kg)", productionCostType: "fixed", productionCost: 0,
  outputs: [{ ...p(COPRA, "Copra"), quantity: 100, isPrimary: true, costSharePercent: 100 }, { ...p(HUSK, "Husk"), quantity: 60, isPrimary: false, costSharePercent: 0 }],
  ingredients: [{ ...p(COCONUT, "Dried coconut", "pcs"), quantity: 400, wastePercent: 0 }] };
const oilRecipe: CalcRecipe = { id: 12, name: "Copra → coconut oil (100 kg)", productionCostType: "fixed", productionCost: 800,
  outputs: [{ ...p(OIL, "Coconut oil", "L"), quantity: 60, isPrimary: true, costSharePercent: 85 }, { ...p(CAKE, "Oil cake"), quantity: 35, isPrimary: false, costSharePercent: 15 }],
  ingredients: [{ ...p(COPRA, "Copra"), quantity: 100, wastePercent: 0 }] };
const chipsRecipe: CalcRecipe = { id: 13, name: "Banana chips (40 packs)", productionCostType: "fixed", productionCost: 0,
  outputs: [{ ...p(CHIPS, "Banana chips 250 g", "pcs"), quantity: 40, isPrimary: true, costSharePercent: 100 }],
  ingredients: [{ ...p(BANANA, "Raw banana"), quantity: 15, wastePercent: 5 }, { ...p(PALM, "Palm oil", "L"), quantity: 3, wastePercent: 0 }, { ...p(SALT, "Salt"), quantity: 0.2, wastePercent: 0 }, { ...p(POUCH, "Pouch 250 g", "pcs"), quantity: 40, wastePercent: 0 }] };

const base = (over: Partial<CalcInput> = {}): CalcInput => ({
  targets: [{ key: "a", ...p(OIL, "Coconut oil", "L"), quantity: 120, recipeId: 12 }, { key: "b", ...p(CHIPS, "Banana chips 250 g", "pcs"), quantity: 80, recipeId: 13 }],
  recipes: new Map([[11, copraRecipe], [12, oilRecipe], [13, chipsRecipe]]),
  defaultRecipe: new Map([[COPRA, 11], [OIL, 12], [CHIPS, 13]]),
  stock: new Map([[COCONUT, 300], [COPRA, 40], [BANANA, 12], [PALM, 20], [SALT, 5], [POUCH, 50]]),
  held: new Map([[COCONUT, 50]]),
  onOrder: new Map([[COCONUT, 200]]),
  wholeBatches: false, makeSemiFinished: true, ...over,
});
const mat = (r: ReturnType<typeof planRequirements>, v: number) => r.materials.find((m) => m.variationId === v)!;

describe("production planning — requirements", () => {
  it("works out the mock-up example: copra made first, shortages netted against stock, other plans and orders", () => {
    const r = planRequirements(base());
    expect(r.steps.map((s) => [s.key, s.multiplier, s.level])).toEqual([["s:2", "1.6", 1], ["t:b", "2", 0], ["t:a", "2", 0]]);
    expect(mat(r, COPRA)).toMatchObject({ needed: "200", make: "160", short: "0" });
    expect(mat(r, COCONUT)).toMatchObject({ needed: "640", free: "250", onOrder: "200", short: "190" });
    expect(mat(r, BANANA)).toMatchObject({ needed: "31.5", short: "19.5" });   // 2 × 15 kg + 5 % waste
    expect(mat(r, POUCH).short).toBe("30");
    expect(mat(r, PALM).short).toBe("0");
    expect(r.steps.find((s) => s.key === "t:a")!.outputs.map((o) => o.quantity)).toEqual(["120", "70"]); // + 70 kg oil cake
    expect(r.steps.find((s) => s.key === "s:2")!.feeds).toEqual(["t:a"]);
  });

  it("with the semi-finished switch off, copra is simply short", () => {
    const r = planRequirements(base({ makeSemiFinished: false }));
    expect(r.steps.some((s) => s.kind === "semi")).toBe(false);
    expect(mat(r, COPRA)).toMatchObject({ make: null, short: "160" });
    expect(r.materials.some((m) => m.variationId === COCONUT)).toBe(false);
  });

  it("enough semi-finished stock: nothing extra is made", () => {
    const r = planRequirements(base({ stock: new Map([[COPRA, 500]]) }));
    expect(r.steps.some((s) => s.kind === "semi")).toBe(false);
    expect(mat(r, COPRA).short).toBe("0");
  });

  it("whole batches round up", () => {
    const r = planRequirements(base({ wholeBatches: true, targets: [{ key: "a", ...p(OIL, "Coconut oil", "L"), quantity: 100, recipeId: 12 }] }));
    const step = r.steps.find((s) => s.key === "t:a")!;
    expect(step.multiplier).toBe("2");
    expect(step.outputs[0]!.quantity).toBe("120");
    expect(mat(r, COPRA).make).toBe("160"); // 200 − 40 in stock
    expect(r.steps.find((s) => s.kind === "semi")!.multiplier).toBe("2"); // 1.6 → 2 batches of copra
  });

  it("estimates cost: semi-finished valued at what its step makes it for", () => {
    const r = planRequirements(base({ targets: [{ key: "a", ...p(OIL, "Coconut oil", "L"), quantity: 120, recipeId: 12 }], cost: new Map([[COCONUT, 25], [COPRA, 95]]) }));
    expect(r.steps.find((s) => s.kind === "semi")!.estUnitCost).toBe("100"); // 640 × 25 / 160 kg
    // oil step: 200 kg copra × 100 + 800 = 20,800; 85 % on 120 L
    expect(r.steps.find((s) => s.key === "t:a")!.estCost).toBe("20800");
    expect(r.steps.find((s) => s.key === "t:a")!.estUnitCost).toBe("147.3333");
    expect(r.estTotal).toBe("16800"); // 640 coconuts × 25 + 800 production cost — copra itself is not bought
  });

  it("refuses a target without a recipe and a recipe loop", () => {
    expect(() => planRequirements(base({ targets: [{ key: "x", ...p(OIL, "Coconut oil"), quantity: 1, recipeId: null }] }))).toThrow(PlanCalcError);
    const loopA: CalcRecipe = { id: 21, name: "A", productionCostType: "fixed", productionCost: 0, outputs: [{ ...p(100, "A"), quantity: 1, isPrimary: true }], ingredients: [{ ...p(101, "B"), quantity: 1, wastePercent: 0 }] };
    const loopB: CalcRecipe = { id: 22, name: "B", productionCostType: "fixed", productionCost: 0, outputs: [{ ...p(101, "B"), quantity: 1, isPrimary: true }], ingredients: [{ ...p(100, "A"), quantity: 2, wastePercent: 0 }] };
    expect(() => planRequirements({ ...base(), targets: [{ key: "x", ...p(100, "A"), quantity: 1, recipeId: 21 }], recipes: new Map([[21, loopA], [22, loopB]]), defaultRecipe: new Map([[100, 21], [101, 22]]), stock: new Map() })).toThrow(/circle/);
  });
});

describe("production planning — what can I make", () => {
  it("names the ingredient that runs out first", () => {
    const res = whatCanIMake(BANANA, 63, [chipsRecipe], new Map([[PALM, 6], [SALT, 5], [POUCH, 1000]]));
    // 63 kg banana = 4 batches, but palm oil allows only 2
    expect(res[0]).toMatchObject({ multiplier: "2", limitedBy: "Palm oil" });
    expect(res[0]!.outputs[0]!.quantity).toBe("80");
    const oil = whatCanIMake(COPRA, 100, [oilRecipe, chipsRecipe], new Map());
    expect(oil).toHaveLength(1);
    expect(oil[0]).toMatchObject({ multiplier: "1", limitedBy: null });
  });
});

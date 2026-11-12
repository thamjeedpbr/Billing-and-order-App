import { describe, it, expect } from "vitest";
import Decimal from "decimal.js";
import { allocateBatchCost, saleValueShares } from "../src/lib/services/manufacturing-cost";

describe("manufacturing cost allocation", () => {
  it("splits batch cost by share and puts the rounding remainder on the primary", () => {
    // docs/modules/manufacturing.md worked example: 10,300 → oil 85 % / cake 15 %
    const [oil, cake] = allocateBatchCost([{ costSharePercent: 85, isPrimary: true }, { costSharePercent: 15 }], new Decimal(10300));
    expect(oil!.toString()).toBe("8755");
    expect(cake!.toString()).toBe("1545");
    // three-way split that cannot be represented exactly in 4 dp
    const parts = allocateBatchCost([{ costSharePercent: "33.3333", isPrimary: true }, { costSharePercent: "33.3333" }, { costSharePercent: "33.3334" }], new Decimal(100));
    expect(parts.reduce((a, b) => a.plus(b), new Decimal(0)).toString()).toBe("100");
    expect(parts[1]!.toString()).toBe("33.3333");
  });

  it("an output that got nothing carries no cost: its share goes to the others", () => {
    // cutting a bird: meat 78 %, liver 12 %, bones 10 % — and no liver this time
    const [meat, liver, bones] = allocateBatchCost([{ costSharePercent: 78, isPrimary: true, quantity: 6.5 }, { costSharePercent: 12, quantity: 0 }, { costSharePercent: 10, quantity: 1.2 }], new Decimal(1100));
    expect(liver!.toString()).toBe("0");
    expect(meat!.plus(bones!).toString()).toBe("1100");
    expect(meat!.toDecimalPlaces(2).toString()).toBe("975"); // 78 of the 88 that is left
    // primary-only and the primary got nothing: the by-products share it evenly, remainder on the first of them
    const p = allocateBatchCost([{ costSharePercent: 100, isPrimary: true, quantity: 0 }, { costSharePercent: 0, quantity: 2 }, { costSharePercent: 0, quantity: 1 }], new Decimal(100));
    expect(p.map((x) => x.toString())).toEqual(["0", "50", "50"]);
  });

  it("no recipe: shares from selling value, then quantity, then evenly", () => {
    const prices = new Map([[1, new Decimal(240)], [2, new Decimal(120)], [3, new Decimal(0)]]);
    // 4.2 kg meat at ₹240 (1,008) and 0.3 kg liver at ₹120 (36): liver carries 36 / 1,044 of the cost
    const [meat, liver] = saleValueShares([{ variationId: 1, quantity: 4.2 }, { variationId: 2, quantity: 0.3 }], prices);
    expect(liver).toBe(3.4483);
    expect(meat! + liver!).toBeCloseTo(100, 10);
    // a by-product with no selling price next to priced ones carries nothing
    expect(saleValueShares([{ variationId: 1, quantity: 1 }, { variationId: 3, quantity: 1 }], prices)).toEqual([100, 0]);
    // nothing weighed yet (a draft): the expected quantities are used
    expect(saleValueShares([{ variationId: 1, quantity: 0, expectedQty: 1 }, { variationId: 2, quantity: 0, expectedQty: 2 }], prices)).toEqual([50, 50]);
    // nothing priced: by quantity; nothing at all: evenly, and always exactly 100
    expect(saleValueShares([{ variationId: 3, quantity: 3 }, { variationId: 9, quantity: 1 }], prices)).toEqual([75, 25]);
    const even = saleValueShares([{ variationId: 3, quantity: 0 }, { variationId: 9, quantity: 0 }, { variationId: 8, quantity: 0 }], prices);
    expect(even.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 10);
  });
});

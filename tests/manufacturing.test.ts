import { describe, it, expect } from "vitest";
import Decimal from "decimal.js";
import { allocateBatchCost } from "../src/lib/services/manufacturing-cost";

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
});

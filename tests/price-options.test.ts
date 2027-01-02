import { describe, expect, it } from "vitest";
import { priceOptions } from "../src/components/pos/price-options";

const groups = [{ id: 1, name: "Retail" }, { id: 2, name: "Wholesale" }];
const ids = (o: Partial<Parameters<typeof priceOptions>[1]>) => priceOptions(groups, { own: null, normal: null, current: null, any: true, ...o }).map((x) => x.id);

describe("the price row on the Simple POS", () => {
  it("offers every group to a walk-in, and the customer's own one right after the normal price", () => {
    expect(ids({})).toEqual([null, 1, 2]);
    expect(ids({ own: 2, current: 2 })).toEqual([null, 2, 1]);
    expect(priceOptions([], { own: null, normal: null, current: null, any: true })).toHaveLength(1);
  });
  it("without the permission: only the normal price and the customer's own (or the one the order is on)", () => {
    expect(ids({ any: false })).toEqual([null]);
    expect(ids({ any: false, own: 2 })).toEqual([null, 2]);
    expect(ids({ any: false, current: 1 })).toEqual([null, 1]);
  });
});

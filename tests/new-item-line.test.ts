import { describe, it, expect } from "vitest";
import { costBeforeTax, lineFromNewItem } from "../src/lib/new-item-line";
import type { EditLine } from "../src/components/documents/money";

const line = (o: Partial<EditLine> = {}): EditLine => ({ key: "k1", variationId: 0, name: "Water", sku: "CUSTOM", unit: "pc", quantity: "36", unitPrice: "118", priceMode: "inclusive", discountType: "percentage", discountValue: "5",
  taxCategoryId: "7", taxRate: 18, sellPriceInc: "150", note: "blue cap", trackBatches: false, trackExpiry: false, isCustom: true, ...o });
const fresh = line({ key: "fresh", variationId: 42, sku: "P00042", quantity: "1", unitPrice: "100", priceMode: "exclusive", discountType: "", discountValue: "0", sellPriceInc: "", note: "", isCustom: undefined });

describe("a custom purchase line made into a product", () => {
  it("fills the cost before tax", () => {
    expect(costBeforeTax(line())).toBe("100");
    expect(costBeforeTax(line({ priceMode: "exclusive" }))).toBe("118");
    expect(costBeforeTax(line({ unitPrice: "0" }))).toBe("");
    expect(costBeforeTax(line({ unitPrice: "abc" }))).toBe("");
  });
  it("keeps what was typed on the line, cost included", () => {
    expect(lineFromNewItem(line(), fresh, { cost: "100", taxCategoryId: "7" })).toMatchObject({ key: "k1", variationId: 42, sku: "P00042", quantity: "36", unitPrice: "118", priceMode: "inclusive", discountType: "percentage", discountValue: "5", sellPriceInc: "150", note: "blue cap", isCustom: undefined });
  });
  it("takes the window's cost when the cost or the tax was changed there", () => {
    expect(lineFromNewItem(line(), fresh, { cost: "90", taxCategoryId: "7" })).toMatchObject({ unitPrice: "90", priceMode: "exclusive" });
    expect(lineFromNewItem(line(), fresh, { cost: "100", taxCategoryId: "" })).toMatchObject({ unitPrice: "100", priceMode: "exclusive" });
    expect(lineFromNewItem(line({ unitPrice: "0" }), fresh, { cost: "", taxCategoryId: "7" })).toMatchObject({ unitPrice: "0" });
  });
});

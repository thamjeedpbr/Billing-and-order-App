import Decimal from "decimal.js";
import type { EditLine } from "@/components/documents/money";

const num = (v: string) => { try { return new Decimal(v || 0); } catch { return new Decimal(0); } };

/** What a line's typed cost is before tax, for the New product window ("" = nothing typed yet). */
export function costBeforeTax(l: Pick<EditLine, "unitPrice" | "priceMode" | "taxRate">): string {
  const v = num(l.unitPrice); if (v.lte(0)) return "";
  return (l.priceMode === "inclusive" ? v.div(new Decimal(l.taxRate || 0).div(100).plus(1)) : v).toDecimalPlaces(4).toString();
}

/**
 * A custom line that became a product: the new product's line keeps what was typed on it (quantity, discount, note, new
 * selling price). The cost stays exactly as typed unless the window changed the cost or the tax; then it is the window's,
 * before tax.
 */
export function lineFromNewItem(was: EditLine, fresh: EditLine, saved: { cost: string; taxCategoryId: string }): EditLine {
  const same = num(saved.cost).eq(num(costBeforeTax(was))) && saved.taxCategoryId === was.taxCategoryId;
  return { ...fresh, key: was.key, quantity: was.quantity, note: was.note, discountType: was.discountType, discountValue: was.discountValue, sellPriceInc: was.sellPriceInc,
    ...(same ? { unitPrice: was.unitPrice, priceMode: was.priceMode } : { unitPrice: num(saved.cost).toString(), priceMode: "exclusive" as const }) };
}

import Decimal from "decimal.js";

/** variations.profit_percent is numeric(7,4): it holds -999.9999 … 999.9999. */
const MAX = new Decimal("999.9999");

/**
 * Margin over purchase price, as stored on a variation: 0 with no purchase price, and held at ±999.9999 so a very low
 * purchase price (an item bought for 1 and sold for 50) saves instead of failing the whole product or import.
 */
export function profitPercent(sellExc: Decimal, purchaseExc: Decimal): string {
  if (!purchaseExc.gt(0)) return "0.0000";
  return Decimal.min(MAX, Decimal.max(MAX.neg(), sellExc.minus(purchaseExc).div(purchaseExc).mul(100))).toFixed(4);
}

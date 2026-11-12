import Decimal from "decimal.js";

const D = (v: string | number | Decimal | null | undefined) => new Decimal(v ?? 0);

/**
 * Split a batch cost across outputs by cost share % (docs/modules/manufacturing.md § Cost formula).
 * - An output that got nothing this time (`quantity` 0) carries no cost: there is no stock to hold it, so its share
 *   goes to the outputs that did come out, in proportion to their own shares. (Cutting yields vary: no liver in this
 *   bird must not make part of the bird's cost disappear.) Outputs passed without a `quantity` all count as produced.
 * - If none of the produced outputs has a share (primary-only, and the primary got nothing), they share evenly.
 * - Rounded to 4 dp; the rounding remainder lands on the primary output, or the first produced one when the primary
 *   got nothing, so Σ allocated = batch cost exactly.
 */
export function allocateBatchCost<T extends { costSharePercent: number | string; isPrimary?: boolean; quantity?: number | string }>(outputs: T[], batchCost: Decimal): Decimal[] {
  if (!outputs.length) return [];
  const made = outputs.map((o) => o.quantity === undefined || D(o.quantity).gt(0));
  const live = made.some(Boolean) ? made : outputs.map(() => true);
  const share = outputs.map((o, i) => (live[i] ? D(o.costSharePercent) : new Decimal(0)));
  const sum = share.reduce((a, b) => a.plus(b), new Decimal(0));
  const count = live.filter(Boolean).length;
  const weight = sum.gt(0) ? share.map((x) => x.div(sum)) : live.map((x) => (x ? new Decimal(1).div(count) : new Decimal(0)));
  const parts = weight.map((w) => batchCost.mul(w).toDecimalPlaces(4));
  const primary = outputs.findIndex((o, i) => o.isPrimary && live[i]);
  const idx = primary >= 0 ? primary : Math.max(0, live.indexOf(true));
  const total = parts.reduce((a, b) => a.plus(b), new Decimal(0));
  parts[idx] = parts[idx]!.plus(batchCost.minus(total));
  return parts;
}

/**
 * Cost shares from selling value, for a batch with no recipe (docs/modules/manufacturing.md § Cost formula): each output's
 * quantity × selling price over the total, so a by-product that sells for little carries little of the cost. The good
 * quantity is used, or the expected one while nothing has been weighed yet (a draft). Nothing priced → by quantity;
 * no quantity either → evenly. Percentages to 4 dp, the rounding remainder on the largest, so they total exactly 100.
 * An output with no selling price, next to ones that have one, gets 0 % (a by-product worth nothing carries no cost).
 */
export function saleValueShares(outputs: Array<{ variationId: number; quantity: number | string; expectedQty?: number | string }>, prices: Map<number, Decimal>): number[] {
  if (!outputs.length) return [];
  const weighed = outputs.some((o) => D(o.quantity).gt(0));
  const qty = outputs.map((o) => Decimal.max(0, D(weighed ? o.quantity : o.expectedQty)));
  const value = qty.map((q, i) => q.mul(Decimal.max(0, prices.get(outputs[i]!.variationId) ?? 0)));
  const total = (xs: Decimal[]) => xs.reduce((a, b) => a.plus(b), new Decimal(0));
  const weight = total(value).gt(0) ? value : total(qty).gt(0) ? qty : outputs.map(() => new Decimal(1));
  const sum = total(weight);
  const pct = weight.map((w) => w.mul(100).div(sum).toDecimalPlaces(4));
  const big = pct.reduce((at, p, i) => (p.gt(pct[at]!) ? i : at), 0);
  pct[big] = pct[big]!.plus(new Decimal(100).minus(total(pct)));
  return pct.map((p) => p.toNumber());
}

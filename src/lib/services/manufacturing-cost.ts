import Decimal from "decimal.js";

const D = (v: string | number | Decimal | null | undefined) => new Decimal(v ?? 0);

/**
 * Split a batch cost across outputs by cost share % (docs/modules/manufacturing.md § Cost formula).
 * Rounded to 4 dp; any rounding remainder lands on the primary output so Σ allocated = batch cost exactly.
 */
export function allocateBatchCost<T extends { costSharePercent: number | string; isPrimary?: boolean }>(outputs: T[], batchCost: Decimal): Decimal[] {
  const primaryIdx = Math.max(0, outputs.findIndex((o) => o.isPrimary));
  const parts = outputs.map((o) => batchCost.mul(D(o.costSharePercent)).div(100).toDecimalPlaces(4));
  const sum = parts.reduce((a, b) => a.plus(b), new Decimal(0));
  if (parts.length) parts[primaryIdx] = parts[primaryIdx]!.plus(batchCost.minus(sum));
  return parts;
}

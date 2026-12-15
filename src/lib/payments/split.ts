import Decimal from "decimal.js";
import { z } from "zod";
import { AppError } from "@/lib/errors";
import { moneyAmount } from "@/lib/money-input";
import { splitTotal } from "./multi-pay";

/** `split` on a service that otherwise takes one method: JSON from a form, or the lines themselves. */
const splitLineSchema = z.object({
  paymentMethodId: z.coerce.number().int().positive(),
  accountId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()).default(null),
  amount: moneyAmount(),
  referenceNo: z.preprocess((v) => (typeof v === "string" && v.trim() ? v.trim() : null), z.string().max(60).nullable()).default(null),
});
export type SplitPay = z.infer<typeof splitLineSchema>;
export const splitField = z.preprocess((v) => {
  if (v === "" || v == null) return null;
  if (typeof v !== "string") return v;
  try { return JSON.parse(v); } catch { return v; }
}, z.array(splitLineSchema).min(1).max(20).nullable()).default(null);

/**
 * The lines of a payment of `total`: the split, which must add up to it, or the one method. A few cents of rounding
 * between the screen's total and the server's go on the last line.
 */
export function payLinesOf(split: SplitPay[] | null | undefined, total: Decimal.Value, one: Omit<SplitPay, "amount">): SplitPay[] {
  if (!split?.length) return [{ ...one, amount: new Decimal(total).toDecimalPlaces(2).toNumber() }];
  const sum = splitTotal(split);
  const off = new Decimal(total).toDecimalPlaces(2).minus(sum), last = split[split.length - 1]!;
  const fixed = off.plus(last.amount);
  if (off.abs().gt(0.05) || fixed.lte(0)) throw new AppError(`The payments add up to ${sum.toFixed(2)}, not ${new Decimal(total).toFixed(2)} — fix the amounts`, "amount");
  return off.isZero() ? split : [...split.slice(0, -1), { ...last, amount: fixed.toNumber() }];
}

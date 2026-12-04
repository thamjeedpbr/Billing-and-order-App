import { z } from "zod";
import Decimal from "decimal.js";

/**
 * A money amount keyed in (a payment, a receipt, a voucher row): rounded to the cent first, then checked (review L4).
 * Money changes hands in whole cents — a 4-dp amount would leave a sub-cent open on a bill or an account forever.
 */
export const moneyAmount = (positive = "Amount must be more than 0", invalid?: string) =>
  z.coerce.number(invalid ? { message: invalid } : undefined)
    .transform((v) => new Decimal(v).toDecimalPlaces(2).toNumber())
    .pipe(z.number().positive(positive));

import "server-only";
import Decimal from "decimal.js";
import { can, type Session } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";

/**
 * The refund cap set on a user (Settings › Users › Max refund, `users.max_refund_amount`; review H6): money handed back
 * to a customer in one go — a sale return refunded now, a price credit paid out, held money given back, a cancelled
 * bill's payment reversed, a wallet withdrawal — may not exceed it unless the user has `payment.refund_override`.
 * No cap set = no limit. Automatic refunds (an order deposit over its bill, a gateway refund) are not capped.
 */
export function assertRefundCap(session: Session, amount: Decimal.Value) {
  const cap = session.user.maxRefundAmount;
  if (cap == null || can(session, "payment.refund_override")) return;
  if (new Decimal(amount).gt(new Decimal(cap).plus(0.005))) {
    throw new AppError(`You can refund at most ${new Decimal(cap).toFixed(2)} at a time — ask someone who may refund more`, "amount");
  }
}

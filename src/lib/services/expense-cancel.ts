import "server-only";
import { AppError } from "@/lib/errors";
import { and, eq, isNull, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import type { Session } from "@/lib/auth/session";
import { logEvent } from "@/lib/db/log";
import type { Tx } from "./stock";
import { creditJournalOf } from "./expense-credit";
import { cancelJournalTx } from "./journal-post";
import { assertOpenPeriod } from "./period-lock";
import { followPurchasesTx, postDepreciationTx } from "./fixed-assets";
import { reversePaymentsTx } from "./payment-reverse";

/**
 * Cancel an expense (the row must be locked by the caller). Its payments come back to their accounts, except money on a
 * staff ledger (salary paid / advance set off — money-post.ts): that is the staff member's money, not this expense's, so
 * it stays and becomes their balance again. On credit to a contact, the contact's journal is cancelled too.
 * Used by the Expenses screen and by cancelling a payroll run (docs/32 §7.2 step 7).
 */
export async function cancelExpenseTx(tx: Tx, session: Session, d: { id: number; businessId: number; docDate: Date; meta: unknown }) {
  const bid = d.businessId, id = d.id;
  // an investor's profit share (modules/investments.md Phase 3) is paid into their wallet with it — the two go together
  if ((d.meta as { investmentDealId?: number } | null)?.investmentDealId) throw new AppError("This is an investor's profit share from a settled deal — it can't be cancelled on its own");
  await assertOpenPeriod(tx, bid, d.docDate);
  const allocs = await tx.select({ paymentId: s.paymentAllocations.paymentId, amount: s.paymentAllocations.amount, ledgerKey: s.payments.ledgerKey }).from(s.paymentAllocations)
    .innerJoin(s.payments, eq(s.payments.id, s.paymentAllocations.paymentId)).where(and(eq(s.paymentAllocations.documentId, id), isNull(s.payments.deletedAt)));
  await tx.delete(s.paymentAllocations).where(eq(s.paymentAllocations.documentId, id));
  // the money comes back by a refund payment today (the original stays where it was taken — closed register, locked month)
  const back = new Map(allocs.filter((a) => a.ledgerKey == null).map((a) => [a.paymentId, new Decimal(a.amount)]));
  const [doc] = await tx.select({ docNo: s.documents.docNo }).from(s.documents).where(eq(s.documents.id, id));
  await reversePaymentsTx(tx, session, id, back, `Refund — expense ${doc?.docNo ?? `#${id}`} cancelled`);
  // money paid on a receipt / payment voucher and now given back: the voucher records how much came back (review M4)
  for (const [pid, amt] of back) {
    const [p] = await tx.select({ voucherId: s.payments.voucherId }).from(s.payments).where(eq(s.payments.id, pid));
    if (p?.voucherId) await tx.update(s.moneyVouchers).set({ reversedAmount: sql`${s.moneyVouchers.reversedAmount} + ${amt.toFixed(4)}`, updatedAt: new Date() }).where(eq(s.moneyVouchers.id, p.voucherId));
  }
  const creditJournalId = creditJournalOf(d.meta);
  if (creditJournalId != null) {
    const [j] = await tx.select({ cancelledAt: s.journals.cancelledAt }).from(s.journals).where(and(eq(s.journals.id, creditJournalId), eq(s.journals.businessId, bid)));
    if (j && !j.cancelledAt) await cancelJournalTx(tx, session, creditJournalId, { byExpense: true });
  }
  await tx.update(s.documents).set({ status: "cancelled", cancelledAt: new Date(), paidTotal: "0", paymentStatus: "due" }).where(eq(s.documents.id, id));
  // an asset: off the Fixed assets list, and its depreciation taken back
  const [asset] = await tx.select({ id: s.fixedAssets.id }).from(s.fixedAssets).where(and(eq(s.fixedAssets.businessId, bid), eq(s.fixedAssets.documentId, id)));
  if (asset) { await followPurchasesTx(tx, bid, { documentId: id, add: false }); await postDepreciationTx(tx, bid); }
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "expense", entityId: id, action: "cancelled" });
}

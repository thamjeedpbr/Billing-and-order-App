import "server-only";
import { AppError } from "@/lib/errors";
import { and, eq, inArray, isNull } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { Session } from "@/lib/auth/session";
import { logEvent } from "@/lib/db/log";
import type { Tx } from "./stock";
import { creditJournalOf } from "./expense-credit";
import { cancelJournalTx } from "./journal-post";
import { assertOpenPeriod } from "./period-lock";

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
  const allocs = await tx.select({ paymentId: s.paymentAllocations.paymentId }).from(s.paymentAllocations).where(eq(s.paymentAllocations.documentId, id));
  await tx.delete(s.paymentAllocations).where(eq(s.paymentAllocations.documentId, id));
  if (allocs.length) await tx.update(s.payments).set({ deletedAt: new Date() }).where(and(inArray(s.payments.id, allocs.map((a) => a.paymentId)), isNull(s.payments.ledgerKey)));
  const creditJournalId = creditJournalOf(d.meta);
  if (creditJournalId != null) {
    const [j] = await tx.select({ cancelledAt: s.journals.cancelledAt }).from(s.journals).where(and(eq(s.journals.id, creditJournalId), eq(s.journals.businessId, bid)));
    if (j && !j.cancelledAt) await cancelJournalTx(tx, session, creditJournalId, { byExpense: true });
  }
  await tx.update(s.documents).set({ status: "cancelled", cancelledAt: new Date(), paidTotal: "0", paymentStatus: "due" }).where(eq(s.documents.id, id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "expense", entityId: id, action: "cancelled" });
}

import "server-only";
import { eq, inArray } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import type { Session } from "@/lib/auth/session";
import type { Tx } from "./stock";
import { openRegisterFor } from "./register";
import { assertOpenPeriod } from "./period-lock";
import { logEvent } from "@/lib/db/log";
import { assertRefundCap } from "./refund-cap";
import { pointsPaymentIds, reversePointsTx } from "./loyalty-pay";

/**
 * Hand money back on a cancelled document without rewriting history (docs/modules/payments.md).
 *
 * The original payment stays exactly as it was taken — its day, its register, its amount — so a register that has
 * already closed and a month that is already locked do not move. A mirror payment records the money going back:
 * today, on the cancelling cashier's open register (so that register's close expects the cash to leave), linked by
 * `refund_of_payment_id`. Both stay allocated to the cancelled document, so neither ever reads as free advance money
 * (and an expense's payments keep their Expenses Payable / staff side in the ledger); `refreshPaid` reads a cancelled
 * document as 0 paid.
 *
 * `amounts`: payment id → the part of it that goes back (what was allocated to this document). The caller has already
 * removed those allocations.
 *
 * A payment made with loyalty points goes back as points (loyalty-pay.ts): no money leaves, so no refund cap and no register.
 */
export async function reversePaymentsTx(tx: Tx, session: Session, documentId: number, amounts: Map<number, Decimal>, why: string) {
  const ids = [...amounts.keys()];
  if (!ids.length) return [];
  const bid = session.business!.id;
  const now = new Date();
  await assertOpenPeriod(tx, bid, now);
  const reg = await openRegisterFor(tx, session.user.id);
  const originals = await tx.select().from(s.payments).where(inArray(s.payments.id, ids));
  const points = await pointsPaymentIds(tx, ids);
  // money going back to a customer (their payment came in) is capped like any refund — not a supplier's refund on a
  // debit note / purchase being handed back to them
  const [doc] = await tx.select({ type: s.documents.type }).from(s.documents).where(eq(s.documents.id, documentId));
  if (doc?.type !== "purchase" && doc?.type !== "purchase_return")
    assertRefundCap(session, originals.filter((p) => p.businessId === bid && p.direction === "in" && !points.has(p.id)).reduce((a, p) => a.plus(amounts.get(p.id) ?? 0), new Decimal(0)));
  const made: number[] = [];
  for (const p of originals) {
    if (p.businessId !== bid) continue;
    const amt = amounts.get(p.id)!;
    if (amt.lte(0.00005)) continue;
    await tx.insert(s.paymentAllocations).values({ paymentId: p.id, documentId, amount: amt.toFixed(4) });
    const [r] = await tx.insert(s.payments).values({
      businessId: bid, locationId: p.locationId, contactId: p.contactId, direction: p.direction === "in" ? "out" : "in",
      paymentMethodId: p.paymentMethodId, accountId: p.accountId, amount: amt.toFixed(4), paidAt: now,
      isRefund: !p.isRefund, refundOfPaymentId: p.id, cashRegisterId: points.has(p.id) ? null : reg?.id ?? null,
      purpose: p.purpose, refType: p.refType, refId: p.refId, ledgerKey: p.ledgerKey,
      note: why.slice(0, 300), createdBy: session.user.id,
    }).returning({ id: s.payments.id });
    await tx.insert(s.paymentAllocations).values({ paymentId: r!.id, documentId, amount: amt.toFixed(4) });
    if (points.has(p.id)) await reversePointsTx(tx, session, p, r!.id, amt, now, why);
    made.push(r!.id);
    await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "payment", entityId: r!.id, action: "refunded", changes: { reversalOf: p.id, document: documentId, amount: amt.toFixed(2), register: reg?.id ?? null } });
  }
  return made;
}

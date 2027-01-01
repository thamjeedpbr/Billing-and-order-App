import "server-only";
import { dayStartOf, shopDay } from "@/lib/dates";
import { shopDayOf } from "@/lib/shop-day";
import { and, eq, isNull, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { ulid } from "ulid";
import { z } from "zod";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { assertAccountsMine, inMyLocations } from "@/lib/auth/locations";
import { editDaysOf, editWindowMessage, inEditWindow } from "@/lib/sale-rules";
import { pointsPaymentIds } from "./loyalty-pay";
import { logEvent } from "@/lib/db/log";
import { localDay } from "@/lib/dates";
import { moneyAmount } from "@/lib/money-input";
import type { Tx } from "./stock";
import { refreshPaid } from "./documents";
import { assertOpenPeriod } from "./period-lock";
import { dayStatus } from "./day-lock";
import { customerOutstanding, paymentMethodsFor } from "./sale-post";

/**
 * Fix payment (docs/modules/payments.md §Fix payment): correct how a bill's money was recorded — method, account, amount,
 * reference — on a sale, a repair bill or a purchase.
 *
 * - Its cash register is still open (or it went through none) and its day is not locked: the payment itself is changed,
 *   so the cash / bank books and the register simply show the right thing.
 * - Its register was counted, its day was verified (day-lock.ts) or its month is locked: that day is never rewritten. Two entries are made today — the wrong
 *   one is taken out of its account, the right one goes into the right account. Neither is on a register: no cash moved today.
 */
export const correctPaymentSchema = z.object({
  documentId: z.coerce.number().int(), paymentId: z.coerce.number().int(),
  amount: moneyAmount(undefined), paymentMethodId: z.coerce.number().int(),
  accountId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()).default(null),
  referenceNo: z.string().trim().max(100).nullable().default(null),
  reason: z.string().trim().min(3, "Say why it is changed").max(300),
});
export type CorrectPaymentInput = z.infer<typeof correctPaymentSchema>;

/** What the Fix payment window starts from; `adjusts` = saved as entries dated today (see above). */
export type FixablePayment = { documentId: number; paymentId: number; amount: string; methodId: number; accountId: number | null; referenceNo: string | null; amountLocked: boolean; adjusts: boolean };

/** Correcting a customer's payment needs payment.update; a supplier's, purchase.edit_payment and the right to pay suppliers. */
export const canFixPayments = (session: Session, type: "sale" | "purchase") =>
  type === "sale" ? can(session, "payment.update") : can(session, "purchase.edit_payment") && can(session, "payment.pay_supplier");

/** The payments of a bill this person may correct now, by payment id. The save checks again. */
export async function fixablePayments(db: Pick<Tx, "execute">, session: Session, documentId: number, type: "sale" | "purchase"): Promise<Map<number, FixablePayment>> {
  const out = new Map<number, FixablePayment>();
  if (!canFixPayments(session, type)) return out;
  const b = session.business!, days = editDaysOf(session);
  const rows = await db.execute<{ id: number; amount: string; used: string; method_id: number; account_id: number | null; reference_no: string | null; created: string; paid: string; closed: boolean; verified: boolean; returns: boolean }>(sql`
    select p.id::int as id, p.amount::text as amount, a.amount::text as used, p.payment_method_id::int as method_id, p.account_id::int as account_id, p.reference_no,
           to_json(p.created_at)#>>'{}' as created, to_json(p.paid_at)#>>'{}' as paid, coalesce(r.status = 'closed', false) as closed,
           exists (select 1 from money_days m where m.business_id = p.business_id and m.location_id = p.location_id and m.day = ${shopDayOf(b).of(sql`p.paid_at`)} and m.status = 'verified') as verified,
           exists (select 1 from documents x where x.parent_id = d.id and x.type in ('sale_return', 'purchase_return') and x.status <> 'cancelled') as returns
      from payment_allocations a join payments p on p.id = a.payment_id join documents d on d.id = a.document_id
      left join cash_registers r on r.id = p.cash_register_id
     where d.id = ${documentId} and d.business_id = ${b.id} and d.type = ${type} and d.status not in ('draft', 'cancelled', 'superseded') and p.deleted_at is null
       and not p.is_refund and p.direction = ${type === "sale" ? "in" : "out"} and p.voucher_id is null and p.transfer_id is null and p.advance_doc_id is null
       and not exists (select 1 from payment_methods lm where lm.id = p.payment_method_id and lm.kind = 'loyalty')
       and not exists (select 1 from ecom_online_payments o where o.payment_id = p.id)
       and not exists (select 1 from investment_deals i where i.payment_id = p.id and i.status <> 'cancelled')`);
  for (const r of rows) {
    if (!inEditWindow(r.created, days)) continue;
    const shared = new Decimal(r.amount).minus(r.used).abs().gt(0.004);
    const adjusts = r.closed || r.verified || (!!b.booksLockedUntil && localDay(new Date(r.paid), b.timeZone) <= b.booksLockedUntil);
    if (shared && adjusts) continue;
    out.set(r.id, { documentId, paymentId: r.id, amount: new Decimal(r.used).toFixed(2), methodId: r.method_id, accountId: r.account_id, referenceNo: r.reference_no, amountLocked: shared || r.returns, adjusts });
  }
  return out;
}

export async function correctPaymentTx(tx: Tx, session: Session, input: CorrectPaymentInput, type: "sale" | "purchase") {
  const bid = session.business!.id;
  if (!canFixPayments(session, type)) throw new AppError(`You need permission: ${type === "sale" ? "payment.update" : "purchase.edit_payment"} (correct a payment)`);
  // locked bill first, then the payment — the order every other payment write takes
  const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, input.documentId), eq(s.documents.businessId, bid), eq(s.documents.type, type))).for("update");
  if (!d || !inMyLocations(session, d.locationId) || (type === "sale" && !can(session, "sale.view_all") && d.createdBy !== session.user.id)) throw new AppError("Bill not found");
  if (["draft", "cancelled", "superseded"].includes(d.status)) throw new AppError("The payments of this bill can't be changed", undefined, "CONFLICT");
  const [p] = await tx.select().from(s.payments).where(and(eq(s.payments.id, input.paymentId), eq(s.payments.businessId, bid), isNull(s.payments.deletedAt))).for("update");
  const allocs = p ? await tx.select().from(s.paymentAllocations).where(eq(s.paymentAllocations.paymentId, p.id)) : [];
  const here = allocs.find((a) => a.documentId === d.id);
  if (!p || !here) throw new AppError("This payment is no longer on the bill. Reload the page", undefined, "CONFLICT");

  const days = editDaysOf(session);
  if (!inEditWindow(p.createdAt, days)) throw new AppError(editWindowMessage(days, "payment"), undefined, "CONFLICT");
  if ((await pointsPaymentIds(tx, [p.id])).size) throw new AppError("This was paid with points, so it can't be changed here", undefined, "CONFLICT");
  if (p.isRefund || p.direction !== (type === "sale" ? "in" : "out")) throw new AppError("A refund can't be changed here", undefined, "CONFLICT");
  if (p.voucherId || p.transferId) throw new AppError("This payment was entered in the Money window — cancel its voucher there instead", undefined, "CONFLICT");
  if (p.advanceDocId) throw new AppError("This advance has a tax invoice sent to ZATCA, so it can't be changed", undefined, "CONFLICT");
  const [online] = await tx.select({ id: s.ecomOnlinePayments.id }).from(s.ecomOnlinePayments).where(and(eq(s.ecomOnlinePayments.businessId, bid), eq(s.ecomOnlinePayments.paymentId, p.id)));
  if (online) throw new AppError("This was paid online, so how it was paid can't be changed", undefined, "CONFLICT");
  const [deal] = await tx.select({ dealNo: s.investmentDeals.dealNo }).from(s.investmentDeals).where(and(eq(s.investmentDeals.paymentId, p.id), sql`${s.investmentDeals.status} <> 'cancelled'`));
  if (deal) throw new AppError(`This is the investors' money (${deal.dealNo}) — use Undo investment instead`, undefined, "CONFLICT");

  // the right method and account
  const same = p.paymentMethodId === input.paymentMethodId && p.accountId === input.accountId;
  const [m] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: input.paymentMethodId, accountId: input.accountId, amount: input.amount, referenceNo: null, tendered: null }], { locationId: p.locationId, anyBranch: same });
  if (!m) throw new AppError("Pick how the money was paid", "paymentMethodId");
  if (m.kind === "credit") throw new AppError("'Credit' is not money — pick how it was paid", "paymentMethodId");
  const accountId = input.accountId ?? m.defaultAccountId ?? null;
  // both sides: money can't be taken out of, or put into, another shop's account
  if (!same) await assertAccountsMine(tx, session, [p.accountId, accountId]);

  // the right amount
  const was = new Decimal(here.amount), amount = new Decimal(input.amount).toDecimalPlaces(2);
  const amountChanged = amount.minus(was).abs().gt(0.004);
  const shared = allocs.length > 1 || new Decimal(p.openingAmount).gt(0.004) || new Decimal(p.amount).minus(was).abs().gt(0.004);
  const referenceNo = input.referenceNo || null;
  if (same && accountId === p.accountId && !amountChanged && referenceNo === p.referenceNo) throw new AppError("Nothing was changed");
  if (amountChanged) {
    if (shared) throw new AppError("Part of this money is used elsewhere (another bill or the advance), so its amount can't be changed here", "amount");
    const [ret] = await tx.select({ id: s.documents.id }).from(s.documents).where(and(eq(s.documents.parentId, d.id), sql`${s.documents.type} in ('sale_return', 'purchase_return') and ${s.documents.status} <> 'cancelled'`)).limit(1);
    if (ret) throw new AppError("This bill has a return or refund, so the amount paid can't be changed", "amount", "CONFLICT");
    const room = new Decimal(d.grandTotal).minus(d.paidTotal).plus(was);
    if (amount.gt(Decimal.max(room, 0).plus(0.005))) throw new AppError(`The bill only needs ${Decimal.max(room, 0).toFixed(2)} from this payment`, "amount");
    if (type === "sale" && amount.lt(was)) await assertMayOwe(tx, session, d, was.minus(amount));
  }

  const [reg] = p.cashRegisterId ? await tx.select({ status: s.cashRegisters.status }).from(s.cashRegisters).where(eq(s.cashRegisters.id, p.cashRegisterId)).for("update") : [];
  const until = await lockedUntil(tx, bid), day = localDay(p.paidAt, session.business!.timeZone);
  const verified = p.locationId != null && (await dayStatus(tx, bid, p.locationId, shopDay(p.paidAt, session.business!.timeZone, dayStartOf(session.business)))) === "verified";
  const adjusted = reg?.status === "closed" || verified || (!!until && day <= until);
  let paymentId = p.id;
  if (!adjusted) {
    await tx.update(s.payments).set({ paymentMethodId: m.id, accountId, referenceNo, ...(amountChanged ? { amount: amount.toFixed(4) } : {}), updatedAt: new Date() }).where(eq(s.payments.id, p.id));
    if (amountChanged) {
      await tx.update(s.paymentAllocations).set({ amount: amount.toFixed(4) }).where(and(eq(s.paymentAllocations.paymentId, p.id), eq(s.paymentAllocations.documentId, d.id)));
      await retagWallet(tx, d.id, p.id, p.id, amount);
    }
  } else {
    if (shared) throw new AppError("Its cash register is closed, or its day or month is locked, and part of this money is used elsewhere. Enter the correction as new money in or out today instead.", undefined, "CONFLICT");
    paymentId = await adjustToday(tx, session, d, p, { paymentMethodId: m.id, accountId, amount, referenceNo, reason: input.reason });
  }
  await refreshPaid(tx, d.id);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "payment", entityId: p.id, action: "corrected", changes: { document: d.id, docNo: d.docNo, reason: input.reason, adjustedToday: adjusted, newPayment: adjusted ? paymentId : null,
    from: { amount: was.toFixed(2), paymentMethodId: p.paymentMethodId, accountId: p.accountId, referenceNo: p.referenceNo }, to: { amount: amount.toFixed(2), paymentMethodId: m.id, accountId, referenceNo } } });
  const [after] = await tx.select({ grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal }).from(s.documents).where(eq(s.documents.id, d.id));
  return { id: paymentId, documentId: d.id, adjusted, due: Decimal.max(new Decimal(after!.grandTotal).minus(after!.paidTotal), 0).toFixed(2) };
}

async function lockedUntil(tx: Tx, bid: number) {
  const [b] = await tx.select({ until: s.businesses.booksLockedUntil }).from(s.businesses).where(eq(s.businesses.id, bid));
  return b?.until ?? null;
}

/** Less was paid than recorded: the rest becomes due, under the same rules as selling on credit. */
async function assertMayOwe(tx: Tx, session: Session, d: typeof s.documents.$inferSelect, more: Decimal) {
  const [c] = d.contactId ? await tx.select().from(s.contacts).where(eq(s.contacts.id, d.contactId)) : [];
  if (!c || c.isDefault) throw new AppError("A walk-in bill must stay fully paid. Pick the customer on the bill first, or change the bill", "amount");
  if (!can(session, "sale.credit_sale")) throw new AppError("You need permission: sale.credit_sale — the bill would no longer be fully paid", "amount");
  if (c.creditLimit != null && !can(session, "sale.credit_limit_override")) {
    const owed = (await customerOutstanding(tx, c.id)).plus(more);
    if (owed.gt(c.creditLimit)) throw new AppError(`Credit limit exceeded: they would owe ${owed.toFixed(2)}, limit ${Number(c.creditLimit).toFixed(2)}`, "amount", "CREDIT_LIMIT");
  }
}

/**
 * The day the money was entered is closed, so it stays as it is. The wrong payment and its mirror are parked on a
 * revision record (out of the bill, like an edited bill's old lines — sale-post.ts), and the right payment goes on the bill.
 */
async function adjustToday(tx: Tx, session: Session, d: typeof s.documents.$inferSelect, p: typeof s.payments.$inferSelect, to: { paymentMethodId: number; accountId: number | null; amount: Decimal; referenceNo: string | null; reason: string }) {
  const bid = session.business!.id, now = new Date();
  await assertOpenPeriod(tx, bid, now);
  const [rev] = await tx.insert(s.documents).values({
    publicId: ulid(), businessId: bid, locationId: d.locationId, contactId: d.contactId, type: d.type === "purchase" ? "purchase_revision" : "sale_revision", status: "superseded", parentId: d.id,
    docDate: d.docDate, createdBy: session.user.id, meta: { revisionOf: d.id, docNo: d.docNo, paymentCorrected: p.id },
  }).returning({ id: s.documents.id });
  await tx.update(s.paymentAllocations).set({ documentId: rev!.id }).where(and(eq(s.paymentAllocations.paymentId, p.id), eq(s.paymentAllocations.documentId, d.id)));
  // the job / order the money was taken for follows the right payment, so its advance is not counted twice
  if (p.refType) await tx.update(s.payments).set({ refType: null, refId: null, updatedAt: now }).where(eq(s.payments.id, p.id));
  const base = { businessId: bid, locationId: p.locationId, contactId: p.contactId, paidAt: now, cashRegisterId: null, purpose: p.purpose, ledgerKey: p.ledgerKey, createdBy: session.user.id };
  const why = `Payment corrected — ${d.docNo ?? `#${d.id}`}: ${to.reason}`.slice(0, 300);
  const [back] = await tx.insert(s.payments).values({ ...base, direction: p.direction === "in" ? "out" : "in", isRefund: true, refundOfPaymentId: p.id, paymentMethodId: p.paymentMethodId, accountId: p.accountId, amount: p.amount, referenceNo: p.referenceNo, note: why }).returning({ id: s.payments.id });
  const [right] = await tx.insert(s.payments).values({ ...base, direction: p.direction, paymentMethodId: to.paymentMethodId, accountId: to.accountId, amount: to.amount.toFixed(4), referenceNo: to.referenceNo, laneId: p.laneId, tripId: p.tripId, refType: p.refType, refId: p.refId, note: why }).returning({ id: s.payments.id });
  await tx.insert(s.paymentAllocations).values([{ paymentId: back!.id, documentId: rev!.id, amount: p.amount }, { paymentId: right!.id, documentId: d.id, amount: to.amount.toFixed(4) }]);
  await retagWallet(tx, d.id, p.id, right!.id, to.amount);
  return right!.id;
}

/** A bill paid from the wallet remembers which payments it used (customer-balance.ts tagWalletUse): follow the correction. */
async function retagWallet(tx: Tx, documentId: number, from: number, to: number, amount: Decimal) {
  await tx.execute(sql`update documents set meta = jsonb_set(meta, '{walletPaid}', (select jsonb_agg(case when (e->>'paymentId')::bigint = ${from}::bigint then e || jsonb_build_object('paymentId', ${to}::bigint, 'amount', ${amount.toFixed(2)}::text) else e end) from jsonb_array_elements(meta->'walletPaid') e))
    where id = ${documentId} and jsonb_array_length(coalesce(meta->'walletPaid', '[]'::jsonb)) > 0`);
}

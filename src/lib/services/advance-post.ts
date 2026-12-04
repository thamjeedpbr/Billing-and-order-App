import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import type { Session } from "@/lib/auth/session";
import { logEvent } from "@/lib/db/log";
import { getDb } from "@/lib/db/client";
import { computeLine, computeTotals, insertDocument, taxContextFor } from "./documents";
import { serviceProduct } from "./shop-common";
import { zatcaPhase2On, zatcaSignTx } from "./zatca";
import type { Tx } from "./stock";

/**
 * docs/36 Phase B2 — advance tax invoice (ZATCA 386). In Saudi Arabia VAT is due when an advance is received, so once
 * ZATCA Phase 2 is on every new advance — money taken from a customer ahead of a bill (wallet top-up, money received
 * beyond the bills, a repair / rental advance, an order deposit, an online payment kept as an advance) — gets one:
 * a `documents.type = 'advance'` (`ADV-`), one line "Advance payment" at the amount received in the VAT category picked,
 * signed into the chain in the same transaction. It is not a sale: reports and the customer's balance keep reading the
 * payments, as before. Each payment points at it (`payments.advance_doc_id`); a bill that later uses that money
 * deducts it (zatca.ts prepayment lines). Giving the money back makes a credit note against it (`refundAdvanceTx`).
 * Not for: security deposits (purpose `deposit`), money moved into the wallet from a return or a rental deposit.
 */

/**
 * VAT categories an advance can be taken in (the receive screens' picker): Saudi VAT has one standard rate, 15 %, and
 * 0 % (zero-rated / exempt / out of scope) — other rates (a GST preset left in the company) are not offered. 15 % first.
 */
export async function advanceTaxCategories(tx: Tx, businessId: number) {
  const rows = await tx.select({ id: s.taxCategories.id, name: s.taxCategories.name, rate: s.taxCategories.nominalRate }).from(s.taxCategories)
    .where(and(eq(s.taxCategories.businessId, businessId), eq(s.taxCategories.isActive, true), isNull(s.taxCategories.deletedAt)));
  return rows.map((r) => ({ id: r.id, name: r.name, rate: Number(r.rate ?? 0) })).filter((r) => r.rate === 15 || r.rate === 0)
    .sort((a, b) => b.rate - a.rate || a.id - b.id);
}

/** The receive screens' VAT picker: the categories, or null when advances get no invoice here (Phase 2 off). */
export async function advanceVatOptions(session: Session): Promise<Array<{ id: number; name: string; rate: number }> | null> {
  if (!advanceInvoicesOn(session.business)) return null;
  return advanceTaxCategories((await getDb()) as unknown as Tx, session.business!.id);
}

/** Whether new advances get an advance tax invoice in this business (ZATCA Phase 2 on). */
export const advanceInvoicesOn = (business: Session["business"]) => zatcaPhase2On(business);

/**
 * Make (and sign) the advance invoice for `paymentIds` — money in from one customer, not yet set against a bill.
 * The invoice is for what of them is not yet set against a bill (amount − opening − allocations to bills; money on an
 * open sales order counts — it is that order's deposit). Payments that already have one, are
 * refunds or deposits are left out. Returns null when Phase 2 is off or nothing is left to invoice.
 */
export async function issueAdvanceInvoiceTx(tx: Tx, session: Session, o: { paymentIds: number[]; taxCategoryId?: number | null; what?: string | null }) {
  if (!advanceInvoicesOn(session.business) || !o.paymentIds.length) return null;
  const bid = session.business!.id;
  const pays = await tx.execute<{ id: number; contact_id: number | null; location_id: number | null; paid_at: string; free: string }>(sql`
    select p.id::int, p.contact_id::int, p.location_id::int, p.paid_at::text,
      -- money set against a sales order is still an advance (an order's deposit); against a bill it is not
      (p.amount - p.opening_amount - coalesce((select sum(a.amount) from payment_allocations a join documents x on x.id = a.document_id
                                                 where a.payment_id = p.id and x.type <> 'sales_order'), 0))::text as free
      from payments p
     where p.business_id = ${bid} and p.id in ${o.paymentIds} and p.deleted_at is null and p.direction = 'in' and not p.is_refund
       and p.purpose <> 'deposit' and p.advance_doc_id is null and p.contact_id is not null
     order by p.id for update`);
  const used = pays.filter((p) => new Decimal(p.free).gt(0.004));
  if (!used.length) return null;
  if (new Set(used.map((p) => p.contact_id)).size > 1) throw new AppError("An advance invoice is for one customer");
  const total = used.reduce((a, p) => a.plus(p.free), new Decimal(0)).toDecimalPlaces(2);
  const contactId = used[0]!.contact_id!, locationId = used[0]!.location_id ?? session.user.defaultLocationId ?? session.locationIds[0] ?? null;
  const cats = await advanceTaxCategories(tx, bid);
  const taxCategoryId = o.taxCategoryId ?? cats[0]?.id ?? null;
  if (taxCategoryId != null && !cats.some((c) => c.id === taxCategoryId)) throw new AppError("Pick the VAT for the advance", "taxCategoryId");
  const { variationId } = await serviceProduct(tx, bid, "advance");
  const at = new Date(used[used.length - 1]!.paid_at);
  const ctx = await taxContextFor(tx, bid, locationId, contactId);
  const what = o.what?.trim() || null;
  const line = await computeLine(tx, ctx, { variationId, quantity: 1, unitPrice: total.toFixed(2), priceMode: "inclusive", taxCategoryId, description: `Advance payment${what ? ` — ${what}` : ""}` }, 1);
  const totals = computeTotals([line], { discountType: "fixed", discountValue: 0 });
  const doc = await insertDocument(tx, session, { type: "advance", status: "final", docType: "advance",
    header: { locationId, contactId, docDate: at, finalisedAt: at, notes: what, paidTotal: totals.grandTotal, paymentStatus: "paid", meta: { paymentIds: used.map((p) => p.id) } }, lines: [line], totals });
  await tx.update(s.payments).set({ advanceDocId: doc.id }).where(and(eq(s.payments.businessId, bid), inArray(s.payments.id, used.map((p) => p.id))));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "advance", entityId: doc.id, action: "created", changes: { docNo: doc.docNo, total: totals.grandTotal, payments: used.map((p) => p.id) } });
  await zatcaSignTx(tx, bid, doc.id, session.user.id);
  return { id: doc.id, docNo: doc.docNo, total: new Decimal(totals.grandTotal).toFixed(2) };
}

/**
 * What is left of each of a customer's advance invoices, newest first: the money of its payments not yet set against
 * a bill, less credit notes already made against it. Money in the wallet without an advance invoice (taken before
 * Phase 2, or moved in from a return) isn't here.
 */
export async function advancesLeft(tx: Tx, businessId: number, contactId: number) {
  const rows = await tx.execute<{ id: number; doc_no: string | null; left: string }>(sql`
    select a.id::int, a.doc_no,
      (least(a.grand_total, coalesce((select sum(p.amount - p.opening_amount - coalesce((select sum(x.amount) from payment_allocations x join documents xd on xd.id = x.document_id
                                                                  where x.payment_id = p.id and xd.type <> 'sales_order'), 0))
                   from payments p where p.advance_doc_id = a.id and p.deleted_at is null), 0))
       - coalesce((select sum(r.grand_total) from documents r where r.parent_id = a.id and r.type = 'advance' and r.sub_type = 'refund' and r.status = 'final'), 0))::text as left
      from documents a
     where a.business_id = ${businessId} and a.contact_id = ${contactId} and a.type = 'advance' and coalesce(a.sub_type, '') <> 'refund' and a.status = 'final'
     order by a.doc_date desc, a.id desc`);
  return rows.map((r) => ({ id: Number(r.id), docNo: r.doc_no, left: Decimal.max(new Decimal(r.left), 0).toDecimalPlaces(2) })).filter((r) => r.left.gt(0.004));
}

/**
 * Money given back out of a customer's advances (wallet withdrawal): a credit note (381) against each advance invoice
 * that still has money left, newest first, for the part given back — in that invoice's VAT. Whatever of `amount` is not
 * advance-invoiced money needs no note. Returns the notes made. No-op when Phase 2 is off.
 */
export async function refundAdvancesTx(tx: Tx, session: Session, contactId: number, amount: Decimal.Value, why?: string | null) {
  if (!advanceInvoicesOn(session.business)) return [];
  const bid = session.business!.id;
  let rest = new Decimal(amount).toDecimalPlaces(2);
  const made: Array<{ id: number; docNo: string | null; total: string }> = [];
  for (const a of await advancesLeft(tx, bid, contactId)) {
    if (rest.lte(0.004)) break;
    const part = Decimal.min(rest, a.left);
    made.push(await creditAdvanceTx(tx, session, a.id, part, why?.trim() || "Advance given back"));
    rest = rest.minus(part);
  }
  return made;
}

/** One credit note (381, CN- series) against advance invoice `advanceId` for `amount` (VAT inclusive), signed. */
async function creditAdvanceTx(tx: Tx, session: Session, advanceId: number, amount: Decimal, reason: string) {
  const bid = session.business!.id;
  const [adv] = await tx.select().from(s.documents).where(and(eq(s.documents.businessId, bid), eq(s.documents.id, advanceId))).for("update");
  const [line] = await tx.select().from(s.documentLines).where(and(eq(s.documentLines.documentId, advanceId), eq(s.documentLines.lineNo, 1)));
  if (!adv || !line) throw new AppError("Advance invoice not found");
  const ctx = await taxContextFor(tx, bid, adv.locationId, adv.contactId);
  const l = await computeLine(tx, ctx, { variationId: line.variationId, quantity: 1, unitPrice: amount.toFixed(2), priceMode: "inclusive", taxCategoryId: line.taxCategoryId, description: `${line.description ?? "Advance payment"} — given back` }, 1);
  const totals = computeTotals([l], { discountType: "fixed", discountValue: 0 });
  const note = await insertDocument(tx, session, { type: "advance", status: "final", docType: "sale_return",
    header: { subType: "refund", parentId: adv.id, locationId: adv.locationId, contactId: adv.contactId, docDate: new Date(), finalisedAt: new Date(), notes: reason, paidTotal: totals.grandTotal, paymentStatus: "paid", meta: { advanceRefund: true } }, lines: [l], totals });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "advance", entityId: note.id, action: "refunded", changes: { advance: adv.docNo, total: totals.grandTotal, reason } });
  await zatcaSignTx(tx, bid, note.id, session.user.id);
  return { id: note.id, docNo: note.docNo, total: new Decimal(totals.grandTotal).toFixed(2) };
}

/** An open sales order's deposit (payments set against the order, not yet invoiced): its advance tax invoice. */
export async function issueOrderAdvanceTx(tx: Tx, session: Session, orderId: number) {
  if (!advanceInvoicesOn(session.business)) return null;
  const rows = await tx.execute<{ id: number }>(sql`
    select distinct p.id::int from payment_allocations a join payments p on p.id = a.payment_id
     where a.document_id = ${orderId} and p.advance_doc_id is null and p.deleted_at is null and p.direction = 'in' and not p.is_refund`);
  return issueAdvanceInvoiceTx(tx, session, { paymentIds: rows.map((r) => Number(r.id)), what: "order deposit" });
}

/**
 * Payments about to be voided (soft-deleted): the advance money they still hold vanishes, so each advance invoice they
 * belong to gets a credit note for it — capped at what that invoice still holds (its total less earlier credit notes).
 * Call it after the payments' allocations being cancelled are removed and before `deleted_at` is set. No-op when
 * Phase 2 is off or none of them has an advance invoice.
 */
export async function refundVoidedAdvancesTx(tx: Tx, session: Session, paymentIds: number[], why?: string | null) {
  if (!advanceInvoicesOn(session.business) || !paymentIds.length) return [];
  const bid = session.business!.id;
  const rows = await tx.execute<{ advance_id: number; part: string; room: string }>(sql`
    select p.advance_doc_id::int as advance_id,
      sum(p.amount - p.opening_amount - coalesce((select sum(x.amount) from payment_allocations x join documents xd on xd.id = x.document_id
                                                  where x.payment_id = p.id and xd.type <> 'sales_order'), 0))::text as part,
      (min(a.grand_total) - coalesce((select sum(r.grand_total) from documents r where r.parent_id = p.advance_doc_id and r.type = 'advance'
                                        and r.sub_type = 'refund' and r.status = 'final'), 0))::text as room
      from payments p join documents a on a.id = p.advance_doc_id and a.status = 'final'
     where p.business_id = ${bid} and p.id in ${paymentIds} and p.deleted_at is null
     group by p.advance_doc_id`);
  const made: Array<{ id: number; docNo: string | null; total: string }> = [];
  for (const r of rows) {
    const amt = Decimal.min(new Decimal(r.part), new Decimal(r.room)).toDecimalPlaces(2);
    if (amt.lte(0.004)) continue;
    made.push(await creditAdvanceTx(tx, session, Number(r.advance_id), amt, why || "Advance payment cancelled"));
  }
  return made;
}

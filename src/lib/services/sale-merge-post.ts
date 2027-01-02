import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import type { TaxComponentAmt, OtherCharge } from "@/lib/db/schema/documents";
import { refreshPaid } from "./documents";
import type { Tx } from "./stock";
import { freezeMergeBases, syncDocumentCommissions } from "./commissions";
import { logEvent } from "@/lib/db/log";
import { assertOpenPeriod } from "./period-lock";
import { assertNotWithZatca } from "./zatca";

/**
 * Merge billed invoices (modules/sales.md §Merge invoices): several invoices for one customer — typically one per order
 * on the same day — become one. The invoice being viewed is kept (its number, date, payments); the others hand over
 * their lines as they are. Nothing is re-issued: each line keeps its own stock movements and FIFO batch allocations
 * (so COGS, batches and returns stay exact), payments are re-pointed, and each merged invoice is cancelled with
 * `meta.mergedInto` — its number stays in the register, like any cancelled invoice. The same product on two invoices
 * stays two lines; every report sums lines, so that changes nothing.
 *
 * Not a "use server" file: nothing here is callable from the browser; `mergeSales` (sale-merge.ts) wraps it.
 */

type Doc = typeof s.documents.$inferSelect;
export const tzOf = (session: Session) => session.business!.timeZone ?? "Asia/Kolkata";

export function canSee(session: Session, d: { locationId: number | null; createdBy: number }) {
  if (d.locationId != null && !can(session, "location.access_all") && !session.locationIds.includes(d.locationId)) return false;
  return can(session, "sale.view_all") || d.createdBy === session.user.id;
}

/** A bill's returns, credit notes and debit notes (docs/36 Phase B) — any of them keeps it out of a merge. */
export const NOTES_OF_BILL = sql`(${s.documents.type} = 'sale_return' or (${s.documents.type} = 'sale' and ${s.documents.subType} = 'debit'))`;

/** Why an invoice can't be merged (null = it can). Shared by the picker and the server check. */
/** `allowUndelivered`: appending an order to today's running bill — delivery then follows every order on it (setDelivered). */
export function blockReason(d: { status: string; subType?: string | null; isKitchenOrder: boolean; parentId: number | null; deliveryStatus: string | null }, hasReturns: boolean, allowUndelivered = false) {
  if (d.status !== "final") return "Not a billed invoice";
  if (d.subType === "debit") return "A debit note — it stays with the bill it charges more on";
  if (hasReturns) return "Has returns or credit / debit notes — cancel those first";
  // An order / kitchen bill still in flight would be marked delivered (or voided) through the invoice it points at.
  if (!allowUndelivered && (d.isKitchenOrder || d.parentId) && d.deliveryStatus !== "delivered") return "Not delivered yet — mark it delivered first";
  return null;
}

/** Sum tax components of several invoices (same component + rate → one row). */
function mergeTaxBreakup(docs: Doc[]) {
  const by = new Map<string, TaxComponentAmt>();
  for (const d of docs) for (const c of d.taxBreakup ?? []) {
    const k = `${c.component}|${c.rate}`; const cur = by.get(k);
    by.set(k, { component: c.component, rate: c.rate, amount: new Decimal(cur?.amount ?? 0).plus(c.amount).toFixed(4) });
  }
  return [...by.values()];
}

export async function mergeSalesTx(tx: Tx, session: Session, targetId: number, sourceIds: number[], allowOtherDates: boolean, opts: { appendOrder?: boolean } = {}) {
  const bid = session.business!.id; const tz = tzOf(session);
  const ids = [...new Set(sourceIds.filter((x) => x !== targetId))];
  if (!ids.length) throw new AppError("Pick at least one other invoice to merge");
  // Row locks in id order (no deadlock with another merge / payment on the same invoices).
  const locked = await tx.select({ d: s.documents, day: sql<string>`to_char(${s.documents.docDate} at time zone ${tz}, 'YYYY-MM-DD')` }).from(s.documents)
    .where(and(eq(s.documents.businessId, bid), eq(s.documents.type, "sale"), inArray(s.documents.id, [targetId, ...ids]))).orderBy(s.documents.id).for("update");
  const target = locked.find((r) => r.d.id === targetId);
  if (!target || !canSee(session, target.d)) throw new AppError("Invoice not found");
  const sources = ids.map((i) => locked.find((r) => r.d.id === i));
  if (sources.some((r) => !r || !canSee(session, r.d))) throw new AppError("One of the invoices was not found");
  const src = (sources as NonNullable<(typeof sources)[number]>[]).sort((a, b) => a.d.docDate.getTime() - b.d.docDate.getTime() || a.d.id - b.d.id);
  const all = [target, ...src];

  const [contact] = target.d.contactId ? await tx.select({ isDefault: s.contacts.isDefault }).from(s.contacts).where(eq(s.contacts.id, target.d.contactId)) : [];
  if (!contact || contact.isDefault) throw new AppError("A walk-in bill can't be merged — only invoices on a customer's account", undefined, "CONFLICT");
  const retRows = await tx.select({ p: s.documents.parentId }).from(s.documents).where(and(inArray(s.documents.parentId, all.map((r) => r.d.id)), NOTES_OF_BILL, sql`${s.documents.status} <> 'cancelled'`));
  const withReturns = new Set(retRows.map((r) => r.p));
  for (const r of all) {
    const why = blockReason(r.d, withReturns.has(r.d.id), opts.appendOrder);
    if (why) throw new AppError(`${r.d.docNo ?? "This bill"}: ${why}`, undefined, "CONFLICT");
    if (r.d.contactId !== target.d.contactId) throw new AppError(`${r.d.docNo}: a different customer — only one customer's invoices can be merged`, undefined, "CONFLICT");
    if (r.d.locationId !== target.d.locationId) throw new AppError(`${r.d.docNo}: billed at another location`, undefined, "CONFLICT");
    if ((r.d.tripId ?? null) !== (target.d.tripId ?? null)) throw new AppError(`${r.d.docNo}: billed on a different trip`, undefined, "CONFLICT");
  }
  // Every invoice changes in the books: the merged ones are cancelled out of their own dates, the kept one grows on its
  // date. None may sit in a locked period, and none may be one an e-invoice authority already has (ZATCA, IRN, UAE ASP).
  for (const r of all) {
    await assertOpenPeriod(tx, bid, r.d.docDate);
    await assertNotWithZatca(tx, r.d.id);
  }
  const otherDays = src.filter((r) => r.day !== target.day);
  if (otherDays.length && !allowOtherDates) throw new AppError(`${otherDays.map((r) => r.d.docNo).join(", ")} ${otherDays.length > 1 ? "are" : "is"} from another day — confirm to merge anyway`, "allowOtherDates", "CONFLICT");

  // 1. Lines (with their stock movements) move over as they are, numbered after the kept invoice's own lines.
  const [mx] = await tx.select({ n: sql<number>`coalesce(max(${s.documentLines.lineNo}), 0)` }).from(s.documentLines).where(eq(s.documentLines.documentId, targetId));
  let next = Number(mx?.n ?? 0);
  for (const r of src) {
    // its commission stays with whoever made it: what it earns on is frozen before the lines leave
    await freezeMergeBases(tx, bid, r.d.id);
    const lines = await tx.select({ id: s.documentLines.id }).from(s.documentLines).where(eq(s.documentLines.documentId, r.d.id)).orderBy(s.documentLines.lineNo);
    for (const l of lines) await tx.update(s.documentLines).set({ documentId: targetId, lineNo: ++next }).where(eq(s.documentLines.id, l.id));
    // Their stock movements stay filed under this invoice (the ledger is append-only); stock history shows the number
    // the goods left on, and reverseDocumentStock finds them through the line when the merged invoice is cancelled / edited.
    // 2. Payments: the allocation moves; one payment that paid two of these invoices becomes one allocation.
    await tx.execute(sql`insert into payment_allocations (payment_id, document_id, amount)
      select payment_id, ${targetId}, amount from payment_allocations where document_id = ${r.d.id}
      on conflict (payment_id, document_id) do update set amount = payment_allocations.amount + excluded.amount`);
    await tx.delete(s.paymentAllocations).where(eq(s.paymentAllocations.documentId, r.d.id));
    // 3. The order billed on this invoice, and what was made for it (make-when-sold.ts), now point at the merged one (order detail, cancel, delivery follow it).
    await tx.update(s.documents).set({ parentId: targetId, updatedAt: new Date() }).where(and(eq(s.documents.businessId, bid), inArray(s.documents.type, ["sales_order", "production"]), eq(s.documents.parentId, r.d.id)));
    // 4. Cancelled, number kept, totals kept for the record; reports only read final invoices.
    await tx.update(s.documents).set({
      status: "cancelled", cancelledAt: new Date(), cancelledReason: `Merged into ${target.d.docNo}`, paidTotal: "0", paymentStatus: "due", updatedAt: new Date(),
      meta: sql`${s.documents.meta} || ${JSON.stringify({ mergedInto: { id: targetId, docNo: target.d.docNo } })}::jsonb`,
    }).where(eq(s.documents.id, r.d.id));
  }

  // 5. Header totals: the plain sum, so the merged total is exactly what the customer was billed (no re-rounding).
  const sum = (f: (d: Doc) => string) => all.reduce((a, r) => a.plus(f(r.d)), new Decimal(0)).toFixed(4);
  const discount = new Decimal(sum((d) => d.discountAmount));
  const discountedOthers = src.some((r) => new Decimal(r.d.discountAmount).gt(0));
  const otherCharges: OtherCharge[] = all.flatMap((r) => r.d.otherCharges ?? []);
  const notes = all.map((r) => r.d.notes?.trim()).filter(Boolean).join("\n") || null;
  const prevMerged = ((target.d.meta as { mergedFrom?: unknown[] } | null)?.mergedFrom ?? []) as unknown[];
  await tx.update(s.documents).set({
    subtotal: sum((d) => d.subtotal), taxAmount: sum((d) => d.taxAmount), taxBreakup: mergeTaxBreakup(all.map((r) => r.d)),
    discountAmount: discount.toFixed(4),
    // Several header discounts can only be carried as their amount.
    ...(discountedOthers ? { discountType: "fixed", discountValue: discount.toFixed(4) } : {}),
    chargesTax: sum((d) => d.chargesTax), chargesTaxRate: all.map((r) => r.d.chargesTaxRate).find((x) => Number(x) > 0) ?? "0",
    shippingCharges: sum((d) => d.shippingCharges), deliveryCharge: sum((d) => d.deliveryCharge), packingCharge: sum((d) => d.packingCharge),
    otherCharges, roundOff: sum((d) => d.roundOff), grandTotal: sum((d) => d.grandTotal), notes, updatedAt: new Date(),
    // a running bill is handed over only when every order on it is (setDelivered re-marks it)
    ...(src.some((r) => r.d.deliveryStatus !== "delivered") && target.d.deliveryStatus === "delivered" ? { deliveryStatus: null, deliveredAt: null } : {}),
    meta: sql`${s.documents.meta} || ${JSON.stringify({ mergedFrom: [...prevMerged, ...src.map((r) => ({ id: r.d.id, docNo: r.d.docNo, docDate: r.d.docDate.toISOString(), grandTotal: r.d.grandTotal }))], mergedAt: new Date().toISOString() })}::jsonb`,
  }).where(eq(s.documents.id, targetId));
  await refreshPaid(tx, targetId);
  for (const id of [targetId, ...src.map((r) => r.d.id)]) await syncDocumentCommissions(tx, session, id);

  const [after] = await tx.select({ grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal }).from(s.documents).where(eq(s.documents.id, targetId));
  await logEvent(tx, [
    { businessId: bid, userId: session.user.id, entity: "sale", entityId: targetId, action: "merged", changes: { docNo: target.d.docNo, from: src.map((r) => r.d.docNo), before: target.d.grandTotal, after: after?.grandTotal, otherDays: otherDays.map((r) => r.d.docNo) } },
    ...src.map((r) => ({ businessId: bid, userId: session.user.id, entity: "sale", entityId: r.d.id, action: "merged_into", changes: { docNo: r.d.docNo, into: target.d.docNo, grandTotal: r.d.grandTotal } })),
  ]);
  return { id: targetId, docNo: target.d.docNo, merged: src.length, grandTotal: after?.grandTotal ?? "0", due: Decimal.max(new Decimal(after?.grandTotal ?? 0).minus(after?.paidTotal ?? 0), 0).toFixed(2), sourceIds: src.map((r) => r.d.id) };
}

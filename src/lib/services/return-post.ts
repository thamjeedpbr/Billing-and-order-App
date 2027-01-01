import "server-only";
import { takenBackQty } from "./repair-claims";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { atLocalDate } from "@/lib/dates";
import { syncDocumentCommissions } from "./commissions";
import { applyReturnCredit, computeTotals, insertDocument, refreshPaid, taxDiscountFactor, type ComputedLine } from "./documents";
import { issueStock, returnStock, reverseDocumentStock, stockTargetsFor, type Tx } from "./stock";
import { duplicateSerials, normaliseSerial, serialsField } from "@/lib/serials";
import { paymentMethodsFor, voidDocumentPayments } from "./sale-post";
import { openRegisterFor } from "./register";
import { assertOpenPeriod } from "./period-lock";
import { logEvent } from "@/lib/db/log";
import { assertNotWithZatca, assertZatcaReady, zatcaPhase2On, zatcaSignTx } from "./zatca";
import { queueAspTx } from "./asp";
import { assertAccountsMine } from "@/lib/auth/locations";
import { assertRefundCap } from "./refund-cap";
import { returnValue } from "@/lib/return-value";
import { returnPointsTx } from "./loyalty-pay";

/**
 * Credit notes (sale_return) and debit notes (purchase_return) against their invoice / purchase: create and cancel.
 * Not a "use server" file — sales.ts / purchases.ts / returns.ts wrap these in actions.
 */
const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());
const inMyLocations = (session: Session, locationId: number | null) => locationId == null || can(session, "location.access_all") || session.locationIds.includes(locationId);
function canSeeSale(session: Session, d: { locationId: number | null; createdBy: number; status: string }) {
  return inMyLocations(session, d.locationId) && (d.status === "draft" || can(session, "sale.view_all") || d.createdBy === session.user.id);
}


/** Settings › Business › "Require serial when selling tracked products" (default on) also asks which units come back. */
const requireSerial = (session: Session) => ((session.business!.settings as Record<string, unknown> | null)?.pos as Record<string, unknown> | undefined)?.require_serial === true;

/**
 * The serials named on a return line (docs/25 M0 polish): no repeats, one per unit, and each one of THIS line's units
 * (`col` = sale_line_id: sold on the invoice line and not back yet; purchase_line_id: received on it and still in
 * stock). With none named, a line whose units carry serials is refused while serials are required.
 */
async function checkReturnSerials(tx: Tx, session: Session, o: { lineNo: number; lineId: number; qty: Decimal; serials?: string[]; kind: "sale" | "purchase" }) {
  const bid = session.business!.id;
  const units = o.kind === "sale"
    ? await tx.execute<{ n: string; n2: string | null }>(sql`select serial_number n, serial_2 n2 from product_serials where business_id = ${bid} and status = 'sold' and sale_line_id = ${o.lineId}`)
    : await tx.execute<{ n: string; n2: string | null }>(sql`select serial_number n, serial_2 n2 from product_serials where business_id = ${bid} and status = 'in_stock' and purchase_line_id = ${o.lineId}`);
  const list = (o.serials ?? []).map(normaliseSerial).filter(Boolean);
  if (!list.length) {
    if (units.length && requireSerial(session)) throw new AppError(`Line ${o.lineNo}: pick which unit${o.qty.gt(1) ? "s" : ""} ${o.kind === "sale" ? "come back" : "go back"} (IMEI / serial)`);
    return undefined;
  }
  const dup = duplicateSerials(list);
  if (dup.length) throw new AppError(`Line ${o.lineNo}: ${dup[0]} is entered twice`);
  if (!o.qty.eq(list.length)) throw new AppError(`Line ${o.lineNo}: quantity ${o.qty.toString()} but ${list.length} serial number${list.length === 1 ? "" : "s"} — they must match`);
  const out: string[] = [];
  for (const n of list) {
    const hit = units.find((u) => u.n === n || u.n2 === n);
    if (!hit) throw new AppError(o.kind === "sale" ? `Line ${o.lineNo}: ${n} was not sold on this line, or is already back` : `Line ${o.lineNo}: ${n} did not come in on this line, or is no longer in stock`);
    out.push(hit.n);
  }
  return out;
}

export const saleReturnSchema = z.object({ saleId: z.coerce.number().int(), docDate: z.string().min(1), notes: z.string().trim().nullable().default(null), refundNow: z.boolean().default(false), paymentMethodId: optInt, accountId: optInt,
    /** kept by the shop (used phone buyer return): the credit note is worth this much less, so it stays income on the sale */
    restockingFee: z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(0, "Cannot be negative")).default(0),
    lines: z.array(z.object({ lineId: z.coerce.number().int(), quantity: z.coerce.number().min(0), resalable: z.boolean().default(true), note: z.string().trim().nullable().default(null), serials: serialsField })) });
/** Credit note against a final invoice: items back into the batches they were sold from (resalable ones), optional refund. */
export async function createSaleReturnTx(tx: Tx, session: Session, input: z.infer<typeof saleReturnSchema>) {
  const bid = session.business!.id;
  // Row locks: two returns (or a return racing a cancel) must not both pass the returnable-quantity check.
  const [sale] = await tx.select().from(s.documents).where(and(eq(s.documents.id, input.saleId), eq(s.documents.businessId, bid), eq(s.documents.type, "sale"), eq(s.documents.status, "final"))).for("update");
  if (!sale || !canSeeSale(session, sale)) throw new AppError("Invoice not found");
  if (sale.subType === "debit") throw new AppError("A debit note has no items to return — lower the price on the bill instead");
  const lines = await tx.select().from(s.documentLines).where(eq(s.documentLines.documentId, sale.id)).for("update");
  const targets = await stockTargetsFor(tx, bid, lines.map((l) => l.variationId)); // own stock, the raw product's, or none
  const at = atLocalDate(input.docDate, session.business!.timeZone);
  // parts a repair took back from the customer are already in stock: they can't come back a second time
  const taken = await takenBackQty(tx, bid, lines.map((l) => l.id));
  const computed: ComputedLine[] = []; const ops: Array<{ line: typeof lines[number]; qty: Decimal; resalable: boolean; serials?: string[] }> = []; let n = 1;
  for (const inp of input.lines) {
    const l = lines.find((x) => x.id === inp.lineId); const qty = new Decimal(inp.quantity); if (!l || qty.lte(0)) continue;
    const returnable = new Decimal(l.quantity).minus(l.quantityReturned).minus(taken.get(l.id) ?? 0); if (qty.gt(returnable)) throw new AppError(`Line ${l.lineNo}: only ${returnable} can be returned`);
    computed.push({ lineNo: n++, variationId: l.variationId, description: null, note: inp.note, unitId: l.unitId, quantity: qty.toString(), unitPriceBeforeDiscount: l.unitPriceBeforeDiscount, lineDiscountType: l.lineDiscountType as "fixed" | "percentage" | null, lineDiscountValue: l.lineDiscountValue, unitPriceExc: l.unitPriceExc, taxCategoryId: l.taxCategoryId, taxRate: l.taxRate, unitTax: l.unitTax,
      taxBreakup: l.taxBreakup.map((c) => ({ ...c, amount: new Decimal(c.amount).div(l.quantity).mul(qty).toDecimalPlaces(4).toString() })), unitPriceInc: l.unitPriceInc, lineTotal: qty.mul(l.unitPriceInc).toDecimalPlaces(4).toString(), lineTax: qty.mul(l.unitTax).toDecimalPlaces(4).toString(), lineExc: qty.mul(l.unitPriceExc).toDecimalPlaces(4).toString(), lotNumber: l.lotNumber, mfgDate: l.mfgDate, expiryDate: l.expiryDate, sellPriceInc: null });
    ops.push({ line: l, qty, resalable: inp.resalable, serials: await checkReturnSerials(tx, session, { lineNo: l.lineNo, lineId: l.id, qty, serials: inp.serials, kind: "sale" }) });
  }
  if (!computed.length) throw new AppError("Enter a quantity on at least one line");
  // proportional share of the invoice-level discount — the same sum the return form shows (lib/return-value.ts)
  const { gross, billShare } = returnValue(sale, computed.map((l) => ({ qty: l.quantity, unitPriceInc: l.unitPriceInc })));
  // a restocking fee is a smaller credit (taken like a discount on the note, tax included): the shop keeps it as sales income
  const fee = new Decimal(input.restockingFee).toDecimalPlaces(2);
  if (fee.gt(gross.minus(billShare).plus(0.005))) throw new AppError(`The restocking fee can't be more than the return value (${gross.minus(billShare).toFixed(2)})`, "restockingFee");
  // a ZATCA credit note can only carry VAT on what is refunded (ZATCA recomputes VAT from the taxable amount): a return
  // of a bill from before the bill discount lowered its VAT (2026-10-14) takes the discount off its VAT too, so the books
  // and the signed note agree
  const totals = computeTotals(computed, { discountType: "fixed", discountValue: billShare.plus(fee).toString(), discountReducesTax: fee.gt(0) || zatcaPhase2On(session.business) || taxDiscountFactor(sale, lines).lt(0.99995) });
  const ret = await insertDocument(tx, session, { type: "sale_return", status: "final", docType: "sale_return", header: { locationId: sale.locationId, contactId: sale.contactId, parentId: sale.id, docDate: at, notes: input.notes, finalisedAt: at, ...(fee.gt(0) ? { meta: { restockingFee: fee.toFixed(2) } } : {}) }, lines: computed, totals });
  for (const [i, op] of ops.entries()) {
    await tx.update(s.documentLines).set({ sourceLineId: op.line.id }).where(eq(s.documentLines.id, ret.lineIds[i]!));
    await tx.update(s.documentLines).set({ quantityReturned: sql`${s.documentLines.quantityReturned} + ${op.qty.toString()}` }).where(eq(s.documentLines.id, op.line.id));
    // Only stock-managed products move stock (docs/06 §4). Non-resalable units are scrap: they never come back on hand.
    // Where the sale really took the stock from (its movements), not where the item points today: a variant can since
    // have switched between its own and the main item's stock, or been removed (products.md §Variants).
    const [orig] = await tx.execute<{ variation_id: number; product_id: number; q: string }>(sql`
      select variation_id, product_id, -sum(quantity) as q from stock_movements where document_line_id = ${op.line.id}
      group by variation_id, product_id having sum(quantity) < 0 order by -sum(quantity) desc limit 1`);
    const target = orig && new Decimal(op.line.quantity).gt(0)
      ? { variationId: Number(orig.variation_id), productId: Number(orig.product_id), factor: new Decimal(orig.q).div(op.line.quantity) }
      : targets.get(op.line.variationId);
    if (op.serials?.length && !op.resalable) {
      // a damaged unit came back but not into stock: the serial is written off (it can be received again later)
      await tx.update(s.documentLines).set({ serialNumbers: op.serials }).where(eq(s.documentLines.id, ret.lineIds[i]!));
      await tx.execute(sql`with u as (update product_serials set status = 'scrapped', updated_at = now() where business_id = ${bid} and serial_number in ${op.serials} and status = 'sold' returning id, location_id)
        insert into product_serial_events (business_id, serial_id, event, document_id, document_line_id, from_status, to_status, location_id, note, user_id, at)
        select ${bid}, id, 'returned_damaged', ${ret.id}, ${ret.lineIds[i]!}, 'sold', 'scrapped', location_id, 'Returned damaged — not back in stock', ${session.user.id}, ${at.toISOString()} from u`);
    }
    if (!target || !op.resalable) continue;
    // back into the batches they were sold from, last consumed first (stock.ts returnStock)
    const fallback = (await tx.execute<{ c: string | null }>(sql`select coalesce((select unit_cost from stock_movements where document_line_id = ${op.line.id} and type = 'sale' order by id limit 1), (select purchase_price_exc from variations where id = ${target.variationId})) as c`))[0]?.c ?? "0";
    await returnStock(tx, { businessId: bid, locationId: sale.locationId!, variationId: target.variationId, productId: target.productId, soldLineId: op.line.id, qty: op.qty.mul(target.factor).toDecimalPlaces(4).toString(), fallbackCost: fallback, documentId: ret.id, documentLineId: ret.lineIds[i]!, movedAt: at, createdBy: session.user.id, serials: op.serials });
    if (op.serials?.length) await tx.update(s.documentLines).set({ serialNumbers: op.serials.map(normaliseSerial) }).where(eq(s.documentLines.id, ret.lineIds[i]!));
  }
  // A walk-in has no account to hold credit (as on cancelling a walk-in bill): whatever the note is worth beyond what is
  // still owed on the bill must be handed back now, or the credit would sit on the shared walk-in for any later customer.
  if (!input.refundNow) {
    const [c] = sale.contactId ? await tx.select({ isDefault: s.contacts.isDefault }).from(s.contacts).where(eq(s.contacts.id, sale.contactId)) : [];
    const due = Decimal.max(new Decimal(sale.grandTotal).minus(sale.paidTotal), 0);
    if ((!c || c.isDefault) && new Decimal(totals.grandTotal).gt(due.plus(0.005)))
      throw new AppError(`A walk-in customer has no account to keep credit — tick "Refund now" and hand the money back${due.gt(0.005) ? ` (only ${due.toFixed(2)} can come off what is still owed)` : ""}`, "refundNow");
  }
  if (input.refundNow) {
    if (!input.paymentMethodId) throw new AppError("Pick how the refund was given", "paymentMethodId");
    if (!can(session, "sale.return.refund_cash")) throw new AppError("You need permission: sale.return.refund_cash");
    const [rm] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: input.paymentMethodId, accountId: input.accountId, amount: 1, referenceNo: null, tendered: null }], { locationId: sale.locationId });
    if (rm?.kind === "credit") throw new AppError("Pick how the refund was given", "paymentMethodId");
    // Money can only go back if it came in: received on the invoice, less refunds already given on earlier returns.
    const money = await tx.execute<{ received: string; refunded: string }>(sql`select
      coalesce((select sum(amount) from payment_allocations where document_id = ${sale.id}), 0) as received,
      coalesce((select sum(pa.amount) from payment_allocations pa join documents r on r.id = pa.document_id where r.parent_id = ${sale.id} and r.type = 'sale_return' and r.status = 'final' and r.id <> ${ret.id}), 0) as refunded`);
    const refundable = Decimal.max(new Decimal(money[0]?.received ?? 0).minus(money[0]?.refunded ?? 0), 0);
    if (new Decimal(totals.grandTotal).gt(refundable.plus(0.005))) throw new AppError(`Only ${refundable.toFixed(2)} was received on this invoice — untick "refund now"; the rest is credited to the customer's account`, "refundNow");
    // what was paid with points goes back as points, in proportion; the rest is the money handed back now
    const asPoints = await returnPointsTx(tx, session, { sale, noteId: ret.id, noteNo: ret.docNo, amount: totals.grandTotal, at });
    const cash = new Decimal(totals.grandTotal).minus(asPoints);
    assertRefundCap(session, cash);
    // cash handed back leaves the cashier's drawer: the refund belongs to the open register (day-close variance)
    const reg = await openRegisterFor(tx, session.user.id);
    await assertAccountsMine(tx, session, [input.accountId]);
    if (cash.gt(0.004)) {
      const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: sale.locationId, contactId: sale.contactId, direction: "out", paymentMethodId: input.paymentMethodId, accountId: input.accountId ?? rm?.defaultAccountId ?? null, cashRegisterId: reg?.id ?? null, amount: cash.toFixed(4), paidAt: at, isRefund: true, note: `Refund ${ret.docNo}`, createdBy: session.user.id }).returning({ id: s.payments.id });
      await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: ret.id, amount: cash.toFixed(4) });
    }
  } else await returnPointsTx(tx, session, { sale, noteId: ret.id, noteNo: ret.docNo, amount: totals.grandTotal, afterDue: true, at });
  // The credit note clears what is still owed on the invoice; the rest is the customer's open credit.
  await applyReturnCredit(tx, ret.id, sale.id);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "sale_return", entityId: ret.id, action: "created", changes: { sale: sale.id, total: totals.grandTotal } });
  await syncDocumentCommissions(tx, session, sale.id); // a return lowers the commission on the bill
  // Saudi Arabia, ZATCA Phase 2: the credit note is signed into the chain now and reported / cleared by a job
  if (zatcaPhase2On(session.business)) { await assertZatcaReady(tx, bid, ret.id); await zatcaSignTx(tx, bid, ret.id, session.user.id); }
  await queueAspTx(tx, session.business, ret.id); // UAE: the credit note to the ASP too
  return { id: ret.id, docNo: ret.docNo };
}

export const purchaseReturnSchema = z.object({
  purchaseId: z.coerce.number().int(), docDate: z.string().min(1), referenceNo: z.string().trim().nullable().default(null), notes: z.string().trim().nullable().default(null),
  lines: z.array(z.object({ lineId: z.coerce.number().int(), quantity: z.coerce.number().min(0), note: z.string().trim().nullable().default(null), serials: serialsField })),
  refundNow: z.boolean().default(false), paymentMethodId: optInt, accountId: optInt,
});
/** Debit note against a received purchase: items out of the batches they came in on, optional refund received. */
export async function createPurchaseReturnTx(tx: Tx, session: Session, input: z.infer<typeof purchaseReturnSchema>) {
  const bid = session.business!.id;
  const doc = (await tx.select().from(s.documents).where(and(eq(s.documents.id, input.purchaseId), eq(s.documents.businessId, bid), eq(s.documents.type, "purchase"))).for("update"))[0];
  if (!doc || !inMyLocations(session, doc.locationId)) throw new AppError("Purchase not found");
  if (doc.status !== "received" && doc.status !== "partially_received") throw new AppError("Only received purchases can be returned");
  // how the refund comes back is checked before anything moves
  if (input.refundNow && !input.paymentMethodId) throw new AppError("Pick how the refund was received", "paymentMethodId");
  const [rm] = input.refundNow ? await paymentMethodsFor(tx, bid, [{ paymentMethodId: input.paymentMethodId!, accountId: input.accountId, amount: 1, referenceNo: null, tendered: null }], { locationId: doc.locationId }) : [];
  if (rm?.kind === "credit") throw new AppError("'Credit' is not money — pick how the refund was received", "paymentMethodId");
  const lines = await tx.select().from(s.documentLines).where(eq(s.documentLines.documentId, doc.id));
  const at = atLocalDate(input.docDate, session.business!.timeZone);
  const computed: ComputedLine[] = []; const stockOps: Array<{ line: typeof lines[number]; qty: Decimal; serials?: string[] }> = [];
  let n = 1;
  for (const inp of input.lines) {
    const l = lines.find((x) => x.id === inp.lineId); const qty = new Decimal(inp.quantity);
    if (!l || qty.lte(0)) continue;
    const returnable = new Decimal(l.quantityReceived ?? 0).minus(l.quantityReturned);
    if (qty.gt(returnable)) throw new AppError(`Line ${l.lineNo}: only ${returnable} can be returned`);
    computed.push({ lineNo: n++, variationId: l.variationId, description: null, note: inp.note, unitId: l.unitId, quantity: qty.toString(), unitPriceBeforeDiscount: l.unitPriceBeforeDiscount, lineDiscountType: l.lineDiscountType as "fixed" | "percentage" | null, lineDiscountValue: l.lineDiscountValue,
      unitPriceExc: l.unitPriceExc, taxCategoryId: l.taxCategoryId, taxRate: l.taxRate, unitTax: l.unitTax, taxBreakup: l.taxBreakup.map((c) => ({ ...c, amount: new Decimal(c.amount).div(l.quantity).mul(qty).toDecimalPlaces(4).toString() })),
      unitPriceInc: l.unitPriceInc, lineTotal: qty.mul(l.unitPriceInc).toDecimalPlaces(4).toString(), lineTax: qty.mul(l.unitTax).toDecimalPlaces(4).toString(), lineExc: qty.mul(l.unitPriceExc).toDecimalPlaces(4).toString(),
      lotNumber: l.lotNumber, mfgDate: l.mfgDate, expiryDate: l.expiryDate, sellPriceInc: null });
    stockOps.push({ line: l, qty, serials: await checkReturnSerials(tx, session, { lineNo: l.lineNo, lineId: l.id, qty, serials: inp.serials, kind: "purchase" }) });
  }
  if (!computed.length) throw new AppError("Enter a quantity on at least one line");
  // proportional share of the bill-level discount, as on a sales return (lib/return-value.ts, also on the return form)
  const { billShare } = returnValue(doc, computed.map((l) => ({ qty: l.quantity, unitPriceInc: l.unitPriceInc })));
  const totals = computeTotals(computed, { discountType: "fixed", discountValue: billShare.toString(), discountReducesTax: taxDiscountFactor(doc, lines).lt(0.99995) });
  const ret = await insertDocument(tx, session, { type: "purchase_return", status: "final", docType: "purchase_return", header: { locationId: doc.locationId, contactId: doc.contactId, parentId: doc.id, docDate: at, referenceNo: input.referenceNo, notes: input.notes, finalisedAt: at }, lines: computed, totals });
  // a non-stock line (custom / service item) was billed but never entered stock (receivePurchaseTx): nothing to take out
  const managed = new Set((await tx.select({ id: s.products.id }).from(s.products)
    .where(and(inArray(s.products.id, [...new Set(stockOps.map((o) => o.line.productId))]), eq(s.products.manageStock, true)))).map((p) => p.id));
  for (const [i, op] of stockOps.entries()) {
    if (!managed.has(op.line.productId)) {
      await tx.update(s.documentLines).set({ sourceLineId: op.line.id }).where(eq(s.documentLines.id, ret.lineIds[i]!));
      await tx.update(s.documentLines).set({ quantityReturned: sql`${s.documentLines.quantityReturned} + ${op.qty.toString()}` }).where(eq(s.documentLines.id, op.line.id));
      continue;
    }
    // A line received in parts has one layer per receipt — the return may draw on all of them.
    const layers = await tx.select({ id: s.stockLayers.id }).from(s.stockLayers).where(and(eq(s.stockLayers.sourceLineId, op.line.id), eq(s.stockLayers.businessId, bid))).orderBy(s.stockLayers.id);
    // a stock line whose batches are gone (never a plain FIFO pick from other purchases' batches)
    if (!layers.length) throw new AppError(`Line ${op.line.lineNo}: no batch from this purchase is left to return`, undefined, "STOCK");
    const layer = layers.length === 1 ? layers[0] : undefined;
    await tx.update(s.documentLines).set({ sourceLineId: op.line.id, layerId: layer?.id ?? null }).where(eq(s.documentLines.id, ret.lineIds[i]!));
    await issueStock(tx, { businessId: bid, locationId: doc.locationId!, variationId: op.line.variationId, productId: op.line.productId, type: "purchase_return", qty: op.qty.toString(), layerIds: layers.map((l) => l.id), documentId: ret.id, documentLineId: ret.lineIds[i]!, movedAt: at, createdBy: session.user.id, serials: op.serials });
    if (op.serials?.length) await tx.update(s.documentLines).set({ serialNumbers: op.serials.map(normaliseSerial) }).where(eq(s.documentLines.id, ret.lineIds[i]!));
    await tx.update(s.documentLines).set({ quantityReturned: sql`${s.documentLines.quantityReturned} + ${op.qty.toString()}` }).where(eq(s.documentLines.id, op.line.id));
  }
  if (input.refundNow) {
    const money = await tx.execute<{ paid: string; refunded: string }>(sql`select
      coalesce((select sum(amount) from payment_allocations where document_id = ${doc.id}), 0) as paid,
      coalesce((select sum(pa.amount) from payment_allocations pa join documents r on r.id = pa.document_id where r.parent_id = ${doc.id} and r.type = 'purchase_return' and r.status = 'final' and r.id <> ${ret.id}), 0) as refunded`);
    const refundable = Decimal.max(new Decimal(money[0]?.paid ?? 0).minus(money[0]?.refunded ?? 0), 0);
    if (new Decimal(totals.grandTotal).gt(refundable.plus(0.005))) throw new AppError(`Only ${refundable.toFixed(2)} was paid on this purchase — untick "refund now"; the rest reduces what is owed to the supplier`, "refundNow");
    await assertAccountsMine(tx, session, [input.accountId]);
    const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: doc.locationId, contactId: doc.contactId, direction: "in", paymentMethodId: input.paymentMethodId!, accountId: input.accountId ?? rm?.defaultAccountId ?? null, cashRegisterId: (await openRegisterFor(tx, session.user.id))?.id ?? null, amount: totals.grandTotal, paidAt: at, isRefund: true, note: `Refund for ${ret.docNo}`, createdBy: session.user.id }).returning({ id: s.payments.id });
    await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: ret.id, amount: totals.grandTotal });
  }
  // The debit note clears what we still owe on the bill; the rest is our open credit with the supplier.
  await applyReturnCredit(tx, ret.id, doc.id);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "purchase_return", entityId: ret.id, action: "created", changes: { purchase: doc.id, total: totals.grandTotal } });
  return { id: ret.id, docNo: ret.docNo };
}

/**
 * Cancel a credit note (sale_return) or debit note (purchase_return), with or without items. Stock goes back the way
 * it came (blocked if a returned batch has since been used), the parent lines can be returned again, a refund made for
 * this note alone is voided, and the credit it set against the parent is taken off — the invoice / purchase is due again.
 * Caller checks `sale.return.delete` / `purchase.return.delete`.
 */
export async function cancelReturnTx(tx: Tx, session: Session, id: number, type: "sale_return" | "purchase_return", reason: string | null) {
  const bid = session.business!.id;
  const [r] = await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, type))).for("update");
  if (!r || (r.locationId != null && !can(session, "location.access_all") && !session.locationIds.includes(r.locationId))) throw new AppError("Return not found");
  if (r.status !== "final") throw new AppError("Already cancelled");
  await assertOpenPeriod(tx, bid, r.docDate);
  if (type === "sale_return") await assertNotWithZatca(tx, r.id);
  if (r.parentId) await tx.select({ id: s.documents.id }).from(s.documents).where(eq(s.documents.id, r.parentId)).for("update");

  await reverseDocumentStock(tx, id, { businessId: bid, createdBy: session.user.id });
  // units this credit note wrote off as damaged are the customer's again (sold on the invoice)
  if (type === "sale_return") await tx.execute(sql`with v as (select distinct e.serial_id from product_serial_events e where e.business_id = ${bid} and e.document_id = ${id} and e.event = 'returned_damaged'),
      u as (update product_serials ps set status = 'sold', updated_at = now() from v where ps.id = v.serial_id and ps.status = 'scrapped' returning ps.id, ps.location_id)
    insert into product_serial_events (business_id, serial_id, event, document_id, from_status, to_status, location_id, note, user_id, at)
    select ${bid}, id, 'return_cancelled', ${id}, 'scrapped', 'sold', location_id, 'Credit note cancelled', ${session.user.id}, now() from u`);
  const lines = await tx.select({ sourceLineId: s.documentLines.sourceLineId, quantity: s.documentLines.quantity }).from(s.documentLines).where(and(eq(s.documentLines.documentId, id), isNotNull(s.documentLines.sourceLineId)));
  for (const l of lines) {
    await tx.update(s.documentLines).set({ quantityReturned: sql`greatest(${s.documentLines.quantityReturned} - ${l.quantity}, 0)` }).where(eq(s.documentLines.id, l.sourceLineId!));
  }

  const refundVoided = await voidDocumentPayments(tx, id, session);
  await tx.update(s.documents).set({ status: "cancelled", cancelledAt: new Date(), cancelledReason: reason, paidTotal: "0", paymentStatus: "due", meta: sql`${s.documents.meta} - 'creditApplied'`, updatedAt: new Date() }).where(eq(s.documents.id, id));
  if (r.parentId) await refreshPaid(tx, r.parentId);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: type, entityId: id, action: "cancelled", changes: { reason, total: r.grandTotal, refundVoided, parent: r.parentId } });
  if (type === "sale_return" && r.parentId) await syncDocumentCommissions(tx, session, r.parentId);
  return r;
}

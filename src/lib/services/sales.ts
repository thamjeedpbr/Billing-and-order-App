"use server";
import { revalidatePath } from "next/cache";
import { itemName } from "@/lib/format";
import { createSalesOrder } from "./sales-orders";
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { can, getSession, requirePermission, type Session, assertServerSession } from "@/lib/auth/session";
import type { ActionResult } from "@/lib/validation/common";
import { applyReturnCredit, computeTotals, insertDocument, parseLinesForm, refreshPaid, storedPriceMode } from "./documents";
import { returnStock, stockTargetsFor, type Tx } from "./stock";
import { publicShop, saleByPublicId } from "./public-docs";
import { voidOrderTickets } from "./kitchen";
import { openRegisterFor } from "./register";
import { cancelSaleTx, paymentMethodsFor, saleSchema, saveSaleTx } from "./sale-post";
import { notifyLocation } from "@/lib/live";
import { customerBalanceSql, spendWallet, walletBalance } from "./customer-balance";

const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());

/**
 * modules/sales.md — direct sales (POS + invoice). draft → final; cancelled. Stock (FIFO/FEFO) and payments move on final.
 * The posting itself lives in sale-post.ts so a sales order can be invoiced inside its own locked transaction.
 */
export const saveSale = action({
  schema: saleSchema, permission: "sale.create",
  run: async (input, session) => {
    const db = await getDb();
    if (input.subType === "pos" && !can(session, "pos.access")) throw new AppError("You need permission: pos.access");
    // advancePaid / fromOrder are server-only (set by invoiceFromOrder); from the browser they would skip the credit gate and the token.
    const res = await db.transaction((tx) => saveSaleTx(tx, session, { ...input, advancePaid: 0, fromOrder: null }));
    if (res.tokenNo) await notifyLocation(input.locationId); // kitchen sale: stations, board and queue refresh
    revalidatePath("/sales"); revalidatePath("/pos"); revalidatePath("/inventory/stock");
    return res;
  },
});

export const cancelSale = action({
  // money: what happens to what was paid — refunded, kept as the customer's advance, or set against their other dues
  schema: z.object({ id: z.coerce.number().int(), reason: z.string().trim().nullable().default(null), money: z.enum(["refund", "advance", "apply"]).default("refund") }), permission: "sale.cancel",
  run: async ({ id, reason, money }, session) => {
    const db = await getDb();
    const d = await db.transaction(async (tx) => {
      const d = await cancelSaleTx(tx, session, id, reason, money);
      // A cancelled kitchen sale must also leave the station screens.
      if (d.isKitchenOrder) await voidOrderTickets(tx, id, reason ?? "Sale cancelled", session.user.id);
      return d;
    });
    if (d.isKitchenOrder || d.parentId) await notifyLocation(d.locationId);
    revalidatePath("/sales"); revalidatePath(`/sales/${id}`); revalidatePath("/pos"); revalidatePath("/inventory/stock"); revalidatePath("/sales/orders");
    return { ok: true };
  },
});

type SalePayLine = { amount: number; paymentMethodId: number; accountId: number | null; paidAt: string; referenceNo: string | null };
/** One payment against a final invoice (row-locked, capped at what is due). Shared by the single and split actions. */
async function paySaleTx(tx: Tx, session: Session, id: number, line: SalePayLine) {
  const bid = session.business!.id;
  // Row lock: two payments landing together must not both pass the due check.
  const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "sale"), eq(s.documents.status, "final"))).for("update");
  if (!d || !canSeeSale(session, d)) throw new AppError("Invoice not found");
  const [m] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: line.paymentMethodId, accountId: line.accountId, amount: line.amount, referenceNo: null, tendered: null }]);
  if (m?.kind === "credit") throw new AppError("'Credit' is not money received — pick how it was paid", "paymentMethodId");
  const reg = await openRegisterFor(tx, session.user.id);
  const due = new Decimal(d.grandTotal).minus(d.paidTotal); if (new Decimal(line.amount).gt(due.plus(0.005))) throw new AppError(`Amount exceeds due (${due.toFixed(2)})`, "amount");
  const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: d.locationId, contactId: d.contactId, direction: "in", paymentMethodId: line.paymentMethodId, accountId: line.accountId ?? m?.defaultAccountId ?? null, amount: String(line.amount), paidAt: new Date(line.paidAt), referenceNo: line.referenceNo, cashRegisterId: reg?.id ?? null, createdBy: session.user.id }).returning({ id: s.payments.id });
  await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: d.id, amount: String(line.amount) });
  await refreshPaid(tx, d.id);
  return { paymentId: p!.id, saleId: d.id };
}

export const addSalePayment = action({
  schema: z.object({ id: z.coerce.number().int(), amount: z.coerce.number().positive(), paymentMethodId: z.coerce.number().int(), accountId: optInt, paidAt: z.string().min(1), referenceNo: z.string().trim().nullable().default(null) }), permission: "sale.add_payment",
  run: async ({ id, ...line }, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => paySaleTx(tx, session, id, line));
    revalidatePath(`/sales/${id}`); revalidatePath("/sales");
    return { id: r.paymentId };
  },
});

/** Split payment from the payment sheet (cash + UPI …): every line or none. */
export const addSalePayments = action({
  schema: z.object({ id: z.coerce.number().int(), paidAt: z.string().min(1), lines: z.array(z.object({ amount: z.coerce.number().positive(), paymentMethodId: z.coerce.number().int(), accountId: optInt, referenceNo: z.string().trim().nullable().default(null) })).default([]),
    /** from the customer's wallet (their advances) — set against this invoice first, no new money */
    walletAmount: z.coerce.number().min(0).default(0) })
    .refine((v) => v.lines.length > 0 || v.walletAmount > 0, { message: "Enter an amount", path: ["lines"] }), permission: "sale.add_payment",
  run: async ({ id, paidAt, lines, walletAmount }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    const fromWallet = await db.transaction(async (tx) => {
      let used = new Decimal(0);
      if (walletAmount > 0) {
        const [sale] = await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "sale"), eq(s.documents.status, "final"))).for("update");
        if (!sale || !canSeeSale(session, sale)) throw new AppError("Invoice not found");
        const [c] = sale.contactId ? await tx.select({ isDefault: s.contacts.isDefault }).from(s.contacts).where(eq(s.contacts.id, sale.contactId)) : [];
        if (!c || c.isDefault) throw new AppError("A walk-in bill has no wallet");
        used = await spendWallet(tx, sale.contactId!, id, walletAmount);
        await refreshPaid(tx, id);
        await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "sale", entityId: id, action: "paid_from_wallet", changes: { amount: used.toFixed(2) } });
      }
      for (const l of lines) await paySaleTx(tx, session, id, { ...l, paidAt });
      return used;
    });
    revalidatePath(`/sales/${id}`); revalidatePath("/sales");
    return { total: lines.reduce((a, l) => a.plus(l.amount), fromWallet).toFixed(2), wallet: fromWallet.toFixed(2) };
  },
});

/** Settle the customer's open invoices from their wallet, oldest first (customer page → Wallet). No new money. */
export const payOpenBillsFromWallet = action({
  schema: z.object({ contactId: z.coerce.number().int() }), permission: "sale.add_payment",
  run: async ({ contactId }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    const r = await db.transaction(async (tx) => {
      const [c] = await tx.select({ isDefault: s.contacts.isDefault }).from(s.contacts).where(and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, bid))).for("update");
      if (!c || c.isDefault) throw new AppError("Customer not found");
      const open = await tx.select().from(s.documents).where(and(eq(s.documents.businessId, bid), eq(s.documents.contactId, contactId), eq(s.documents.type, "sale"), eq(s.documents.status, "final"),
        sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`)).orderBy(asc(s.documents.docDate), asc(s.documents.id));
      let total = new Decimal(0); const bills: string[] = [];
      for (const d of open.filter((x) => canSeeSale(session, x))) {
        const used = await spendWallet(tx, contactId, d.id, new Decimal(d.grandTotal).minus(d.paidTotal));
        if (used.lte(0.004)) break; // wallet empty
        await refreshPaid(tx, d.id);
        total = total.plus(used); bills.push(d.docNo ?? `#${d.id}`);
      }
      if (total.lte(0.004)) throw new AppError("Nothing to settle — the wallet is empty or there are no unpaid bills");
      await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "contact", entityId: contactId, action: "paid_from_wallet", changes: { amount: total.toFixed(2), bills } });
      return { total: total.toFixed(2), bills };
    });
    revalidatePath(`/contacts/${contactId}`); revalidatePath("/sales");
    return r;
  },
});

/** A customer's wallet (their advances) for the payment sheet. 0 for walk-in / other business / no billing rights. */
export async function customerWallet(contactId: number): Promise<string> {
  const session = await getSession();
  if (!session?.business || !(can(session, "sale.create") || can(session, "pos.access") || can(session, "sale.add_payment"))) return "0";
  const db = await getDb();
  const [c] = await db.select({ isDefault: s.contacts.isDefault }).from(s.contacts).where(and(eq(s.contacts.id, Number(contactId)), eq(s.contacts.businessId, session.business.id)));
  if (!c || c.isDefault) return "0";
  return (await walletBalance(db, Number(contactId))).toFixed(2);
}

// ---------- sales return (credit note) ----------
export const createSaleReturn = action({
  schema: z.object({ saleId: z.coerce.number().int(), docDate: z.string().min(1), notes: z.string().trim().nullable().default(null), refundNow: z.boolean().default(false), paymentMethodId: optInt, accountId: optInt,
    lines: z.array(z.object({ lineId: z.coerce.number().int(), quantity: z.coerce.number().min(0), resalable: z.boolean().default(true), note: z.string().trim().nullable().default(null) })) }),
  permission: "sale.return.create",
  run: async (input, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      // Row locks: two returns (or a return racing a cancel) must not both pass the returnable-quantity check.
      const [sale] = await tx.select().from(s.documents).where(and(eq(s.documents.id, input.saleId), eq(s.documents.businessId, bid), eq(s.documents.type, "sale"), eq(s.documents.status, "final"))).for("update");
      if (!sale || !canSeeSale(session, sale)) throw new AppError("Invoice not found");
      const lines = await tx.select().from(s.documentLines).where(eq(s.documentLines.documentId, sale.id)).for("update");
      const targets = await stockTargetsFor(tx, bid, lines.map((l) => l.variationId)); // own stock, the raw product's, or none
      const at = new Date(input.docDate); if (input.docDate.length <= 10) { const n = new Date(); at.setHours(n.getHours(), n.getMinutes(), n.getSeconds(), 0); }
      const computed: import("./documents").ComputedLine[] = []; const ops: Array<{ line: typeof lines[number]; qty: Decimal; resalable: boolean }> = []; let n = 1;
      for (const inp of input.lines) {
        const l = lines.find((x) => x.id === inp.lineId); const qty = new Decimal(inp.quantity); if (!l || qty.lte(0)) continue;
        const returnable = new Decimal(l.quantity).minus(l.quantityReturned); if (qty.gt(returnable)) throw new AppError(`Line ${l.lineNo}: only ${returnable} can be returned`);
        computed.push({ lineNo: n++, variationId: l.variationId, description: null, note: inp.note, unitId: l.unitId, quantity: qty.toString(), unitPriceBeforeDiscount: l.unitPriceBeforeDiscount, lineDiscountType: l.lineDiscountType as "fixed" | "percentage" | null, lineDiscountValue: l.lineDiscountValue, unitPriceExc: l.unitPriceExc, taxCategoryId: l.taxCategoryId, taxRate: l.taxRate, unitTax: l.unitTax,
          taxBreakup: l.taxBreakup.map((c) => ({ ...c, amount: new Decimal(c.amount).div(l.quantity).mul(qty).toDecimalPlaces(4).toString() })), unitPriceInc: l.unitPriceInc, lineTotal: qty.mul(l.unitPriceInc).toDecimalPlaces(4).toString(), lineTax: qty.mul(l.unitTax).toDecimalPlaces(4).toString(), lineExc: qty.mul(l.unitPriceExc).toDecimalPlaces(4).toString(), lotNumber: l.lotNumber, mfgDate: l.mfgDate, expiryDate: l.expiryDate, sellPriceInc: null });
        ops.push({ line: l, qty, resalable: inp.resalable });
      }
      if (!computed.length) throw new AppError("Enter a quantity on at least one line");
      // proportional share of the invoice-level discount
      const share = new Decimal(sale.subtotal).gt(0) ? new Decimal(sale.discountAmount).div(sale.subtotal) : new Decimal(0);
      const totals = computeTotals(computed, { discountType: "fixed", discountValue: share.mul(computed.reduce((a, l) => a.plus(l.lineTotal), new Decimal(0))).toDecimalPlaces(2).toString() });
      const ret = await insertDocument(tx, session, { type: "sale_return", status: "final", docType: "sale_return", header: { locationId: sale.locationId, contactId: sale.contactId, parentId: sale.id, docDate: at, notes: input.notes, finalisedAt: at }, lines: computed, totals });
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
        if (!target || !op.resalable) continue;
        // back into the batches they were sold from, last consumed first (stock.ts returnStock)
        const fallback = (await tx.execute<{ c: string | null }>(sql`select coalesce((select unit_cost from stock_movements where document_line_id = ${op.line.id} and type = 'sale' order by id limit 1), (select purchase_price_exc from variations where id = ${target.variationId})) as c`))[0]?.c ?? "0";
        await returnStock(tx, { businessId: bid, locationId: sale.locationId!, variationId: target.variationId, productId: target.productId, soldLineId: op.line.id, qty: op.qty.mul(target.factor).toDecimalPlaces(4).toString(), fallbackCost: fallback, documentId: ret.id, documentLineId: ret.lineIds[i]!, movedAt: at, createdBy: session.user.id });
      }
      if (input.refundNow) {
        if (!input.paymentMethodId) throw new AppError("Pick how the refund was given", "paymentMethodId");
        if (!can(session, "sale.return.refund_cash")) throw new AppError("You need permission: sale.return.refund_cash");
        const [rm] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: input.paymentMethodId, accountId: input.accountId, amount: 1, referenceNo: null, tendered: null }]);
        if (rm?.kind === "credit") throw new AppError("Pick how the refund was given", "paymentMethodId");
        // Money can only go back if it came in: received on the invoice, less refunds already given on earlier returns.
        const money = await tx.execute<{ received: string; refunded: string }>(sql`select
          coalesce((select sum(amount) from payment_allocations where document_id = ${sale.id}), 0) as received,
          coalesce((select sum(pa.amount) from payment_allocations pa join documents r on r.id = pa.document_id where r.parent_id = ${sale.id} and r.type = 'sale_return' and r.status = 'final' and r.id <> ${ret.id}), 0) as refunded`);
        const refundable = Decimal.max(new Decimal(money[0]?.received ?? 0).minus(money[0]?.refunded ?? 0), 0);
        if (new Decimal(totals.grandTotal).gt(refundable.plus(0.005))) throw new AppError(`Only ${refundable.toFixed(2)} was received on this invoice — untick "refund now"; the rest is credited to the customer's account`, "refundNow");
        // cash handed back leaves the cashier's drawer: the refund belongs to the open register (day-close variance)
        const reg = await openRegisterFor(tx, session.user.id);
        const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: sale.locationId, contactId: sale.contactId, direction: "out", paymentMethodId: input.paymentMethodId, accountId: input.accountId ?? rm?.defaultAccountId ?? null, cashRegisterId: reg?.id ?? null, amount: totals.grandTotal, paidAt: at, isRefund: true, note: `Refund ${ret.docNo}`, createdBy: session.user.id }).returning({ id: s.payments.id });
        await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: ret.id, amount: totals.grandTotal });
      }
      // The credit note clears what is still owed on the invoice; the rest is the customer's open credit.
      await applyReturnCredit(tx, ret.id, sale.id);
      await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "sale_return", entityId: ret.id, action: "created", changes: { sale: sale.id, total: totals.grandTotal } });
      revalidatePath(`/sales/${sale.id}`); revalidatePath("/sales"); revalidatePath("/inventory/stock");
      return { id: ret.id, docNo: ret.docNo };
    });
  },
});
export async function saleReturnFormAction(saleId: number, _prev: ActionResult<{ id: number; docNo: string | null }> | null, fd: FormData): Promise<ActionResult<{ id: number; docNo: string | null }>> {
  const { lines } = parseLinesForm(fd);
  return createSaleReturn({ saleId, docDate: fd.get("docDate"), notes: fd.get("notes") || null, refundNow: fd.get("refundNow") === "on", paymentMethodId: fd.get("paymentMethodId") || null, accountId: fd.get("accountId") || null,
    lines: lines.map((l) => ({ lineId: l.lineId, quantity: l.quantity || 0, resalable: l.resalable !== "no", note: l.note || null })) });
}

export async function saleFormAction(
  id: number | null,
  _prev: ActionResult<{ id: number; docNo: string | null; order?: boolean }> | null,
  fd: FormData
): Promise<ActionResult<{ id: number; docNo: string | null; order?: boolean }>> {
  const { lines, other } = parseLinesForm(fd);
  const status = (fd.get("status") as "draft" | "final") || "final";
  const contactIdRaw = fd.get("contactId");
  const contactId = contactIdRaw && contactIdRaw !== "" ? Number(contactIdRaw) : null;
  const locationId = Number(fd.get("locationId"));
  const priceGroupIdRaw = fd.get("priceGroupId");
  const priceGroupId = priceGroupIdRaw && priceGroupIdRaw !== "" ? Number(priceGroupIdRaw) : null;
  const payMethodRaw = fd.get("paymentMethodId");
  const payAmountRaw = fd.get("payAmount");
  const payAccountIdRaw = fd.get("payAccountId");
  const payRefRaw = fd.get("payReferenceNo");

  let payments: Array<{
    paymentMethodId: number;
    accountId: number | null;
    amount: number;
    referenceNo?: string | null;
    tendered?: number | null;
  }> = [];

  const paymentsJsonRaw = fd.get("paymentsJson");
  if (status === "final" && typeof paymentsJsonRaw === "string" && paymentsJsonRaw.trim()) {
    try {
      const parsed = JSON.parse(paymentsJsonRaw);
      if (Array.isArray(parsed)) {
        payments = parsed
          .filter((p) => !p.isCredit && Number(p.amount) > 0)
          .map((p) => ({
            paymentMethodId: Number(p.paymentMethodId ?? p.methodId),
            accountId: p.accountId ? Number(p.accountId) : null,
            amount: Number(p.amount || 0),
            referenceNo: p.referenceNo ? String(p.referenceNo).trim() : null,
            tendered: p.tendered ? Number(p.tendered) : null,
          }))
          .filter((p) => p.paymentMethodId && p.amount > 0);
      }
    } catch {}
  }

  if (payments.length === 0 && status === "final" && payMethodRaw && payAmountRaw && Number(payAmountRaw) > 0) {
    payments.push({
      paymentMethodId: Number(payMethodRaw),
      accountId: payAccountIdRaw && payAccountIdRaw !== "" ? Number(payAccountIdRaw) : null,
      amount: Number(payAmountRaw),
      referenceNo: payRefRaw ? String(payRefRaw).trim() : null,
      tendered: null,
    });
  }

  const input = {
    id: id ?? null,
    status,
    subType: "invoice" as const,
    contactId,
    locationId,
    priceGroupId,
    docDate: (fd.get("docDate") as string) || null,
    referenceNo: (fd.get("referenceNo") as string)?.trim() || null,
    notes: (fd.get("notes") as string)?.trim() || null,
    discountType: (fd.get("discountType") as "fixed" | "percentage") || null,
    discountValue: Number(fd.get("discountValue") || 0),
    shippingCharges: Number(fd.get("shippingCharges") || 0),
    otherCharges: other.map((o) => ({ label: o.label, amount: Number(o.amount || 0) })),
    lines: lines.map((l) => ({
      variationId: Number(l.variationId || 0),
      description: l.description ? String(l.description).trim() : l.name ? String(l.name).trim() : null,
      name: l.name ? String(l.name).trim() : null,
      quantity: Number(l.quantity || 1),
      unitPrice: Number(l.unitPrice || 0),
      priceMode: (l.priceMode as "inclusive" | "exclusive") || "inclusive",
      discountType: (l.discountType as "fixed" | "percentage") || null,
      discountValue: Number(l.discountValue || 0),
      taxCategoryId: l.taxCategoryId && l.taxCategoryId !== "" ? Number(l.taxCategoryId) : null,
      layerId: null,
      note: l.note ? String(l.note).trim() : null,
    })),
    payments,
    walletAmount: status === "final" ? Math.max(0, Number(fd.get("walletAmount") || 0)) : 0,
    // Van sales: set by the hidden fields a lane/trip prefill puts on the form (modules/lanes-field-sales.md).
    laneId: fd.get("laneId") ? Number(fd.get("laneId")) : null,
    tripId: fd.get("tripId") ? Number(fd.get("tripId")) : null,
    geoLatitude: fd.get("geoLatitude") ? Number(fd.get("geoLatitude")) : null,
    geoLongitude: fd.get("geoLongitude") ? Number(fd.get("geoLongitude")) : null,
  };

  // "Take order" in the table view: the same cart becomes a sales order for a delivery date (services/sales-orders.ts).
  if (fd.get("asOrder") === "1") {
    const orderType = fd.get("orderType");
    const r = await createSalesOrder({
      clientKey: null, status: "confirmed",
      locationId, contactId, priceGroupId,
      orderType: orderType === "dine_in" || orderType === "delivery" ? orderType : "takeaway",
      promisedAt: (fd.get("promisedAt") as string) || null,
      stationId: null, tableId: null, covers: null,
      notes: input.notes, staffNote: null,
      discountType: input.discountType, discountValue: input.discountValue,
      shippingCharges: input.shippingCharges, otherCharges: input.otherCharges,
      lines: input.lines.map((l) => ({ variationId: l.variationId, quantity: l.quantity, unitPrice: l.unitPrice, priceMode: l.priceMode, discountType: l.discountType, discountValue: l.discountValue, taxCategoryId: l.taxCategoryId, description: l.description, note: l.note })),
      payments: payments.map((p) => ({ ...p, referenceNo: p.referenceNo ?? null, tendered: null })),
    });
    if (!r.ok) return r;
    revalidatePath("/sales/orders");
    return { ok: true, data: { id: r.data.id, docNo: r.data.docNo, order: true } };
  }

  const res = await saveSale(input);
  if (res.ok) {
    revalidatePath("/sales");
    revalidatePath(`/sales/${res.data.id}`);
  }
  return res;
}

// ---------- queries ----------
/** Same visibility as listSales: own location(s); billed sales of others need sale.view_all (parked bills are shared at the counter). */
function canSeeSale(session: Session, d: { locationId: number | null; createdBy: number; status: string }) {
  if (d.locationId != null && !can(session, "location.access_all") && !session.locationIds.includes(d.locationId)) return false;
  return d.status === "draft" || can(session, "sale.view_all") || d.createdBy === session.user.id;
}
export async function salesKpis(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const tz = session.business!.timeZone ?? "Asia/Kolkata"; // day / month boundaries on the shop's clock, not UTC
  const r = await db.select({
    today: sql<string>`coalesce(sum(grand_total) filter (where status = 'final' and doc_date >= date_trunc('day', now() at time zone ${tz}) at time zone ${tz}), 0)`,
    todayCount: sql<number>`count(*) filter (where status = 'final' and doc_date >= date_trunc('day', now() at time zone ${tz}) at time zone ${tz})`,
    month: sql<string>`coalesce(sum(grand_total) filter (where status = 'final' and doc_date >= date_trunc('month', now() at time zone ${tz}) at time zone ${tz}), 0)`,
    due: sql<string>`coalesce(sum(grand_total - paid_total) filter (where status = 'final'), 0)`,
    drafts: sql<number>`count(*) filter (where status = 'draft')`,
  }).from(s.documents).where(and(eq(s.documents.businessId, bid), eq(s.documents.type, "sale")));
  return { today: r[0]!.today, todayCount: Number(r[0]!.todayCount), month: r[0]!.month, due: r[0]!.due, drafts: Number(r[0]!.drafts) };
}
type SaleListQuery = { search?: string; status?: string; payment?: string; page?: number; pageSize?: number; sort?: string; contactId?: number; from?: string; to?: string };

/** Filters shared by the invoice list and its item-wise view (expects `contacts` joined; `items` also searches product names). */
function saleListWhere(session: Session, q: SaleListQuery, items = false) {
  const bid = session.business!.id;
  const conds = [eq(s.documents.businessId, bid), eq(s.documents.type, "sale")];
  if (!can(session, "sale.view_all")) conds.push(eq(s.documents.createdBy, session.user.id));
  if (!can(session, "location.access_all")) conds.push(inArray(s.documents.locationId, session.locationIds.length ? session.locationIds : [-1]));
  if (q.status && q.status !== "all") conds.push(eq(s.documents.status, q.status)); else conds.push(sql`${s.documents.status} <> 'draft'`);
  // an order added to today's running bill leaves an unnumbered, merged-away bill behind: not a real invoice
  conds.push(sql`not (${s.documents.status} = 'cancelled' and ${s.documents.docNo} is null)`);
  if (q.payment && q.payment !== "all") conds.push(and(eq(s.documents.paymentStatus, q.payment), eq(s.documents.status, "final"))!);
  if (q.contactId) conds.push(eq(s.documents.contactId, q.contactId));
  if (q.from) conds.push(sql`${s.documents.docDate} >= ${q.from}::date`); if (q.to) conds.push(sql`${s.documents.docDate} < (${q.to}::date + 1)`);
  if (q.search) conds.push(or(ilike(s.documents.docNo, `%${q.search}%`), ilike(s.contacts.displayName, `%${q.search}%`), ilike(s.contacts.mobile, `%${q.search}%`),
    ...(items ? [ilike(s.products.name, `%${q.search}%`), ilike(s.documentLines.description, `%${q.search}%`)] : []))!);
  return and(...conds);
}
const SALE_SORT = { id: s.documents.id, date: s.documents.docDate, total: s.documents.grandTotal, customer: s.contacts.displayName };

export async function listSales(session: Session, q: SaleListQuery) {
  assertServerSession(session);
  const db = await getDb(); const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 30;
  const where = saleListWhere(session, q);
  const col = SALE_SORT[(q.sort ?? "-id").replace(/^-/, "") as keyof typeof SALE_SORT] ?? s.documents.id;
  const rows = await db.select({ id: s.documents.id, publicId: s.documents.publicId, docNo: s.documents.docNo, docDate: s.documents.docDate, status: s.documents.status, subType: s.documents.subType, source: s.documents.source, paymentStatus: s.documents.paymentStatus, grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal, customer: s.contacts.displayName, mobile: s.contacts.mobile, location: s.locations.name, by: s.users.firstName,
    laneId: s.documents.laneId,
    // for the list's merge tick boxes (the merge itself re-checks everything on the server)
    contactId: s.documents.contactId, locationId: s.documents.locationId, tripId: s.documents.tripId, walkIn: s.contacts.isDefault,
    mergedInto: sql<string | null>`${s.documents.meta}->'mergedInto'->>'docNo'`,
    lineCount: sql<number>`(select count(*) from document_lines dl where dl.document_id = ${s.documents.id})`, methods: sql<string | null>`(select string_agg(distinct pm.name, ', ') from payment_allocations pa join payments p on p.id = pa.payment_id and p.deleted_at is null join payment_methods pm on pm.id = p.payment_method_id where pa.document_id = ${s.documents.id})` ,
    // something left to take back (drives the list's Return action)
    returnable: sql<boolean>`exists (select 1 from document_lines rl where rl.document_id = ${s.documents.id} and rl.quantity > rl.quantity_returned)`,
    // a billed invoice that editFinalSaleTx would accept (edit window, no active returns, not a kitchen bill)
    editable: sql<boolean>`(${s.documents.status} = 'final' and not ${s.documents.isKitchenOrder} and ${s.documents.tokenNo} is null and ${s.documents.parentId} is null
      and coalesce(${s.documents.finalisedAt}, ${s.documents.docDate}) > now() - make_interval(days => ${session.business!.transactionEditDays ?? 30})
      and not exists (select 1 from documents rr where rr.parent_id = ${s.documents.id} and rr.type = 'sale_return' and rr.status <> 'cancelled'))` })
    .from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).leftJoin(s.locations, eq(s.locations.id, s.documents.locationId)).leftJoin(s.users, eq(s.users.id, s.documents.createdBy))
    .where(where).orderBy(q.sort?.startsWith("-") || !q.sort ? desc(col) : asc(col), desc(s.documents.id) /* tiebreak: stable pages */).limit(pageSize).offset((page - 1) * pageSize);
  const cnt = await db.select({ n: sql<number>`count(*)` }).from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(where);
  return { rows, total: Number(cnt[0]?.n ?? 0), page, pageSize };
}
/**
 * Item-wise view of the sales list: one row per invoice line, same filters as listSales. Lines of one invoice stay
 * together (invoice order, then line no.); `first` marks an invoice's first line so the grid prints its header once.
 */
export async function listSaleLines(session: Session, q: SaleListQuery) {
  assertServerSession(session);
  const db = await getDb(); const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 30;
  const where = saleListWhere(session, q, true);
  const col = SALE_SORT[(q.sort ?? "-id").replace(/^-/, "") as keyof typeof SALE_SORT] ?? s.documents.id;
  const from = () => db.select({
    lineId: s.documentLines.id, id: s.documents.id, docNo: s.documents.docNo, docDate: s.documents.docDate, status: s.documents.status, subType: s.documents.subType,
    paymentStatus: s.documents.paymentStatus, grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal, party: s.contacts.displayName, mobile: s.contacts.mobile,
    product: sql<string>`coalesce(nullif(${s.documentLines.description}, ''), ${s.products.name})`, variation: s.variations.name, sku: s.variations.sku, unit: s.units.shortName,
    quantity: s.documentLines.quantity, quantityReturned: s.documentLines.quantityReturned, unitPriceInc: s.documentLines.unitPriceInc, taxRate: s.documentLines.taxRate, lineTotal: s.documentLines.lineTotal,
    // first line *among the matching ones* (a search can skip line 1); the window runs before LIMIT, so it holds across pages
    first: sql<boolean>`row_number() over (partition by ${s.documents.id} order by ${s.documentLines.lineNo}) = 1`,
    lineCount: sql<number>`(select count(*)::int from document_lines x where x.document_id = ${s.documents.id})`,
  }).from(s.documentLines).innerJoin(s.documents, eq(s.documents.id, s.documentLines.documentId))
    .innerJoin(s.products, eq(s.products.id, s.documentLines.productId)).innerJoin(s.variations, eq(s.variations.id, s.documentLines.variationId))
    .leftJoin(s.units, eq(s.units.id, s.products.unitId)).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId));
  const [rows, cnt] = await Promise.all([
    from().where(where).orderBy(q.sort?.startsWith("-") || !q.sort ? desc(col) : asc(col), desc(s.documents.id), asc(s.documentLines.lineNo)).limit(pageSize).offset((page - 1) * pageSize),
    db.select({ n: sql<number>`count(*)` }).from(s.documentLines).innerJoin(s.documents, eq(s.documents.id, s.documentLines.documentId))
      .innerJoin(s.products, eq(s.products.id, s.documentLines.productId)).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(where),
  ]);
  return { rows, total: Number(cnt[0]?.n ?? 0), page, pageSize };
}

export async function getSale(session: Session, id: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const d = await db.query.documents.findFirst({ where: and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "sale")) });
  if (!d || !canSeeSale(session, d)) return null;
  const [lines, customer, location, pays, by, returns] = await Promise.all([
    db.select({
      l: s.documentLines,
      productName: sql<string>`coalesce(nullif(${s.documentLines.description}, ''), ${s.products.name})`,
      variationName: sql<string>`case when ${s.documentLines.description} is not null and ${s.documentLines.description} <> '' then 'DEFAULT' else ${s.variations.name} end`,
      sku: s.variations.sku,
      unit: s.units.shortName,
      hsn: s.products.hsnCode
    }).from(s.documentLines).innerJoin(s.products, eq(s.products.id, s.documentLines.productId)).innerJoin(s.variations, eq(s.variations.id, s.documentLines.variationId)).leftJoin(s.units, eq(s.units.id, s.products.unitId)).where(eq(s.documentLines.documentId, id)).orderBy(s.documentLines.lineNo),
    d.contactId ? db.query.contacts.findFirst({ where: eq(s.contacts.id, d.contactId) }) : Promise.resolve(null),
    d.locationId ? db.query.locations.findFirst({ where: eq(s.locations.id, d.locationId) }) : Promise.resolve(null),
    db.select({ p: s.payments, method: s.paymentMethods.name, account: s.paymentAccounts.name, amount: s.paymentAllocations.amount }).from(s.paymentAllocations).innerJoin(s.payments, eq(s.payments.id, s.paymentAllocations.paymentId)).leftJoin(s.paymentMethods, eq(s.paymentMethods.id, s.payments.paymentMethodId)).leftJoin(s.paymentAccounts, eq(s.paymentAccounts.id, s.payments.accountId)).where(and(eq(s.paymentAllocations.documentId, id), isNull(s.payments.deletedAt))).orderBy(s.payments.paidAt),
    db.query.users.findFirst({ where: eq(s.users.id, d.createdBy) }),
    db.select({ d: s.documents }).from(s.documents).where(and(eq(s.documents.parentId, id), eq(s.documents.type, "sale_return"), sql`${s.documents.status} <> 'cancelled'`)).orderBy(desc(s.documents.id)),
  ]);
  return { ...d, lines, customer: customer ?? null, location: location ?? null, payments: pays, createdByName: by ? `${by.firstName} ${by.lastName ?? ""}`.trim() : "", returns: returns.map((r) => r.d) };
}

/** Everything the POS needs in one go: sellable products with prices/stock at the location, categories, methods, customers count. */
export async function posCatalog(session: Session, locationId: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [items, categories, methods, accounts, priceGroups] = await Promise.all([
    db.select({ variationId: s.variations.id, productId: s.products.id, name: s.products.name, variation: s.variations.name, sku: s.variations.sku, barcode: s.variations.barcode, unit: s.units.shortName, categoryId: s.products.categoryId, image: s.products.imageUrl,
      sellPriceInc: s.variations.sellPriceInc, taxCategoryId: s.products.taxCategoryId, taxRate: s.taxCategories.nominalRate, taxMode: s.products.taxMode, soldByWeight: s.products.soldByWeight, requiresProcessing: s.products.requiresProcessing, manageStock: sql<boolean>`(${s.products.manageStock} or ${s.products.stockFromVariationId} is not null)`, trackBatches: s.products.trackBatches,
      groupPrices: sql<Record<string, string> | null>`(select json_object_agg(vp.price_group_id, case when vp.price_type = 'percentage' then round(${s.variations.sellPriceInc} * (1 - vp.value / 100), 2) else vp.value end) from variation_prices vp where vp.variation_id = ${s.variations.id})`,
      // product variants (modules/products.md §Variants): grouped under their core item on the POS; one sharing the core's stock shows it
      baseVariationId: s.variations.baseVariationId, isFeatured: s.variations.isFeatured,
      stock: sql<string>`coalesce((select qty_on_hand from stock_levels sl where sl.variation_id = coalesce(${s.products.stockFromVariationId}, case when not ${s.variations.ownStock} then ${s.variations.baseVariationId} end, ${s.variations.id}) and sl.location_id = ${locationId}), 0) / (case when ${s.products.stockFromVariationId} is not null and ${s.products.stockFromFactor} > 0 then ${s.products.stockFromFactor} else 1 end)` })
      .from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId)).leftJoin(s.units, eq(s.units.id, s.products.unitId)).leftJoin(s.taxCategories, eq(s.taxCategories.id, s.products.taxCategoryId))
      .where(and(eq(s.variations.businessId, bid), isNull(s.variations.deletedAt), isNull(s.products.deletedAt), eq(s.products.isActive, true), eq(s.variations.isActive, true), eq(s.products.notForSelling, false))).orderBy(s.products.name, sql`${s.variations.baseVariationId} is not null`, s.variations.id).limit(2000),
    db.select({ id: s.categories.id, name: s.categories.name, parentId: s.categories.parentId }).from(s.categories).where(and(eq(s.categories.businessId, bid), isNull(s.categories.deletedAt))).orderBy(s.categories.name),
    db.select({ id: s.paymentMethods.id, name: s.paymentMethods.name, kind: s.paymentMethods.kind, defaultAccountId: s.paymentMethods.defaultAccountId, accountTypeId: s.paymentMethods.accountTypeId }).from(s.paymentMethods).where(and(eq(s.paymentMethods.businessId, bid), isNull(s.paymentMethods.deletedAt), eq(s.paymentMethods.isActive, true))).orderBy(s.paymentMethods.sortOrder),
    db.select({ id: s.paymentAccounts.id, name: s.paymentAccounts.name, accountTypeId: s.paymentAccounts.accountTypeId, accountTypeName: s.accountTypes.name }).from(s.paymentAccounts).leftJoin(s.accountTypes, eq(s.accountTypes.id, s.paymentAccounts.accountTypeId)).where(and(eq(s.paymentAccounts.businessId, bid), isNull(s.paymentAccounts.deletedAt), eq(s.paymentAccounts.isClosed, false))).orderBy(s.paymentAccounts.name),
    db.select({ id: s.priceGroups.id, name: s.priceGroups.name }).from(s.priceGroups).where(and(eq(s.priceGroups.businessId, bid), isNull(s.priceGroups.deletedAt))).orderBy(s.priceGroups.id),
  ]);
  return { items: items.map((i) => ({ ...i, groupPrices: i.groupPrices ?? {}, taxRate: Number(i.taxRate ?? 0), stock: Math.round(Number(i.stock) * 1000) / 1000 })), categories, methods, accounts, priceGroups };
}
export async function searchCustomersAction(q: string) {
  const session = await requirePermission("contact.customer.view_all"); const db = await getDb(); const bid = session.business!.id;
  const term = `%${q.trim()}%`;
  // one round trip: the account balance is a correlated subquery (customerBalanceSql — same as the statement)
  return db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile, code: s.contacts.code, isDefault: s.contacts.isDefault, priceGroupId: s.contacts.priceGroupId, customerGroupId: s.contacts.customerGroupId, creditLimit: s.contacts.creditLimit, groupPriceGroupId: s.customerGroups.priceGroupId, groupDiscount: s.customerGroups.discountPercent,
    due: sql<string>`case when ${s.contacts.isDefault} then '0' else round(${customerBalanceSql(s.contacts.id)}, 2)::text end` })
    .from(s.contacts).leftJoin(s.customerGroups, eq(s.customerGroups.id, s.contacts.customerGroupId))
    .where(and(eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isActive, true), or(eq(s.contacts.kind, "customer"), eq(s.contacts.kind, "both")), q.trim() ? or(ilike(s.contacts.displayName, term), ilike(s.contacts.mobile, term), ilike(s.contacts.code, term))! : undefined))
    .orderBy(desc(s.contacts.isDefault), s.contacts.displayName).limit(12);
}
export async function quickAddCustomerAction(input: { name: string; mobile: string; creditLimit?: number | null }) {
  const { createContact } = await import("./contacts");
  return createContact({
    kind: "customer",
    entityType: "individual",
    firstName: input.name.trim(),
    mobile: input.mobile.trim(),
    creditLimit: input.creditLimit ?? null,
    gstType: "unregistered",
    openingBalance: "0",
    openingBalanceType: "receivable",
    billing: {},
    shipping: { sameAsBilling: "on" },
  });
}
export async function parkedSales(session: Session, locationId: number) {
  assertServerSession(session);
  const db = await getDb();
  return db.select({
    id: s.documents.id,
    contactId: s.documents.contactId,
    createdAt: s.documents.createdAt,
    grandTotal: s.documents.grandTotal,
    customer: s.contacts.displayName,
    subType: s.documents.subType,
    source: s.documents.source,
    lines: sql<number>`(select count(*) from document_lines dl where dl.document_id = ${s.documents.id})`,
    itemsSummary: sql<string>`(select string_agg(concat(coalesce(nullif(dl.description, ''), p.name), ' (', dl.quantity, ')'), ', ') from document_lines dl join products p on p.id = dl.product_id where dl.document_id = ${s.documents.id})`,
  })
    .from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId))
    .where(and(eq(s.documents.businessId, session.business!.id), eq(s.documents.type, "sale"), eq(s.documents.status, "draft"), eq(s.documents.locationId, locationId))).orderBy(desc(s.documents.id)).limit(30);
}

export async function getParkedSalesAction(locationId: number) {
  const session = await requirePermission("pos.access", { locationId });
  return parkedSales(session, locationId);
}
export async function loadDraftAction(id: number) {
  const session = await requirePermission("sale.create");
  const d = await getSale(session, Number(id)); if (!d || d.status !== "draft") return null;
  // The counter works in tax-inclusive prices: a back-office line priced ex-tax is handed over as its inc-tax equivalent.
  const asInclusive = (l: (typeof d.lines)[number]["l"]) => {
    if (storedPriceMode(l) === "inclusive" || !(Number(l.unitPriceExc) > 0)) return { unitPrice: Number(l.unitPriceBeforeDiscount), discountValue: Number(l.lineDiscountValue) };
    const f = new Decimal(l.unitPriceInc).div(l.unitPriceExc);
    return { unitPrice: new Decimal(l.unitPriceBeforeDiscount).mul(f).toDecimalPlaces(4).toNumber(), discountValue: l.lineDiscountType === "fixed" ? new Decimal(l.lineDiscountValue).mul(f).toDecimalPlaces(4).toNumber() : Number(l.lineDiscountValue) };
  };
  return {
    customer: d.customer && !d.customer.isDefault ? { id: d.customer.id, name: d.customer.displayName, mobile: d.customer.mobile, code: d.customer.code, isDefault: false, priceGroupId: d.customer.priceGroupId, customerGroupId: d.customer.customerGroupId, creditLimit: d.customer.creditLimit } : null,
    orderType: d.orderType as "dine_in" | "takeaway" | "delivery" | null,
    stationId: d.stationId,
    id: d.id,
    subType: d.subType,
    source: d.source,
    contactId: d.contactId,
    priceGroupId: d.priceGroupId,
    discountType: d.discountType,
    discountValue: d.discountValue,
    notes: d.notes,
    lines: d.lines.map((r) => ({
      variationId: r.l.variationId,
      name: itemName(r.productName, r.variationName),
      sku: r.sku,
      unit: r.unit ?? "",
      quantity: Number(r.l.quantity),
      ...asInclusive(r.l),
      discountType: r.l.lineDiscountType,
      isKitchenItem: r.l.isKitchenItem,
      taxCategoryId: r.l.taxCategoryId,
      taxRate: Number(r.l.taxRate),
      note: r.l.note,
    })),
  };
}
export async function deleteDraftAction(id: number) {
  const session = await requirePermission("sale.create");
  const db = await getDb(); const bid = session.business!.id;
  await db.transaction(async (tx) => {
    const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, Number(id)), eq(s.documents.businessId, bid), eq(s.documents.type, "sale"), eq(s.documents.status, "draft"))).for("update");
    if (!d || !canSeeSale(session, d)) return;
    await tx.delete(s.documents).where(eq(s.documents.id, d.id));
    await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "sale", entityId: d.id, action: "draft_deleted", changes: { grandTotal: d.grandTotal } });
  });
  revalidatePath("/pos"); revalidatePath("/sales"); return { ok: true };
}

/** What the "Share PDF" button draws: one invoice of the signed-in user's business, dates on the shop's clock. */
export async function invoicePdfData(publicId: string) {
  const session = await requirePermission("sale.view_own");
  const inv = await saleByPublicId(publicId);
  if (!inv || inv.business.id !== session.business!.id) return null;
  const { doc: d, business: b, customer, lines, payments } = inv;
  const shop = await publicShop(b.id, { locationId: d.locationId, contactId: d.contactId });
  const day = new Intl.DateTimeFormat("en-IN", { timeZone: b.timeZone ?? "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });
  return {
    business: { name: b.name, taxLabel: b.taxLabel1 ?? "GSTIN", taxNumber: b.taxNumber1 ?? null },
    shop: shop ? { name: shop.name, mobile: shop.mobile, email: shop.email, address: shop.address } : null,
    customer: customer ? { name: customer.displayName, mobile: customer.mobile, taxNumber: customer.taxNumber } : null,
    docNo: d.docNo ?? `#${d.id}`, date: day.format(new Date(d.docDate)), status: d.status,
    lines: lines.map((l) => ({ name: l.variation ? `${l.name} - ${l.variation}` : l.name, note: l.note ?? null, hsn: l.hsn, qty: String(l.quantity), unit: l.unit, rate: String(l.unitPriceInc), amount: String(l.lineTotal) })),
    subtotal: String(d.subtotal), discount: String(d.discountAmount), roundOff: String(d.roundOff), total: String(d.grandTotal), paid: String(d.paidTotal),
    tax: d.taxBreakup.map((t) => ({ label: `${t.component} ${t.rate}%`, amount: String(t.amount) })),
    payments: payments.map((p) => ({ method: p.method ?? "Payment", date: day.format(new Date(p.paidAt)), amount: String(p.amount) })),
  };
}
export type InvoicePdfData = NonNullable<Awaited<ReturnType<typeof invoicePdfData>>>;

/** For the cancel dialog: what was paid on this invoice and whether the customer has other dues to set it against. */
export async function saleCancelInfo(id: number) {
  const session = await requirePermission("sale.cancel");
  const db = await getDb(); const bid = session.business!.id;
  const [d] = await db.select({ id: s.documents.id, docNo: s.documents.docNo, status: s.documents.status, paidTotal: s.documents.paidTotal, contactId: s.documents.contactId, locationId: s.documents.locationId, createdBy: s.documents.createdBy, customer: s.contacts.displayName, walkIn: s.contacts.isDefault })
    .from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "sale")));
  if (!d || !canSeeSale(session, d)) return null;
  const [o] = d.contactId ? await db.select({ due: sql<string>`coalesce(sum(grand_total - paid_total), 0)` }).from(s.documents)
    .where(and(eq(s.documents.contactId, d.contactId), eq(s.documents.type, "sale"), eq(s.documents.status, "final"), sql`${s.documents.id} <> ${id}`, sql`grand_total - paid_total > 0.005`)) : [{ due: "0" }];
  return { docNo: d.docNo, paid: String(d.paidTotal), customer: d.customer, walkIn: d.walkIn ?? true, otherDue: String(o?.due ?? 0) };
}

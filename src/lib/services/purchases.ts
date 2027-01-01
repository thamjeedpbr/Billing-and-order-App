"use server";
import { shopDaysWhere } from "@/lib/shop-day";
import { splitField } from "@/lib/payments/split";
import { revalidatePath } from "next/cache";
import { and, desc, eq, ilike, inArray, isNull, or, sql, asc } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { editDaysOf, editWindowMessage, inEditWindow } from "@/lib/sale-rules";
import { editWindowSql } from "./edit-window";
import { can, getSession, type Session, assertServerSession } from "@/lib/auth/session";
import type { ActionResult } from "@/lib/validation/common";
import { parseLinesForm, refreshPaid } from "./documents";
import { dealSchema, payWithInvestorsTx } from "./investment-deals";
import { spendWallet, walletBalance, walletPaymentIds } from "./customer-balance";
import { assertOpenPeriod, assertRegistersOpen } from "./period-lock";
import { createPurchaseReturnTx, purchaseReturnSchema } from "./return-post";
import { parseSerialList } from "@/lib/serials";
import { variationPickQuery } from "./variation-pick";
import { resolveLineScan, type LineScan } from "./line-scan";
import { assertSupplierBill, changePurchaseStatusTx, editReceivedPurchaseTx, rewriteOrderedPurchaseTx, purchaseStatusSchema, createPurchaseTx, headerSchema, inMyLocations, payPurchaseTx, receivePurchaseTx, receiveSchema, type SavedPurchase } from "./purchase-post";
import { logEvent } from "@/lib/db/log";
import { spendWalletOnOpenBillsTx } from "./wallet-settle";
import { moneyAmount } from "@/lib/money-input";

/**
 * modules/purchases.md — ONE purchase document: ordered → (partially_received) → received; cancelled.
 * Stock + FIFO layers only on receive; bill/payments any time.
 */
/** Pre-save check from the purchase form (on blur) — same rule as save, read-only. */
export async function checkSupplierBillAction(p: { contactId: number; referenceNo: string; docDate: string; excludeId: number | null }): Promise<string | null> {
  const session = await getSession(); if (!session) return null;
  if (!can(session, "purchase.create") && !can(session, "purchase.update")) return null;
  if (!p.contactId || !p.referenceNo.trim()) return null;
  const db = await getDb();
  try { await db.transaction(async (tx) => { await assertSupplierBill(tx, session, p); }); return null; }
  catch (e) { return e instanceof AppError ? e.message : null; }
}

/**
 * Buy stock (docs/mockups/simple-everyday.html, mock-up 1): the purchase, and in the same transaction
 * - `receiveNow` ("Yes, it is here"): every line received in full, so stock goes up on this one save. Lines that need a
 *   batch number or an expiry date cannot be received without them: the purchase is then left as ordered and
 *   `needsDetails` sends the user to the receive screen to type them.
 * - `payAmount` (Paid now / Part now): one payment to the supplier; the rest stays on their account.
 * - `invest` (Investors, modules/investments.md Phase 2): investors' money pays all or part of it — the same deal as
 *   Pay with investors on a saved purchase, with the rest left owing or paid from the business's money.
 * Either none of it is saved or all of it.
 */
const payOnSave = {
  payAmount: z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(0)).default(0),
  paymentMethodId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()).default(null),
  payAccountId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()).default(null),
  payReferenceNo: z.string().trim().nullable().default(null),
  /** Multi-pay: JSON from the form — several methods adding up to `payAmount`, in place of `paymentMethodId` */
  paySplit: splitField,
  /** JSON from the form: Pay with investors on this save (the deal's fields less the purchase and the date) */
  invest: z.preprocess((v) => { if (v === "" || v == null) return null; if (typeof v !== "string") return v; try { return JSON.parse(v); } catch { return v; } },
    dealSchema.omit({ purchaseId: true, paidAt: true }).nullable()).default(null),
};

export const createPurchase = action({
  schema: headerSchema.extend(payOnSave), permission: "purchase.create",
  run: async ({ payAmount, paymentMethodId, payAccountId, payReferenceNo, paySplit, invest, ...input }, session): Promise<SavedPurchase> => {
    if (input.receiveNow && !can(session, "purchase.receive")) throw new AppError("You are not allowed to bring stock in. Choose \"Not yet, it is coming\" and ask someone who can receive it.");
    if (payAmount > 0 && !(can(session, "purchase.add_payment") && can(session, "payment.pay_supplier"))) throw new AppError("You are not allowed to pay suppliers. Choose Pay later.");
    if (payAmount > 0 && !paymentMethodId && !paySplit) throw new AppError("Pick how it was paid", "paymentMethodId");
    if (invest) {
      // the module, the investments right and paying suppliers (the deal pays the supplier) — the same rule as on a saved purchase
      if (!can(session, "investments.invest") || !(can(session, "purchase.add_payment") && can(session, "payment.pay_supplier"))) throw new AppError("You are not allowed to pay with investors' money. Choose another way of paying.");
      if (payAmount > 0) throw new AppError("Pay either with investors' money or now — the rest of an investors' payment is set in the same step.");
    }
    const db = await getDb();
    const saved = await db.transaction(async (tx) => {
      const p = await createPurchaseTx(tx, session, input, { amount: payAmount, paymentMethodId, accountId: payAccountId, referenceNo: payReferenceNo, split: paySplit });
      if (!invest) return p;
      const deal = await payWithInvestorsTx(tx, session, { ...invest, purchaseId: p.id, paidAt: input.docDate });
      return { ...p, dealNo: deal.dealNo };
    });
    if (invest) { revalidatePath("/investments", "layout"); revalidatePath("/contacts", "layout"); }
    return saved;
  },
});

export const updatePurchase = action({
  schema: headerSchema.extend({ id: z.coerce.number().int() }), permission: "purchase.update",
  run: async ({ id, ...input }, session) => {
    const db = await getDb();
    return db.transaction(async (tx) => {
      const doc = (await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, session.business!.id), eq(s.documents.type, "purchase"))).for("update"))[0];
      if (!doc || !inMyLocations(session, doc.locationId)) throw new AppError("Purchase not found");
      // fully received: stock out, rewrite, stock in again — one step (purchase-post.ts editReceivedPurchaseTx)
      if (doc.status === "received") return editReceivedPurchaseTx(tx, session, doc, input);
      if (doc.status !== "ordered") throw new AppError(doc.status === "partially_received" ? "Part-received purchases can't be edited. Revert the receipt first, or receive the rest." : "A cancelled purchase can't be edited.");
      const totals = await rewriteOrderedPurchaseTx(tx, session, id, input);
      await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "purchase", entityId: id, action: "updated", changes: { grandTotal: totals.grandTotal } });
      return { id, docNo: doc.docNo };
    });
  },
});

export async function purchaseFormAction(id: number | null, _prev: ActionResult<SavedPurchase> | null, fd: FormData): Promise<ActionResult<SavedPurchase>> {
  const { lines, other } = parseLinesForm(fd);
  const input = {
    contactId: fd.get("contactId"), locationId: fd.get("locationId"), docDate: fd.get("docDate"), expectedAt: fd.get("expectedAt") || null, referenceNo: fd.get("referenceNo") || null, notes: fd.get("notes") || null,
    discountType: fd.get("discountType") || null, discountValue: fd.get("discountValue"), shippingCharges: fd.get("shippingCharges"), otherCharges: other,
    lines: lines.map((l) => ({ variationId: l.variationId, description: l.description || null, quantity: l.quantity, unitPrice: l.unitPrice, priceMode: l.priceMode || "exclusive", discountType: l.discountType || null, discountValue: l.discountValue, taxCategoryId: l.taxCategoryId || null, sellPriceInc: l.sellPriceInc || null, note: l.note || null })),
    receiveNow: fd.get("receiveNow") === "on",
  };
  const res: ActionResult<SavedPurchase> = id ? await updatePurchase({ ...input, id })
    : await createPurchase({ ...input, payAmount: fd.get("payAmount"), paymentMethodId: fd.get("paymentMethodId") || null, payAccountId: fd.get("payAccountId") || null, payReferenceNo: fd.get("payReferenceNo") || null, paySplit: fd.get("paySplit"), invest: fd.get("invest") || null });
  if (res.ok) { revalidatePath("/purchases"); revalidatePath(`/purchases/${res.data.id}`); if (res.data.received) { revalidatePath("/inventory", "layout"); revalidatePath("/contacts", "layout"); } }
  return res;
}

// ---------- receive ----------
export const receivePurchase = action({
  schema: receiveSchema, permission: "purchase.receive",
  run: async (input, session) => {
    const db = await getDb();
    return db.transaction((tx) => receivePurchaseTx(tx, session, input));
  },
});

export async function receiveFormAction(id: number, _prev: ActionResult<{ id: number; status: string; untracked: string[] }> | null, fd: FormData): Promise<ActionResult<{ id: number; status: string; untracked: string[] }>> {
  const { lines } = parseLinesForm(fd);
  const res = await receivePurchase({ id, receivedAt: fd.get("receivedAt"), lines: lines.map((l) => ({ lineId: l.lineId, quantity: l.quantity || 0, unitCost: l.unitCost || null, lotNumber: l.lotNumber || null, mfgDate: l.mfgDate || null, expiryDate: l.expiryDate || null, updateSellPrice: l.updateSellPrice || null, serials: l.serials ? parseSerialList(String(l.serials)) : undefined })) });
  if (res.ok) { revalidatePath("/purchases"); revalidatePath(`/purchases/${id}`); revalidatePath("/inventory/stock"); }
  return res;
}

/** received → ordered (undo receipt) or → cancelled. Blocked if any received batch is consumed. */
export const changePurchaseStatus = action({
  schema: purchaseStatusSchema, permission: "purchase.update_status",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction(async (tx) => {
      // Settings › Business "Edit / delete bills for (days)": once stock is in, undoing the receipt or cancelling only inside the window
      const [cur] = await tx.select({ status: s.documents.status, finalisedAt: s.documents.finalisedAt, docDate: s.documents.docDate }).from(s.documents)
        .where(and(eq(s.documents.id, input.id), eq(s.documents.businessId, session.business!.id), eq(s.documents.type, "purchase")));
      const days = editDaysOf(session);
      if (cur && (cur.status === "received" || cur.status === "partially_received") && !inEditWindow(cur.finalisedAt ?? cur.docDate, days)) throw new AppError(editWindowMessage(days, "purchase"), undefined, "CONFLICT");
      return changePurchaseStatusTx(tx, session, input);
    });
    revalidatePath("/purchases"); revalidatePath(`/purchases/${input.id}`); revalidatePath("/inventory/stock");
    return r;
  },
});

// ---------- supplier payment against this purchase ----------
const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());
const PAY_LINE = { amount: moneyAmount("Amount must be > 0"), paymentMethodId: z.coerce.number().int(), accountId: optInt, referenceNo: z.string().trim().nullable().default(null) };

export const addPurchasePayment = action({
  schema: z.object({ id: z.coerce.number().int(), ...PAY_LINE, paidAt: z.string().min(1), note: z.string().trim().nullable().default(null) }),
  permission: "purchase.add_payment",
  run: async ({ id, ...line }, session) => {
    const db = await getDb();
    const pid = await db.transaction((tx) => payPurchaseTx(tx, session, id, line));
    revalidatePath(`/purchases/${id}`); revalidatePath("/purchases");
    return { id: pid };
  },
});

/** Split payment from the payment sheet (cash + UPI …): every line or none. The supplier's wallet (our advance) goes first. */
export const addPurchasePayments = action({
  schema: z.object({ id: z.coerce.number().int(), paidAt: z.string().min(1), lines: z.array(z.object(PAY_LINE)).default([]),
    /** from the supplier's wallet (money we paid them ahead) — no new money leaves */
    walletAmount: z.coerce.number().min(0).default(0) })
    .refine((v) => v.lines.length > 0 || v.walletAmount > 0, { message: "Enter an amount", path: ["lines"] }),
  permission: "purchase.add_payment",
  run: async ({ id, paidAt, lines, walletAmount }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    const r = await db.transaction(async (tx) => {
      let wallet = new Decimal(0);
      if (walletAmount > 0) {
        const [doc] = await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "purchase"))).for("update");
        if (!doc || doc.status === "cancelled" || !doc.contactId) throw new AppError("Purchase not found");
        if (!can(session, "location.access_all") && doc.locationId && !session.locationIds.includes(doc.locationId)) throw new AppError("Purchase not found");
        wallet = await spendWallet(tx, doc.contactId, id, walletAmount, "supplier");
        await refreshPaid(tx, id);
        await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "purchase", entityId: id, action: "paid_from_wallet", changes: { amount: wallet.toFixed(2) } });
      }
      const out: number[] = []; for (const l of lines) out.push(await payPurchaseTx(tx, session, id, { ...l, paidAt, note: null }));
      return { ids: out, wallet };
    });
    revalidatePath(`/purchases/${id}`); revalidatePath("/purchases");
    return { ids: r.ids, total: lines.reduce((a, l) => a.plus(l.amount), r.wallet).toFixed(2), wallet: r.wallet.toFixed(2) };
  },
});

/** Settle the supplier's open purchases from their wallet (our advances), oldest first. No new money leaves. */
export const payOpenPurchasesFromWallet = action({
  schema: z.object({ contactId: z.coerce.number().int() }), permission: "purchase.add_payment",
  run: async ({ contactId }, session) => {
    const db = await getDb();
    const r = await db.transaction(async (tx) => {
      const { total, bills } = await spendWalletOnOpenBillsTx(tx, session, contactId, "supplier");
      if (total.lte(0.004)) throw new AppError("Nothing to settle — the wallet is empty or there are no unpaid purchases");
      return { total: total.toFixed(2), bills };
    });
    revalidatePath(`/contacts/${contactId}`); revalidatePath("/purchases");
    return r;
  },
});

/** For the Cancel purchase dialog: what was paid on it, the supplier, and what else we still owe them. */
export async function purchaseCancelInfo(id: number) {
  const session = await getSession();
  if (!session?.business || !can(session, "purchase.update_status") || !can(session, "purchase.delete")) return null;
  const db = await getDb(); const bid = session.business.id;
  const [d] = await db.select({ docNo: s.documents.docNo, status: s.documents.status, locationId: s.documents.locationId, paidTotal: s.documents.paidTotal, contactId: s.documents.contactId, supplier: s.contacts.displayName })
    .from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "purchase")));
  if (!d || !inMyLocations(session, d.locationId)) return null;
  const [o] = d.contactId ? await db.select({ due: sql<string>`coalesce(sum(grand_total - paid_total), 0)` }).from(s.documents)
    .where(and(eq(s.documents.businessId, bid), eq(s.documents.contactId, d.contactId), eq(s.documents.type, "purchase"), inArray(s.documents.status, ["received", "partially_received"]), sql`${s.documents.id} <> ${id}`, sql`grand_total - paid_total > 0.005`)) : [{ due: "0" }];
  return { docNo: d.docNo ?? `#${id}`, status: d.status, paid: String(d.paidTotal), supplier: d.supplier, hasSupplier: !!d.contactId, otherDue: String(o?.due ?? 0) };
}

/** A supplier's wallet (money we paid them ahead) for the pay sheet. */
export async function supplierWallet(contactId: number): Promise<string> {
  const session = await getSession();
  if (!session?.business || !((can(session, "purchase.add_payment") && can(session, "payment.pay_supplier")) || can(session, "purchase.create"))) return "0";
  const db = await getDb();
  const [c] = await db.select({ id: s.contacts.id }).from(s.contacts).where(and(eq(s.contacts.id, Number(contactId)), eq(s.contacts.businessId, session.business.id)));
  if (!c) return "0";
  return (await walletBalance(db, Number(contactId), "supplier")).toFixed(2);
}

export const deletePayment = action({
  schema: z.object({ paymentId: z.coerce.number().int(), reason: z.string().trim().min(3, "Say why it is removed").max(300) }), permission: "purchase.delete_payment",
  run: async ({ paymentId, reason }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      // row locks: two removes of the same payment, or a remove racing a new payment on the bill, run one after the other
      const [p] = await tx.select().from(s.payments).where(and(eq(s.payments.id, paymentId), eq(s.payments.businessId, bid), isNull(s.payments.deletedAt))).for("update");
      if (!p) throw new AppError("Payment not found");
      if (!inEditWindow(p.createdAt, editDaysOf(session))) throw new AppError(editWindowMessage(editDaysOf(session), "payment"), undefined, "CONFLICT");
      await tx.select({ id: s.documents.id }).from(s.documents)
        .where(sql`${s.documents.id} in (select document_id from payment_allocations where payment_id = ${paymentId})`).orderBy(s.documents.id).for("update");
      await assertOpenPeriod(tx, bid, p.paidAt, { id: p.locationId, existing: true });
      // a payment entered on a receipt / payment voucher (Money window, Pay supplier) is undone with its voucher, which
      // keeps the voucher's total and number honest
      if (p.voucherId) {
        const [v] = await tx.select({ docNo: s.moneyVouchers.docNo }).from(s.moneyVouchers).where(eq(s.moneyVouchers.id, p.voucherId));
        throw new AppError(`This payment is on voucher ${v?.docNo ?? `#${p.voucherId}`} — cancel the voucher in the Money window instead`);
      }
      // the investors' part of a purchase goes with its deal (modules/investments.md Phase 2)
      const [deal] = await tx.select({ dealNo: s.investmentDeals.dealNo }).from(s.investmentDeals).where(and(eq(s.investmentDeals.paymentId, paymentId), sql`${s.investmentDeals.status} <> 'cancelled'`));
      if (deal) throw new AppError(`This is the investors' money (${deal.dealNo}) — use Undo investment on the purchase instead`);
      const allocs = await tx.select({ documentId: s.paymentAllocations.documentId, type: s.documents.type }).from(s.paymentAllocations).innerJoin(s.documents, eq(s.documents.id, s.paymentAllocations.documentId)).where(eq(s.paymentAllocations.paymentId, paymentId));
      // purchase.delete_payment covers money paid to suppliers only — never a customer's receipt.
      if (p.direction !== "out" || p.isRefund || allocs.some((a) => a.type !== "purchase")) throw new AppError("Only payments made on purchases can be removed here");
      // Taken from the wallet (an earlier advance) or only partly used on these purchases: take it off them and it is
      // the supplier's advance again — the payment itself (and the cash / bank book) stays.
      const fromWallet: number[] = [];
      for (const a of allocs) if ((await walletPaymentIds(tx, a.documentId)).has(paymentId)) fromWallet.push(a.documentId);
      // money a short receipt held back from a bill (purchase-post.ts settleOverpayment) is no longer that bill's to take back
      await tx.execute(sql`update documents set meta = jsonb_set(meta, '{heldBack}', coalesce((select jsonb_agg(e) from jsonb_array_elements(meta->'heldBack') e where (e->>'paymentId')::bigint <> ${paymentId}), '[]'::jsonb))
        where business_id = ${bid} and type = 'purchase' and meta->'heldBack' @> ${JSON.stringify([{ paymentId }])}::jsonb`);
      const usedHere = (await tx.select({ n: sql<string>`coalesce(sum(amount), 0)` }).from(s.paymentAllocations).where(eq(s.paymentAllocations.paymentId, paymentId)))[0]?.n ?? "0";
      // Part of it settled the supplier's opening balance: only the purchase part comes off (to the wallet) — deleting
      // the payment would silently make the opening balance owed again.
      if (fromWallet.length || new Decimal(p.openingAmount).gt(0.004) || new Decimal(p.amount).minus(p.openingAmount).minus(usedHere).gt(0.004)) {
        await tx.delete(s.paymentAllocations).where(eq(s.paymentAllocations.paymentId, paymentId));
        for (const d of fromWallet) await tx.execute(sql`update documents set meta = jsonb_set(meta, '{walletPaid}', coalesce((select jsonb_agg(e) from jsonb_array_elements(meta->'walletPaid') e where (e->>'paymentId')::bigint <> ${paymentId}), '[]'::jsonb)) where id = ${d}`);
        for (const a of allocs) { await refreshPaid(tx, a.documentId); revalidatePath(`/purchases/${a.documentId}`); }
        await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "payment", entityId: paymentId, action: "back_to_wallet", changes: { purchases: allocs.map((a) => a.documentId), reason } });
        return { ok: true, backToWallet: true };
      }
      // the payment itself goes: never out from under a register whose drawer was already counted
      await assertRegistersOpen(tx, bid, [paymentId]);
      await tx.delete(s.paymentAllocations).where(eq(s.paymentAllocations.paymentId, paymentId));
      await tx.update(s.payments).set({ deletedAt: new Date() }).where(eq(s.payments.id, paymentId));
      for (const a of allocs) { await refreshPaid(tx, a.documentId); revalidatePath(`/purchases/${a.documentId}`); }
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "payment", entityId: paymentId, action: "deleted", changes: { reason, amount: p.amount } });
      return { ok: true, backToWallet: false };
    });
  },
});

// ---------- queries ----------
export async function purchaseKpis(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const kpi = await db.select({ open: sql<string>`coalesce(sum(grand_total) filter (where status in ('ordered','partially_received')), 0)`, due: sql<string>`coalesce(sum(grand_total - paid_total) filter (where status <> 'cancelled'), 0)`, openCount: sql<number>`count(*) filter (where status in ('ordered','partially_received'))` })
    .from(s.documents).where(and(eq(s.documents.businessId, bid), eq(s.documents.type, "purchase"),
      can(session, "location.access_all") ? undefined : inArray(s.documents.locationId, session.locationIds.length ? session.locationIds : [-1]))); // own shops, like the list
  return { open: kpi[0]!.open, due: kpi[0]!.due, openCount: Number(kpi[0]!.openCount) };
}

export type PurchaseListQuery = { search?: string; status?: string; payment?: string; page?: number; pageSize?: number; sort?: string; contactId?: number; from?: string; to?: string };

/** Filters shared by the purchase list and its item-wise view (expects `contacts` joined; `items` also searches product names). */
function purchaseListWhere(session: Session, q: PurchaseListQuery, items = false) {
  const conds = [eq(s.documents.businessId, session.business!.id), eq(s.documents.type, "purchase")];
  if (q.status && q.status !== "all") conds.push(q.status === "open" ? inArray(s.documents.status, ["ordered", "partially_received"]) : eq(s.documents.status, q.status));
  // `owing` = not paid and part paid together; a cancelled purchase is owed nothing
  if (q.payment && q.payment !== "all") conds.push(and(q.payment === "owing" ? inArray(s.documents.paymentStatus, ["due", "partial"]) : eq(s.documents.paymentStatus, q.payment), sql`${s.documents.status} <> 'cancelled'`)!);
  if (q.contactId) conds.push(eq(s.documents.contactId, q.contactId));
  if (q.from || q.to) conds.push(shopDaysWhere(session.business, sql`${s.documents.docDate}`, q.from, q.to));
  if (!can(session, "location.access_all")) conds.push(inArray(s.documents.locationId, session.locationIds.length ? session.locationIds : [-1]));
  if (q.search) conds.push(or(ilike(s.documents.docNo, `%${q.search}%`), ilike(s.documents.referenceNo, `%${q.search}%`), ilike(s.contacts.displayName, `%${q.search}%`),
    ...(items ? [ilike(s.products.name, `%${q.search}%`), ilike(s.documentLines.description, `%${q.search}%`)] : []))!);
  return and(...conds);
}
const PURCHASE_SORT = { id: s.documents.id, date: s.documents.docDate, total: s.documents.grandTotal, supplier: s.contacts.displayName };
const purchaseSortCol = (sort?: string) => PURCHASE_SORT[(sort ?? "-id").replace(/^-/, "") as keyof typeof PURCHASE_SORT] ?? s.documents.id;

/** How many purchases each payment tab of the list holds, under the list's other filters (search, dates, stock). */
export async function purchasePaymentCounts(session: Session, q: PurchaseListQuery) {
  assertServerSession(session);
  const db = await getDb();
  const rows = await db.select({ p: s.documents.paymentStatus, n: sql<number>`count(*)`, live: sql<number>`count(*) filter (where ${s.documents.status} <> 'cancelled')` })
    .from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(purchaseListWhere(session, { ...q, payment: "all" }))
    .groupBy(s.documents.paymentStatus);
  const out = { all: 0, paid: 0, due: 0, partial: 0, owing: 0 } as Record<string, number> & { all: number };
  for (const r of rows) { out.all += Number(r.n); if (r.p && r.p in out) out[r.p] = (out[r.p] ?? 0) + Number(r.live); }
  out.owing = (out.due ?? 0) + (out.partial ?? 0);
  return out;
}

/** The tiles above the list once it is filtered: the purchases in the list, added up (cancelled ones only when the list shows just those). `items` as in saleListKpis. */
export async function purchaseListKpis(session: Session, q: PurchaseListQuery, items = false) {
  assertServerSession(session);
  const db = await getDb();
  const ids = items && q.search
    ? db.selectDistinct({ id: s.documents.id }).from(s.documents).innerJoin(s.documentLines, eq(s.documentLines.documentId, s.documents.id)).innerJoin(s.products, eq(s.products.id, s.documentLines.productId))
      .leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(purchaseListWhere(session, q, true))
    : db.select({ id: s.documents.id }).from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(purchaseListWhere(session, q));
  const counted = q.status === "cancelled" ? sql`true` : sql`status <> 'cancelled'`;
  const [r] = await db.select({
    count: sql<number>`count(*) filter (where ${counted})`,
    total: sql<string>`coalesce(sum(grand_total) filter (where ${counted}), 0)`,
    paid: sql<string>`coalesce(sum(paid_total) filter (where status <> 'cancelled'), 0)`,
    due: sql<string>`coalesce(sum(grand_total - paid_total) filter (where status <> 'cancelled'), 0)`,
    open: sql<string>`coalesce(sum(grand_total) filter (where status in ('ordered', 'partially_received')), 0)`,
    openCount: sql<number>`count(*) filter (where status in ('ordered', 'partially_received'))`,
  }).from(s.documents).where(inArray(s.documents.id, ids));
  return { count: Number(r!.count), total: r!.total, paid: r!.paid, due: r!.due, open: r!.open, openCount: Number(r!.openCount) };
}

export async function listPurchases(session: Session, q: PurchaseListQuery & { noCount?: boolean }) {
  assertServerSession(session);
  const db = await getDb();
  const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 25;
  const where = purchaseListWhere(session, q);
  const col = purchaseSortCol(q.sort);
  const inWindow = editWindowSql(editDaysOf(session));
  const noReturn = sql`not exists (select 1 from documents rr where rr.parent_id = ${s.documents.id} and rr.type = 'purchase_return' and rr.status <> 'cancelled')`;
  const rows = await db.select({
    id: s.documents.id, docNo: s.documents.docNo, referenceNo: s.documents.referenceNo, docDate: s.documents.docDate, expectedAt: s.documents.expectedAt, status: s.documents.status, paymentStatus: s.documents.paymentStatus,
    grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal, supplier: s.contacts.displayName, supplierMobile: s.contacts.mobile, location: s.locations.name, locationId: s.documents.locationId, contactId: s.documents.contactId,
    // received goods not yet sent back (drives the list's Return action)
    returnable: sql<boolean>`exists (select 1 from document_lines rl where rl.document_id = ${s.documents.id} and coalesce(rl.quantity_received, 0) > rl.quantity_returned)`,
    lineCount: sql<number>`(select count(*) from document_lines dl where dl.document_id = ${s.documents.id})`,
    // Delete (cancel) on the list: an order not yet in any time; once stock is in, only inside the edit window and with no open return (changePurchaseStatus re-checks)
    // Edit on the list: an order any time; a fully received purchase inside the edit window with none of its stock used and no open return (editReceivedPurchaseTx re-checks)
    editable: sql<boolean>`(${s.documents.status} = 'ordered' or (${s.documents.status} = 'received' and ${inWindow} and ${noReturn}
      and not exists (select 1 from stock_layers sl where sl.source_document_id = ${s.documents.id} and sl.qty_remaining < sl.qty_in)))`,
    cancellable: sql<boolean>`(${s.documents.status} = 'ordered' or (${s.documents.status} in ('received', 'partially_received') and ${inWindow} and ${noReturn}))`,
  }).from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).leftJoin(s.locations, eq(s.locations.id, s.documents.locationId))
    .where(where).orderBy(q.sort?.startsWith("-") || !q.sort ? desc(col) : asc(col), desc(s.documents.id) /* tiebreak: stable pages */).limit(pageSize).offset((page - 1) * pageSize);
  const cnt = q.noCount ? [{ n: -1 }] : await db.select({ n: sql<number>`count(*)` }).from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(where);
  return { rows, total: Number(cnt[0]?.n ?? 0), page, pageSize };
}

/**
 * Item-wise view of the purchase list: one row per line, same filters as listPurchases. Lines of one purchase stay
 * together; `first` marks a purchase's first line so the grid prints its header once.
 */
export async function listPurchaseLines(session: Session, q: PurchaseListQuery) {
  assertServerSession(session);
  const db = await getDb();
  const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 25;
  const where = purchaseListWhere(session, q, true);
  const col = purchaseSortCol(q.sort);
  const [rows, cnt] = await Promise.all([
    db.select({
      lineId: s.documentLines.id, id: s.documents.id, docNo: s.documents.docNo, referenceNo: s.documents.referenceNo, docDate: s.documents.docDate, status: s.documents.status,
      paymentStatus: s.documents.paymentStatus, grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal, party: s.contacts.displayName,
      product: sql<string>`coalesce(nullif(${s.documentLines.description}, ''), ${s.products.name})`, variation: s.variations.name, sku: s.variations.sku, unit: s.units.shortName,
      quantity: s.documentLines.quantity, quantityOrdered: s.documentLines.quantityOrdered, quantityReceived: s.documentLines.quantityReceived, lotNumber: s.documentLines.lotNumber,
      unitPriceInc: s.documentLines.unitPriceInc, taxRate: s.documentLines.taxRate, lineTotal: s.documentLines.lineTotal,
      // first line *among the matching ones* (a search can skip line 1); the window runs before LIMIT, so it holds across pages
    first: sql<boolean>`row_number() over (partition by ${s.documents.id} order by ${s.documentLines.lineNo}) = 1`,
      lineCount: sql<number>`(select count(*)::int from document_lines x where x.document_id = ${s.documents.id})`,
    }).from(s.documentLines).innerJoin(s.documents, eq(s.documents.id, s.documentLines.documentId))
      .innerJoin(s.products, eq(s.products.id, s.documentLines.productId)).innerJoin(s.variations, eq(s.variations.id, s.documentLines.variationId))
      .leftJoin(s.units, eq(s.units.id, s.products.unitId)).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId))
      .where(where).orderBy(q.sort?.startsWith("-") || !q.sort ? desc(col) : asc(col), desc(s.documents.id), asc(s.documentLines.lineNo)).limit(pageSize).offset((page - 1) * pageSize),
    db.select({ n: sql<number>`count(*)` }).from(s.documentLines).innerJoin(s.documents, eq(s.documents.id, s.documentLines.documentId))
      .innerJoin(s.products, eq(s.products.id, s.documentLines.productId)).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(where),
  ]);
  return { rows, total: Number(cnt[0]?.n ?? 0), page, pageSize };
}

export async function getPurchase(session: Session, id: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const doc = await db.query.documents.findFirst({ where: and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "purchase")) });
  if (!doc || !inMyLocations(session, doc.locationId)) return null;
  const [lines, supplier, location, pays, createdBy] = await Promise.all([
    db.select({ l: s.documentLines, productName: s.products.name, variationName: s.variations.name, sku: s.variations.sku, unit: s.units.shortName, trackBatches: s.products.trackBatches, trackExpiry: s.products.trackExpiry, serialised: s.products.enableSerialNumbers, taxCategory: s.taxCategories.name, currentSell: s.variations.sellPriceInc, manageStock: s.products.manageStock,
      // received, but nothing went into stock for this line (the product didn't track stock then)
      notInStock: sql<boolean>`(coalesce(${s.documentLines.quantityReceived}, 0) > 0 and ${s.products.sku} not like 'CUSTOM-%' and not exists (select 1 from stock_movements m where m.document_line_id = ${s.documentLines.id}))` })
      .from(s.documentLines).innerJoin(s.products, eq(s.products.id, s.documentLines.productId)).innerJoin(s.variations, eq(s.variations.id, s.documentLines.variationId))
      .leftJoin(s.units, eq(s.units.id, s.products.unitId)).leftJoin(s.taxCategories, eq(s.taxCategories.id, s.documentLines.taxCategoryId))
      .where(eq(s.documentLines.documentId, id)).orderBy(s.documentLines.lineNo),
    doc.contactId ? db.query.contacts.findFirst({ where: eq(s.contacts.id, doc.contactId) }) : Promise.resolve(null),
    doc.locationId ? db.query.locations.findFirst({ where: eq(s.locations.id, doc.locationId) }) : Promise.resolve(null),
    db.select({ p: s.payments, method: s.paymentMethods.name, account: s.paymentAccounts.name, amount: s.paymentAllocations.amount, by: s.users.firstName })
      .from(s.paymentAllocations).innerJoin(s.payments, eq(s.payments.id, s.paymentAllocations.paymentId)).leftJoin(s.paymentMethods, eq(s.paymentMethods.id, s.payments.paymentMethodId)).leftJoin(s.paymentAccounts, eq(s.paymentAccounts.id, s.payments.accountId)).leftJoin(s.users, eq(s.users.id, s.payments.createdBy))
      .where(and(eq(s.paymentAllocations.documentId, id), isNull(s.payments.deletedAt))).orderBy(desc(s.payments.paidAt)),
    db.query.users.findFirst({ where: eq(s.users.id, doc.createdBy) }),
  ]);
  return { ...doc, lines, supplier: supplier ?? null, location: location ?? null, payments: pays, createdByName: createdBy ? `${createdBy.firstName} ${createdBy.lastName ?? ""}`.trim() : "" };
}

/** Product search for line editors: variations with the fields a purchase/sale line needs. */
export async function searchVariations(session: Session, q: string, limit = 15) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const term = `%${q.trim()}%`;
  return variationPickQuery(db, bid, q.trim() ? or(ilike(s.products.name, term), ilike(s.products.nameAr, term), sql`(${s.variations.name} <> 'DEFAULT' and ${s.variations.name} ilike ${term})`, ilike(s.variations.sku, term), eq(s.variations.barcode, q.trim())) : undefined)
    // a scan lands on its item first: the exact barcode, then the exact SKU (any letter case), then by name
    .orderBy(sql`case when ${s.variations.barcode} = ${q.trim()} then 0 when lower(${s.variations.sku}) = lower(${q.trim()}) then 1 else 2 end`, s.products.name, sql`${s.variations.baseVariationId} is not null`, s.variations.id).limit(limit);
}
/** Who may use the line search: "costs" (buys / counts stock — sees cost prices), "sell" (sale lines, no costs) or null. */
function lineSearchAccess(session: Session): "costs" | "sell" | null {
  if (["purchase.create", "purchase.update", "stock.adjust.create", "stock.transfer.create", "product.opening_stock", "manufacturing.recipe.create", "manufacturing.production.create"].some((k) => can(session, k))) return "costs";
  return ["sale.create", "sale.update", "sales_order.create"].some((k) => can(session, k)) ? "sell" : null;
}
export async function searchVariationsAction(q: string) {
  // returns purchase prices — for the people who buy / count stock, not every login
  const { requireSession } = await import("@/lib/auth/session");
  const session = await requireSession();
  const access = lineSearchAccess(session);
  // people who only sell get the same search for their invoice lines, minus the cost prices
  if (!access) return [];
  const rows = await searchVariations(session, q);
  return access === "costs" ? rows : rows.map((r) => ({ ...r, purchasePriceExc: "0", stockFromRate: null }));
}
/** Phones' "Add items" list (docs/24 §4): products to tap, by category and search, 40 at a time, with what is in stock in the user's shops. */
export async function browseVariationsAction(opts: { q?: string; categoryId?: number | null; page?: number; locationId?: number | null }) {
  const { requireSession } = await import("@/lib/auth/session");
  const session = await requireSession();
  const access = lineSearchAccess(session);
  if (!access) return { rows: [], more: false };
  const db = await getDb(); const bid = session.business!.id;
  const q = String(opts?.q ?? "").trim().slice(0, 100), cat = Number(opts?.categoryId) || 0, loc = Number(opts?.locationId) || 0, page = Math.max(1, Math.min(500, Number(opts?.page) || 1)), size = 40;
  const term = `%${q}%`;
  const found = await variationPickQuery(db, bid, and(
    q ? or(ilike(s.products.name, term), ilike(s.products.nameAr, term), sql`(${s.variations.name} <> 'DEFAULT' and ${s.variations.name} ilike ${term})`, ilike(s.variations.sku, term), eq(s.variations.barcode, q)) : undefined,
    cat ? sql`${s.products.categoryId} in (select id from categories where business_id = ${bid} and (id = ${cat} or parent_id = ${cat}))` : undefined,
  )).orderBy(s.products.name, s.variations.id).limit(size + 1).offset((page - 1) * size);
  const rows = found.slice(0, size);
  const ids = rows.map((r) => r.variationId);
  const mine = can(session, "location.access_all") ? null : session.locationIds;
  const locs = loc && (!mine || mine.includes(loc)) ? [loc] : mine;
  const stock = ids.length && (!locs || locs.length) ? await db.select({ id: s.stockLevels.variationId, qty: sql<string>`sum(${s.stockLevels.qtyOnHand})` }).from(s.stockLevels)
    .innerJoin(s.locations, and(eq(s.locations.id, s.stockLevels.locationId), eq(s.locations.businessId, bid)))
    .where(and(inArray(s.stockLevels.variationId, ids), locs ? inArray(s.stockLevels.locationId, locs) : undefined)).groupBy(s.stockLevels.variationId) : [];
  const onHand = new Map(stock.map((x) => [x.id, x.qty]));
  return { more: found.length > size, rows: rows.map((r) => ({ ...r, ...(access === "costs" ? {} : { purchasePriceExc: "0", stockFromRate: null }), onHand: r.manageStock ? onHand.get(r.variationId) ?? "0" : null })) };
}
/** The category chips over that list: top categories that have products. */
export async function browseCategoriesAction(): Promise<Array<{ id: number; name: string }>> {
  const { requireSession } = await import("@/lib/auth/session");
  const session = await requireSession();
  if (!lineSearchAccess(session)) return [];
  const db = await getDb(); const bid = session.business!.id;
  return db.select({ id: s.categories.id, name: s.categories.name }).from(s.categories)
    .where(and(eq(s.categories.businessId, bid), isNull(s.categories.parentId), isNull(s.categories.deletedAt),
      sql`exists (select 1 from products p join categories c on c.id = p.category_id where p.business_id = ${bid} and p.deleted_at is null and p.is_active and (c.id = ${s.categories.id} or c.parent_id = ${s.categories.id}))`))
    .orderBy(s.categories.sortOrder, s.categories.name).limit(40);
}
/**
 * Enter / camera scan in a sale or purchase line grid (modules/products.md §Scanning): the same order as the POS —
 * exact barcode, exact SKU, weighing-scale label (with its quantity), then (sale) an IMEI / serial at `locationId`.
 * null = not a code; the grid falls back to the name search.
 */
export async function scanLineAction(code: string, opts: { kind: "sale" | "purchase"; locationId?: number | null; priceGroupId?: number | null }): Promise<LineScan | null> {
  const { requireSession } = await import("@/lib/auth/session");
  const session = await requireSession();
  const access = lineSearchAccess(session);
  if (!access || typeof code !== "string" || code.length > 128) return null;
  const kind = opts?.kind === "purchase" ? "purchase" : "sale";
  if (kind === "purchase" && access !== "costs") return null;
  const r = await resolveLineScan(session, code, { kind, locationId: Number(opts?.locationId) || null, priceGroupId: Number(opts?.priceGroupId) || null });
  if (r && "variation" in r && access !== "costs") return { ...r, variation: { ...r.variation, purchasePriceExc: "0", stockFromRate: null } };
  return r;
}

/** The line for a product just made from the purchase form (NewItemModal): its main item, like a picked one. */
export async function purchaseLineProductAction(productId: number) {
  const { requireSession } = await import("@/lib/auth/session");
  const session = await requireSession();
  if (lineSearchAccess(session) !== "costs") return null;
  const db = await getDb();
  const [v] = await variationPickQuery(db, session.business!.id, and(eq(s.products.id, Number(productId) || 0), isNull(s.variations.baseVariationId))).orderBy(s.variations.id).limit(1);
  return v ?? null;
}

// ---------- purchase return (debit note) against a received purchase ----------
export const createPurchaseReturn = action({
  schema: purchaseReturnSchema, permission: "purchase.return.create",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => createPurchaseReturnTx(tx, session, input));
    revalidatePath(`/purchases/${input.purchaseId}`); revalidatePath("/purchases"); revalidatePath("/inventory/stock");
    return r;
  },
});
export async function purchaseReturnFormAction(purchaseId: number, _prev: ActionResult<{ id: number; docNo: string | null }> | null, fd: FormData): Promise<ActionResult<{ id: number; docNo: string | null }>> {
  const { lines } = parseLinesForm(fd);
  return createPurchaseReturn({ purchaseId, docDate: fd.get("docDate"), referenceNo: fd.get("referenceNo") || null, notes: fd.get("notes") || null, lines: lines.map((l) => ({ lineId: l.lineId, quantity: l.quantity || 0, note: l.note || null, serials: l.serials ? parseSerialList(String(l.serials)) : undefined })), refundNow: fd.get("refundNow") === "on", paymentMethodId: fd.get("paymentMethodId") || null, accountId: fd.get("accountId") || null });
}
export async function purchaseReturns(session: Session, purchaseId: number) {
  assertServerSession(session);
  const db = await getDb();
  return db.select({ d: s.documents, lines: sql<number>`(select count(*) from document_lines dl where dl.document_id = documents.id)` }).from(s.documents).where(and(eq(s.documents.businessId, session.business!.id), eq(s.documents.type, "purchase_return"), eq(s.documents.parentId, purchaseId), sql`${s.documents.status} <> 'cancelled'`)).orderBy(desc(s.documents.id));
}

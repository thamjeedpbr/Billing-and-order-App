"use server";
import { revalidatePath } from "next/cache";
import { and, desc, eq, ilike, inArray, isNull, or, sql, asc } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { can, getSession, type Session, assertServerSession } from "@/lib/auth/session";
import type { ActionResult } from "@/lib/validation/common";
import { applyReturnCredit, computeLine, computeTotals, insertDocument, insertLines, parseLinesForm, refreshPaid, taxContextFor, type LineInput } from "./documents";
import { issueStock, receiveStock, reverseDocumentStock, type Tx } from "./stock";
import { getOrCreateCustomProduct, paymentMethodsFor } from "./sale-post";
import { syncVariantPrices } from "./variants";
import { spendWallet, walletBalance, walletPaymentIds } from "./customer-balance";
import { fyRange, normBillNo, supplierBillRule } from "@/lib/supplier-bill";

/** Branch-restricted staff act only on their own locations' purchases. */
const inMyLocations = (session: Session, locationId: number | null) => locationId == null || can(session, "location.access_all") || session.locationIds.includes(locationId);

/**
 * modules/purchases.md — ONE purchase document: ordered → (partially_received) → received; cancelled.
 * Stock + FIFO layers only on receive; bill/payments any time.
 */
const num = (msg = "Invalid number") => z.preprocess((v) => (v === "" || v == null ? "0" : v), z.coerce.number({ message: msg }));
const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());
const lineSchema = z.object({
  variationId: z.coerce.number().int(),                // 0 = custom item (no stock): `description` carries its name
  description: z.string().trim().nullable().default(null),
  quantity: z.coerce.number().positive("Qty must be > 0"),
  unitPrice: num().pipe(z.number().min(0)),
  priceMode: z.enum(["inclusive", "exclusive"]).default("exclusive"),
  discountType: z.enum(["fixed", "percentage"]).nullable().default(null),
  discountValue: num().pipe(z.number().min(0)).default(0),
  taxCategoryId: optInt,
  sellPriceInc: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0).nullable()),
  note: z.string().trim().nullable().default(null),
});
const headerSchema = z.object({
  contactId: z.coerce.number({ message: "Pick a supplier" }).int(),
  locationId: z.coerce.number({ message: "Pick a location" }).int(),
  docDate: z.string().min(1, "Required"),
  expectedAt: z.string().nullable().default(null),
  referenceNo: z.string().trim().nullable().default(null),
  notes: z.string().trim().nullable().default(null),
  discountType: z.enum(["fixed", "percentage"]).nullable().default(null),
  discountValue: num().pipe(z.number().min(0)).default(0),
  shippingCharges: num().pipe(z.number().min(0)).default(0),
  otherCharges: z.array(z.object({ label: z.string().trim(), amount: num().pipe(z.number().min(0)) })).default([]),
  lines: z.array(lineSchema).min(1, "Add at least one line"),
  receiveNow: z.boolean().default(false),
});

async function assertSupplier(tx: Parameters<typeof computeLine>[0], session: Session, contactId: number) {
  const c = await tx.select({ id: s.contacts.id, kind: s.contacts.kind }).from(s.contacts).where(and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, session.business!.id), isNull(s.contacts.deletedAt)));
  if (!c[0] || c[0].kind === "customer") throw new AppError("Pick a supplier", "contactId");
}

/**
 * Supplier's bill no. rule (Settings › Business › Purchases): optionally mandatory, and unique per supplier per
 * financial year. The supplier row is locked so two concurrent saves of the same bill can't both pass.
 */
async function assertSupplierBill(tx: Tx, session: Session, p: { contactId: number; referenceNo: string | null; docDate: string; excludeId: number | null }) {
  const rule = supplierBillRule(session.business!.settings);
  const ref = normBillNo(p.referenceNo);
  if (!ref) { if (rule.required) throw new AppError("Enter the supplier's bill no.", "referenceNo"); return; }
  if (!rule.unique) return;
  await tx.select({ id: s.contacts.id }).from(s.contacts).where(eq(s.contacts.id, p.contactId)).for("update");
  const fy = fyRange(p.docDate, session.business!.fyStartMonth ?? 4);
  const dup = await tx.select({ id: s.documents.id, docNo: s.documents.docNo, docDate: s.documents.docDate }).from(s.documents)
    .where(and(eq(s.documents.businessId, session.business!.id), eq(s.documents.type, "purchase"), eq(s.documents.contactId, p.contactId),
      sql`${s.documents.status} <> 'cancelled'`, sql`lower(trim(${s.documents.referenceNo})) = ${ref}`,
      sql`${s.documents.docDate} >= ${fy.from}::date`, sql`${s.documents.docDate} < ${fy.to}::date`,
      p.excludeId ? sql`${s.documents.id} <> ${p.excludeId}` : undefined)).limit(1);
  if (dup[0]) throw new AppError(`Bill no. ${p.referenceNo!.trim()} is already entered for this supplier in FY ${fy.label} (${dup[0].docNo ?? `#${dup[0].id}`}, ${new Date(dup[0].docDate).toISOString().slice(0, 10)})`, "referenceNo");
}

/** Pre-save check from the purchase form (on blur) — same rule as save, read-only. */
export async function checkSupplierBillAction(p: { contactId: number; referenceNo: string; docDate: string; excludeId: number | null }): Promise<string | null> {
  const session = await getSession(); if (!session) return null;
  if (!can(session, "purchase.create") && !can(session, "purchase.update")) return null;
  if (!p.contactId || !p.referenceNo.trim()) return null;
  const db = await getDb();
  try { await db.transaction(async (tx) => { await assertSupplierBill(tx, session, p); }); return null; }
  catch (e) { return e instanceof AppError ? e.message : null; }
}

async function buildPurchase(tx: Parameters<typeof computeLine>[0], session: Session, input: z.infer<typeof headerSchema>, excludeId: number | null = null) {
  await assertSupplier(tx, session, input.contactId);
  await assertSupplierBill(tx, session, { contactId: input.contactId, referenceNo: input.referenceNo, docDate: input.docDate, excludeId });
  if (!session.locationIds.includes(input.locationId) && !session.permissions.has("location.access_all")) throw new AppError("No access to this location", "locationId");
  const ctx = await taxContextFor(tx, session.business!.id, input.locationId, input.contactId, input.docDate);
  const lines = []; let n = 1;
  for (const l of input.lines) {
    if (l.variationId) { lines.push(await computeLine(tx, ctx, { ...l, description: l.description || null } as LineInput, n++)); continue; }
    const custom = await getOrCreateCustomProduct(tx, session.business!.id);
    lines.push(await computeLine(tx, ctx, { ...l, variationId: custom.variationId, description: l.description || "Custom Item" } as LineInput, n++));
  }
  const totals = computeTotals(lines, { discountType: input.discountType, discountValue: input.discountValue, shippingCharges: input.shippingCharges, otherCharges: input.otherCharges });
  const dd = new Date(input.docDate); if (input.docDate.length <= 10) { const n = new Date(); dd.setHours(n.getHours(), n.getMinutes(), n.getSeconds(), 0); }
  const header = { locationId: input.locationId, contactId: input.contactId, docDate: dd, expectedAt: input.expectedAt || null, referenceNo: input.referenceNo, notes: input.notes };
  return { lines, totals, header };
}

export const createPurchase = action({
  schema: headerSchema, permission: "purchase.create",
  run: async (input, session) => {
    const db = await getDb();
    return db.transaction(async (tx) => {
      const { lines, totals, header } = await buildPurchase(tx, session, input);
      const doc = await insertDocument(tx, session, { type: "purchase", status: "ordered", docType: "purchase", header, lines, totals });
      await tx.insert(s.auditLogs).values({ businessId: session.business!.id, userId: session.user.id, entity: "purchase", entityId: doc.id, action: "created", changes: { docNo: doc.docNo, grandTotal: totals.grandTotal } });
      return { id: doc.id, docNo: doc.docNo };
    });
  },
});

export const updatePurchase = action({
  schema: headerSchema.extend({ id: z.coerce.number().int() }), permission: "purchase.update",
  run: async ({ id, ...input }, session) => {
    const db = await getDb();
    return db.transaction(async (tx) => {
      const doc = (await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, session.business!.id), eq(s.documents.type, "purchase"))).for("update"))[0];
      if (!doc || !inMyLocations(session, doc.locationId)) throw new AppError("Purchase not found");
      if (doc.status !== "ordered") throw new AppError("Only purchases in 'ordered' status can be edited. Revert the receipt first.");
      const { lines, totals, header } = await buildPurchase(tx, session, input, id);
      await tx.update(s.documents).set({ ...header, ...totals, updatedAt: new Date() }).where(eq(s.documents.id, id));
      await tx.delete(s.documentLines).where(eq(s.documentLines.documentId, id));
      await insertLines(tx, session.business!.id, id, lines);
      await refreshPaid(tx, id);
      await tx.insert(s.auditLogs).values({ businessId: session.business!.id, userId: session.user.id, entity: "purchase", entityId: id, action: "updated", changes: { grandTotal: totals.grandTotal } });
      return { id, docNo: doc.docNo };
    });
  },
});

export async function purchaseFormAction(id: number | null, _prev: ActionResult<{ id: number; docNo: string | null }> | null, fd: FormData): Promise<ActionResult<{ id: number; docNo: string | null }>> {
  const { lines, other } = parseLinesForm(fd);
  const input = {
    contactId: fd.get("contactId"), locationId: fd.get("locationId"), docDate: fd.get("docDate"), expectedAt: fd.get("expectedAt") || null, referenceNo: fd.get("referenceNo") || null, notes: fd.get("notes") || null,
    discountType: fd.get("discountType") || null, discountValue: fd.get("discountValue"), shippingCharges: fd.get("shippingCharges"), otherCharges: other,
    lines: lines.map((l) => ({ variationId: l.variationId, description: l.description || null, quantity: l.quantity, unitPrice: l.unitPrice, priceMode: l.priceMode || "exclusive", discountType: l.discountType || null, discountValue: l.discountValue, taxCategoryId: l.taxCategoryId || null, sellPriceInc: l.sellPriceInc || null, note: l.note || null })),
    receiveNow: fd.get("receiveNow") === "on",
  };
  const res = id ? await updatePurchase({ ...input, id }) : await createPurchase(input);
  if (res.ok) { revalidatePath("/purchases"); revalidatePath(`/purchases/${res.data.id}`); }
  return res;
}

// ---------- receive ----------
const receiveSchema = z.object({
  id: z.coerce.number().int(),
  receivedAt: z.string().min(1),
  lines: z.array(z.object({
    lineId: z.coerce.number().int(),
    quantity: z.coerce.number().min(0),                 // received now (0 = not received)
    unitCost: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0).nullable()),
    lotNumber: z.string().trim().nullable().default(null), mfgDate: z.string().nullable().default(null), expiryDate: z.string().nullable().default(null),
    updateSellPrice: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0).nullable()),
  })),
});

export const receivePurchase = action({
  schema: receiveSchema, permission: "purchase.receive",
  run: async (input, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const doc = (await tx.select().from(s.documents).where(and(eq(s.documents.id, input.id), eq(s.documents.businessId, bid), eq(s.documents.type, "purchase"))).for("update"))[0];
      if (!doc || !inMyLocations(session, doc.locationId)) throw new AppError("Purchase not found");
      if (doc.status !== "ordered" && doc.status !== "partially_received") throw new AppError(`Cannot receive a purchase in status '${doc.status}'`);
      const lines = await tx.select({ l: s.documentLines, trackBatches: s.products.trackBatches, trackExpiry: s.products.trackExpiry, expiryPeriod: s.products.expiryPeriod, expiryPeriodUnit: s.products.expiryPeriodUnit, taxMode: s.products.taxMode, manageStock: s.products.manageStock })
        .from(s.documentLines).innerJoin(s.products, eq(s.products.id, s.documentLines.productId)).where(eq(s.documentLines.documentId, input.id));
      const at = new Date(input.receivedAt);
      let allDone = true, anyReceived = false;
      for (const row of lines) {
        const l = row.l; const inp = input.lines.find((x) => x.lineId === l.id);
        const already = new Decimal(l.quantityReceived ?? 0); const ordered = new Decimal(l.quantityOrdered ?? l.quantity);
        const now = new Decimal(inp?.quantity ?? 0);
        if (now.lte(0)) { if (already.lt(ordered)) allDone = false; continue; }
        if (row.trackBatches && !inp?.lotNumber) throw new AppError(`Batch number required for line ${l.lineNo}`, `lines.${l.lineNo}.lotNumber`);
        let expiry = inp?.expiryDate || null;
        if (row.trackExpiry && !expiry && inp?.mfgDate && row.expiryPeriod) { const d = new Date(inp.mfgDate); if (row.expiryPeriodUnit === "months") d.setMonth(d.getMonth() + Number(row.expiryPeriod)); else d.setDate(d.getDate() + Number(row.expiryPeriod)); expiry = d.toISOString().slice(0, 10); }
        if (row.trackExpiry && !expiry) throw new AppError(`Expiry date required for line ${l.lineNo}`, `lines.${l.lineNo}.expiryDate`);
        const unitCost = inp?.unitCost != null ? new Decimal(inp.unitCost) : new Decimal(l.unitPriceExc);
        // landed cost share of shipping/other charges by value
        const extra = new Decimal(doc.shippingCharges).plus(doc.otherCharges.reduce((a, c) => a.plus(c.amount), new Decimal(0)));
        const share = extra.gt(0) && new Decimal(doc.subtotal).gt(0) ? extra.mul(new Decimal(l.lineTotal)).div(doc.subtotal).div(ordered) : new Decimal(0);
        const total = already.plus(now);
        if (total.gt(ordered.mul(1.5))) throw new AppError(`Line ${l.lineNo}: received more than 150% of ordered`);
        // a non-stock line (custom / service item) is billed but never enters stock, and its placeholder product's prices stay put
        if (!row.manageStock) { await tx.update(s.documentLines).set({ quantityReceived: total.toString() }).where(eq(s.documentLines.id, l.id)); anyReceived = true; if (total.lt(ordered)) allDone = false; continue; }
        await receiveStock(tx, { businessId: bid, locationId: doc.locationId!, variationId: l.variationId, productId: l.productId, type: "purchase", qty: now.toString(), unitCost: unitCost.plus(share).toString(), documentId: doc.id, documentLineId: l.id, movedAt: at, createdBy: session.user.id, batch: { lotNumber: inp?.lotNumber, mfgDate: inp?.mfgDate || null, expiryDate: expiry } });
        await tx.update(s.documentLines).set({ quantityReceived: total.toString(), lotNumber: inp?.lotNumber ?? l.lotNumber, mfgDate: inp?.mfgDate || l.mfgDate, expiryDate: expiry ?? l.expiryDate }).where(eq(s.documentLines.id, l.id));
        // keep product purchase price / optional selling price current
        const patch: Partial<typeof s.variations.$inferInsert> = { purchasePriceExc: unitCost.toString(), updatedAt: new Date() };
        const sell = inp?.updateSellPrice ?? (l.sellPriceInc ? Number(l.sellPriceInc) : null);
        if (sell != null && sell > 0) patch.sellPriceInc = String(sell);
        await tx.update(s.variations).set(patch).where(and(eq(s.variations.id, l.variationId), eq(s.variations.businessId, bid)));
        await syncVariantPrices(tx, [l.productId]); // its variants that follow this price
        anyReceived = true;
        if (total.lt(ordered)) allDone = false;
      }
      if (!anyReceived) throw new AppError("Nothing received — enter a quantity on at least one line");
      const status = allDone ? "received" : "partially_received";
      const receipts = ((doc.meta.receipts as unknown[]) ?? []).concat([{ at: at.toISOString(), by: session.user.id, lines: input.lines.filter((x) => x.quantity > 0) }]);
      await tx.update(s.documents).set({ status, finalisedAt: allDone ? at : null, meta: { ...doc.meta, receipts }, updatedAt: new Date() }).where(eq(s.documents.id, doc.id));
      await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "purchase", entityId: doc.id, action: allDone ? "received" : "partially_received" });
      return { id: doc.id, status };
    });
  },
});

export async function receiveFormAction(id: number, _prev: ActionResult<{ id: number; status: string }> | null, fd: FormData): Promise<ActionResult<{ id: number; status: string }>> {
  const { lines } = parseLinesForm(fd);
  const res = await receivePurchase({ id, receivedAt: fd.get("receivedAt"), lines: lines.map((l) => ({ lineId: l.lineId, quantity: l.quantity || 0, unitCost: l.unitCost || null, lotNumber: l.lotNumber || null, mfgDate: l.mfgDate || null, expiryDate: l.expiryDate || null, updateSellPrice: l.updateSellPrice || null })) });
  if (res.ok) { revalidatePath("/purchases"); revalidatePath(`/purchases/${id}`); revalidatePath("/inventory/stock"); }
  return res;
}

/** received → ordered (undo receipt) or → cancelled. Blocked if any received batch is consumed. */
export const changePurchaseStatus = action({
  schema: z.object({ id: z.coerce.number().int(), to: z.enum(["ordered", "cancelled"]), reason: z.string().trim().nullable().default(null) }), permission: "purchase.update_status",
  run: async ({ id, to, reason }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const doc = (await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "purchase"))).for("update"))[0];
      if (!doc || !inMyLocations(session, doc.locationId)) throw new AppError("Purchase not found");
      if (doc.status === "cancelled") throw new AppError("Already cancelled");
      if (to === "cancelled" && !can(session, "purchase.delete")) throw new AppError("You need permission: purchase.delete");
      if ((doc.status === "received" || doc.status === "partially_received")) {
        if (!can(session, "purchase.revert_receipt")) throw new AppError("You need permission: purchase.revert_receipt");
        await reverseDocumentStock(tx, id, { businessId: bid, createdBy: session.user.id });
        await tx.update(s.documentLines).set({ quantityReceived: null }).where(eq(s.documentLines.documentId, id));
      }
      if (to === "cancelled" && new Decimal(doc.paidTotal).gt(0)) throw new AppError("Remove the payments before cancelling");
      await tx.update(s.documents).set({ status: to, finalisedAt: null, cancelledAt: to === "cancelled" ? new Date() : null, cancelledReason: reason, meta: { ...doc.meta, receipts: [] }, updatedAt: new Date() }).where(eq(s.documents.id, id));
      await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "purchase", entityId: id, action: to === "cancelled" ? "cancelled" : "reverted_to_ordered", changes: { reason } });
      revalidatePath("/purchases"); revalidatePath(`/purchases/${id}`); revalidatePath("/inventory/stock");
      return { id, status: to };
    });
  },
});

// ---------- supplier payment against this purchase ----------
const PAY_LINE = { amount: z.coerce.number().positive("Amount must be > 0"), paymentMethodId: z.coerce.number().int(), accountId: optInt, referenceNo: z.string().trim().nullable().default(null) };
type PayLine = { amount: number; paymentMethodId: number; accountId: number | null; referenceNo: string | null };

/** One payment against the (row-locked) purchase; `doc` is re-read by the caller between lines so `due` stays true. */
async function payPurchaseTx(tx: Tx, session: Session, id: number, line: PayLine & { paidAt: string; note: string | null }) {
  const bid = session.business!.id;
  const doc = (await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "purchase"))).for("update"))[0];
  if (!doc || !inMyLocations(session, doc.locationId)) throw new AppError("Purchase not found");
  if (doc.status === "cancelled") throw new AppError("Cancelled purchase");
  const due = new Decimal(doc.grandTotal).minus(doc.paidTotal);
  if (new Decimal(line.amount).gt(due.plus(0.005))) throw new AppError(`Amount exceeds due (${due.toFixed(2)})`, "amount");
  const [method] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: line.paymentMethodId, accountId: line.accountId, amount: line.amount, referenceNo: null, tendered: null }]);
  if (method?.kind === "credit") throw new AppError("'Credit' is not money — pick how it was paid", "paymentMethodId");
  const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: doc.locationId, contactId: doc.contactId, direction: "out", paymentMethodId: line.paymentMethodId, accountId: line.accountId ?? method?.defaultAccountId ?? null, amount: String(line.amount), paidAt: new Date(line.paidAt), referenceNo: line.referenceNo, note: line.note, createdBy: session.user.id }).returning({ id: s.payments.id });
  await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: doc.id, amount: String(line.amount) });
  await refreshPaid(tx, doc.id);
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "payment", entityId: p!.id, action: "created", changes: { purchase: doc.id, amount: line.amount } });
  return p!.id;
}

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
        await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "purchase", entityId: id, action: "paid_from_wallet", changes: { amount: wallet.toFixed(2) } });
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
    const db = await getDb(); const bid = session.business!.id;
    const r = await db.transaction(async (tx) => {
      const [c] = await tx.select({ id: s.contacts.id }).from(s.contacts).where(and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, bid))).for("update");
      if (!c) throw new AppError("Supplier not found");
      const conds = [eq(s.documents.businessId, bid), eq(s.documents.contactId, contactId), eq(s.documents.type, "purchase"), inArray(s.documents.status, ["received", "partially_received"]), sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`];
      if (!can(session, "location.access_all")) conds.push(inArray(s.documents.locationId, session.locationIds.length ? session.locationIds : [-1]));
      const open = await tx.select().from(s.documents).where(and(...conds)).orderBy(asc(s.documents.docDate), asc(s.documents.id));
      let total = new Decimal(0); const bills: string[] = [];
      for (const d of open) {
        const used = await spendWallet(tx, contactId, d.id, new Decimal(d.grandTotal).minus(d.paidTotal), "supplier");
        if (used.lte(0.004)) break;
        await refreshPaid(tx, d.id);
        total = total.plus(used); bills.push(d.docNo ?? `#${d.id}`);
      }
      if (total.lte(0.004)) throw new AppError("Nothing to settle — the wallet is empty or there are no unpaid purchases");
      await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "contact", entityId: contactId, action: "paid_from_wallet", changes: { amount: total.toFixed(2), bills } });
      return { total: total.toFixed(2), bills };
    });
    revalidatePath(`/contacts/${contactId}`); revalidatePath("/purchases");
    return r;
  },
});

/** A supplier's wallet (money we paid them ahead) for the pay sheet. */
export async function supplierWallet(contactId: number): Promise<string> {
  const session = await getSession();
  if (!session?.business || !(can(session, "purchase.add_payment") || can(session, "purchase.create"))) return "0";
  const db = await getDb();
  const [c] = await db.select({ id: s.contacts.id }).from(s.contacts).where(and(eq(s.contacts.id, Number(contactId)), eq(s.contacts.businessId, session.business.id)));
  if (!c) return "0";
  return (await walletBalance(db, Number(contactId), "supplier")).toFixed(2);
}

export const deletePayment = action({
  schema: z.object({ paymentId: z.coerce.number().int() }), permission: "purchase.delete_payment",
  run: async ({ paymentId }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const p = await tx.query.payments.findFirst({ where: and(eq(s.payments.id, paymentId), eq(s.payments.businessId, bid), isNull(s.payments.deletedAt)) });
      if (!p) throw new AppError("Payment not found");
      const allocs = await tx.select({ documentId: s.paymentAllocations.documentId, type: s.documents.type }).from(s.paymentAllocations).innerJoin(s.documents, eq(s.documents.id, s.paymentAllocations.documentId)).where(eq(s.paymentAllocations.paymentId, paymentId));
      // purchase.delete_payment covers money paid to suppliers only — never a customer's receipt.
      if (p.direction !== "out" || p.isRefund || allocs.some((a) => a.type !== "purchase")) throw new AppError("Only payments made on purchases can be removed here");
      // Taken from the wallet (an earlier advance) or only partly used on these purchases: take it off them and it is
      // the supplier's advance again — the payment itself (and the cash / bank book) stays.
      const fromWallet: number[] = [];
      for (const a of allocs) if ((await walletPaymentIds(tx, a.documentId)).has(paymentId)) fromWallet.push(a.documentId);
      const usedHere = (await tx.select({ n: sql<string>`coalesce(sum(amount), 0)` }).from(s.paymentAllocations).where(eq(s.paymentAllocations.paymentId, paymentId)))[0]?.n ?? "0";
      if (fromWallet.length || new Decimal(p.amount).minus(p.openingAmount).minus(usedHere).gt(0.004)) {
        await tx.delete(s.paymentAllocations).where(eq(s.paymentAllocations.paymentId, paymentId));
        for (const d of fromWallet) await tx.execute(sql`update documents set meta = jsonb_set(meta, '{walletPaid}', coalesce((select jsonb_agg(e) from jsonb_array_elements(meta->'walletPaid') e where (e->>'paymentId')::bigint <> ${paymentId}), '[]'::jsonb)) where id = ${d}`);
        for (const a of allocs) { await refreshPaid(tx, a.documentId); revalidatePath(`/purchases/${a.documentId}`); }
        await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "payment", entityId: paymentId, action: "back_to_wallet", changes: { purchases: allocs.map((a) => a.documentId) } });
        return { ok: true, backToWallet: true };
      }
      await tx.delete(s.paymentAllocations).where(eq(s.paymentAllocations.paymentId, paymentId));
      await tx.update(s.payments).set({ deletedAt: new Date() }).where(eq(s.payments.id, paymentId));
      for (const a of allocs) { await refreshPaid(tx, a.documentId); revalidatePath(`/purchases/${a.documentId}`); }
      await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "payment", entityId: paymentId, action: "deleted" });
      return { ok: true, backToWallet: false };
    });
  },
});

// ---------- queries ----------
export async function purchaseKpis(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const kpi = await db.select({ open: sql<string>`coalesce(sum(grand_total) filter (where status in ('ordered','partially_received')), 0)`, due: sql<string>`coalesce(sum(grand_total - paid_total) filter (where status <> 'cancelled'), 0)`, openCount: sql<number>`count(*) filter (where status in ('ordered','partially_received'))` })
    .from(s.documents).where(and(eq(s.documents.businessId, bid), eq(s.documents.type, "purchase")));
  return { open: kpi[0]!.open, due: kpi[0]!.due, openCount: Number(kpi[0]!.openCount) };
}

type PurchaseListQuery = { search?: string; status?: string; payment?: string; page?: number; pageSize?: number; sort?: string; contactId?: number };

/** Filters shared by the purchase list and its item-wise view (expects `contacts` joined; `items` also searches product names). */
function purchaseListWhere(session: Session, q: PurchaseListQuery, items = false) {
  const conds = [eq(s.documents.businessId, session.business!.id), eq(s.documents.type, "purchase")];
  if (q.status && q.status !== "all") conds.push(q.status === "open" ? inArray(s.documents.status, ["ordered", "partially_received"]) : eq(s.documents.status, q.status));
  if (q.payment && q.payment !== "all") conds.push(eq(s.documents.paymentStatus, q.payment));
  if (q.contactId) conds.push(eq(s.documents.contactId, q.contactId));
  if (!can(session, "location.access_all")) conds.push(inArray(s.documents.locationId, session.locationIds.length ? session.locationIds : [-1]));
  if (q.search) conds.push(or(ilike(s.documents.docNo, `%${q.search}%`), ilike(s.documents.referenceNo, `%${q.search}%`), ilike(s.contacts.displayName, `%${q.search}%`),
    ...(items ? [ilike(s.products.name, `%${q.search}%`), ilike(s.documentLines.description, `%${q.search}%`)] : []))!);
  return and(...conds);
}
const PURCHASE_SORT = { id: s.documents.id, date: s.documents.docDate, total: s.documents.grandTotal, supplier: s.contacts.displayName };
const purchaseSortCol = (sort?: string) => PURCHASE_SORT[(sort ?? "-id").replace(/^-/, "") as keyof typeof PURCHASE_SORT] ?? s.documents.id;

export async function listPurchases(session: Session, q: PurchaseListQuery) {
  assertServerSession(session);
  const db = await getDb();
  const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 25;
  const where = purchaseListWhere(session, q);
  const col = purchaseSortCol(q.sort);
  const rows = await db.select({
    id: s.documents.id, docNo: s.documents.docNo, referenceNo: s.documents.referenceNo, docDate: s.documents.docDate, expectedAt: s.documents.expectedAt, status: s.documents.status, paymentStatus: s.documents.paymentStatus,
    grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal, supplier: s.contacts.displayName, supplierMobile: s.contacts.mobile, location: s.locations.name, contactId: s.documents.contactId,
    // received goods not yet sent back (drives the list's Return action)
    returnable: sql<boolean>`exists (select 1 from document_lines rl where rl.document_id = ${s.documents.id} and coalesce(rl.quantity_received, 0) > rl.quantity_returned)`,
    lineCount: sql<number>`(select count(*) from document_lines dl where dl.document_id = ${s.documents.id})`,
  }).from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).leftJoin(s.locations, eq(s.locations.id, s.documents.locationId))
    .where(where).orderBy(q.sort?.startsWith("-") || !q.sort ? desc(col) : asc(col), desc(s.documents.id) /* tiebreak: stable pages */).limit(pageSize).offset((page - 1) * pageSize);
  const cnt = await db.select({ n: sql<number>`count(*)` }).from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(where);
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
    db.select({ l: s.documentLines, productName: s.products.name, variationName: s.variations.name, sku: s.variations.sku, unit: s.units.shortName, trackBatches: s.products.trackBatches, trackExpiry: s.products.trackExpiry, taxCategory: s.taxCategories.name, currentSell: s.variations.sellPriceInc })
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
  return db.select({
    variationId: s.variations.id, productId: s.products.id, name: s.products.name, variation: s.variations.name, sku: s.variations.sku, barcode: s.variations.barcode,
    unit: s.units.shortName, unitId: s.products.unitId, purchasePriceExc: s.variations.purchasePriceExc, sellPriceInc: s.variations.sellPriceInc,
    taxCategoryId: s.products.taxCategoryId, taxRate: s.taxCategories.nominalRate, taxMode: s.products.taxMode, trackBatches: s.products.trackBatches, trackExpiry: s.products.trackExpiry, manageStock: s.products.manageStock,
    // cut-to-order: no stock of its own, but it can still be consumed — it draws from this raw product (manufacturing.ts).
    // stockFromRate is that raw product's rate expressed per unit of *this* product, for recipe cost previews.
    stockFromVariationId: s.products.stockFromVariationId,
    // product variants (modules/products.md §Variants): a variant that shares the core's stock can't be bought / counted
    baseVariationId: s.variations.baseVariationId, ownStock: s.variations.ownStock,
    // price-group prices (inc tax) for sale lines — same resolution as the POS catalogue (sales.ts posCatalog)
    groupPrices: sql<Record<string, string> | null>`(select json_object_agg(vp.price_group_id, case when vp.price_type = 'percentage' then round(${s.variations.sellPriceInc} * (1 - vp.value / 100), 2) else vp.value end) from variation_prices vp where vp.variation_id = ${s.variations.id})`,
    stockFromRate: sql<string | null>`(select sv.purchase_price_exc * coalesce(nullif(${s.products.stockFromFactor}, 0), 1) from variations sv where sv.id = ${s.products.stockFromVariationId})`,
  }).from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId)).leftJoin(s.units, eq(s.units.id, s.products.unitId)).leftJoin(s.taxCategories, eq(s.taxCategories.id, s.products.taxCategoryId))
    .where(and(eq(s.variations.businessId, bid), isNull(s.variations.deletedAt), isNull(s.products.deletedAt), eq(s.products.isActive, true), q.trim() ? or(ilike(s.products.name, term), sql`(${s.variations.name} <> 'DEFAULT' and ${s.variations.name} ilike ${term})`, ilike(s.variations.sku, term), eq(s.variations.barcode, q.trim()))! : undefined))
    .orderBy(s.products.name, sql`${s.variations.baseVariationId} is not null`, s.variations.id).limit(limit);
}
export async function searchVariationsAction(q: string) {
  // returns purchase prices — for the people who buy / count stock, not every login
  const { requireSession, can } = await import("@/lib/auth/session");
  const session = await requireSession();
  const costs = ["purchase.create", "purchase.update", "stock.adjust.create", "stock.transfer.create", "product.opening_stock", "manufacturing.recipe.create", "manufacturing.production.create"].some((k) => can(session, k));
  // people who only sell get the same search for their invoice lines, minus the cost prices
  if (!costs && !["sale.create", "sale.update", "sales_order.create"].some((k) => can(session, k))) return [];
  const rows = await searchVariations(session, q);
  return costs ? rows : rows.map((r) => ({ ...r, purchasePriceExc: "0", stockFromRate: null }));
}

// ---------- purchase return (debit note) against a received purchase ----------
const returnSchema = z.object({
  purchaseId: z.coerce.number().int(), docDate: z.string().min(1), referenceNo: z.string().trim().nullable().default(null), notes: z.string().trim().nullable().default(null),
  lines: z.array(z.object({ lineId: z.coerce.number().int(), quantity: z.coerce.number().min(0), note: z.string().trim().nullable().default(null) })),
  refundNow: z.boolean().default(false), paymentMethodId: optInt, accountId: optInt,
});
export const createPurchaseReturn = action({
  schema: returnSchema, permission: "purchase.return.create",
  run: async (input, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const doc = (await tx.select().from(s.documents).where(and(eq(s.documents.id, input.purchaseId), eq(s.documents.businessId, bid), eq(s.documents.type, "purchase"))).for("update"))[0];
      if (!doc || !inMyLocations(session, doc.locationId)) throw new AppError("Purchase not found");
      if (doc.status !== "received" && doc.status !== "partially_received") throw new AppError("Only received purchases can be returned");
      const lines = await tx.select().from(s.documentLines).where(eq(s.documentLines.documentId, doc.id));
      const at = new Date(input.docDate); if (input.docDate.length <= 10) { const n = new Date(); at.setHours(n.getHours(), n.getMinutes(), n.getSeconds(), 0); }
      const computed: import("./documents").ComputedLine[] = []; const stockOps: Array<{ line: typeof lines[number]; qty: Decimal }> = [];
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
        stockOps.push({ line: l, qty });
      }
      if (!computed.length) throw new AppError("Enter a quantity on at least one line");
      const totals = computeTotals(computed, {});
      const ret = await insertDocument(tx, session, { type: "purchase_return", status: "final", docType: "purchase_return", header: { locationId: doc.locationId, contactId: doc.contactId, parentId: doc.id, docDate: at, referenceNo: input.referenceNo, notes: input.notes, finalisedAt: at }, lines: computed, totals });
      for (const [i, op] of stockOps.entries()) {
        // A line received in parts has one layer per receipt — the return may draw on all of them.
        const layers = await tx.select({ id: s.stockLayers.id }).from(s.stockLayers).where(and(eq(s.stockLayers.sourceLineId, op.line.id), eq(s.stockLayers.businessId, bid))).orderBy(s.stockLayers.id);
        const layer = layers.length === 1 ? layers[0] : undefined;
        await tx.update(s.documentLines).set({ sourceLineId: op.line.id, layerId: layer?.id ?? null }).where(eq(s.documentLines.id, ret.lineIds[i]!));
        await issueStock(tx, { businessId: bid, locationId: doc.locationId!, variationId: op.line.variationId, productId: op.line.productId, type: "purchase_return", qty: op.qty.toString(), layerIds: layers.map((l) => l.id), documentId: ret.id, documentLineId: ret.lineIds[i]!, movedAt: at, createdBy: session.user.id });
        await tx.update(s.documentLines).set({ quantityReturned: sql`${s.documentLines.quantityReturned} + ${op.qty.toString()}` }).where(eq(s.documentLines.id, op.line.id));
      }
      if (input.refundNow) {
        if (!input.paymentMethodId) throw new AppError("Pick how the refund was received", "paymentMethodId");
        const money = await tx.execute<{ paid: string; refunded: string }>(sql`select
          coalesce((select sum(amount) from payment_allocations where document_id = ${doc.id}), 0) as paid,
          coalesce((select sum(pa.amount) from payment_allocations pa join documents r on r.id = pa.document_id where r.parent_id = ${doc.id} and r.type = 'purchase_return' and r.status = 'final' and r.id <> ${ret.id}), 0) as refunded`);
        const refundable = Decimal.max(new Decimal(money[0]?.paid ?? 0).minus(money[0]?.refunded ?? 0), 0);
        if (new Decimal(totals.grandTotal).gt(refundable.plus(0.005))) throw new AppError(`Only ${refundable.toFixed(2)} was paid on this purchase — untick "refund now"; the rest reduces what is owed to the supplier`, "refundNow");
        const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: doc.locationId, contactId: doc.contactId, direction: "in", paymentMethodId: input.paymentMethodId, accountId: input.accountId, amount: totals.grandTotal, paidAt: at, isRefund: true, note: `Refund for ${ret.docNo}`, createdBy: session.user.id }).returning({ id: s.payments.id });
        await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: ret.id, amount: totals.grandTotal });
      }
      // The debit note clears what we still owe on the bill; the rest is our open credit with the supplier.
      await applyReturnCredit(tx, ret.id, doc.id);
      await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "purchase_return", entityId: ret.id, action: "created", changes: { purchase: doc.id, total: totals.grandTotal } });
      revalidatePath(`/purchases/${doc.id}`); revalidatePath("/purchases"); revalidatePath("/inventory/stock");
      return { id: ret.id, docNo: ret.docNo };
    });
  },
});
export async function purchaseReturnFormAction(purchaseId: number, _prev: ActionResult<{ id: number; docNo: string | null }> | null, fd: FormData): Promise<ActionResult<{ id: number; docNo: string | null }>> {
  const { lines } = parseLinesForm(fd);
  return createPurchaseReturn({ purchaseId, docDate: fd.get("docDate"), referenceNo: fd.get("referenceNo") || null, notes: fd.get("notes") || null, lines: lines.map((l) => ({ lineId: l.lineId, quantity: l.quantity || 0, note: l.note || null })), refundNow: fd.get("refundNow") === "on", paymentMethodId: fd.get("paymentMethodId") || null, accountId: fd.get("accountId") || null });
}
export async function purchaseReturns(session: Session, purchaseId: number) {
  assertServerSession(session);
  const db = await getDb();
  return db.select({ d: s.documents, lines: sql<number>`(select count(*) from document_lines dl where dl.document_id = ${s.documents.id})` }).from(s.documents).where(and(eq(s.documents.businessId, session.business!.id), eq(s.documents.type, "purchase_return"), eq(s.documents.parentId, purchaseId), sql`${s.documents.status} <> 'cancelled'`)).orderBy(desc(s.documents.id));
}

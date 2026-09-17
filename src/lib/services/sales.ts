"use server";
import { revalidatePath } from "next/cache";
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { can, type Session, assertServerSession } from "@/lib/auth/session";
import type { ActionResult } from "@/lib/validation/common";
import { computeTotals, insertDocument, parseLinesForm, refreshPaid } from "./documents";
import { receiveStock } from "./stock";
import { voidOrderTickets } from "./kitchen";
import { cancelSaleTx, paymentMethodsFor, saleSchema, saveSaleTx } from "./sale-post";
import { notifyLocation } from "@/lib/live";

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
    const res = await db.transaction((tx) => saveSaleTx(tx, session, input));
    if (res.tokenNo) await notifyLocation(input.locationId); // kitchen sale: stations, board and queue refresh
    revalidatePath("/sales"); revalidatePath("/pos"); revalidatePath("/inventory/stock");
    return res;
  },
});

export const cancelSale = action({
  schema: z.object({ id: z.coerce.number().int(), reason: z.string().trim().nullable().default(null) }), permission: "sale.cancel",
  run: async ({ id, reason }, session) => {
    const db = await getDb();
    const d = await db.transaction(async (tx) => {
      const d = await cancelSaleTx(tx, session, id, reason);
      // A cancelled kitchen sale must also leave the station screens.
      if (d.isKitchenOrder) await voidOrderTickets(tx, id, reason ?? "Sale cancelled", session.user.id);
      return d;
    });
    if (d.isKitchenOrder) await notifyLocation(d.locationId);
    revalidatePath("/sales"); revalidatePath(`/sales/${id}`); revalidatePath("/inventory/stock"); revalidatePath("/sales/orders");
    return { ok: true };
  },
});

export const addSalePayment = action({
  schema: z.object({ id: z.coerce.number().int(), amount: z.coerce.number().positive(), paymentMethodId: z.coerce.number().int(), accountId: optInt, paidAt: z.string().min(1), referenceNo: z.string().trim().nullable().default(null) }), permission: "sale.add_payment",
  run: async (input, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const d = await tx.query.documents.findFirst({ where: and(eq(s.documents.id, input.id), eq(s.documents.businessId, bid), eq(s.documents.type, "sale"), eq(s.documents.status, "final")) });
      if (!d) throw new AppError("Invoice not found");
      await paymentMethodsFor(tx, bid, [{ paymentMethodId: input.paymentMethodId, accountId: input.accountId, amount: input.amount, referenceNo: null, tendered: null }]);
      const due = new Decimal(d.grandTotal).minus(d.paidTotal); if (new Decimal(input.amount).gt(due.plus(0.005))) throw new AppError(`Amount exceeds due (${due.toFixed(2)})`, "amount");
      const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: d.locationId, contactId: d.contactId, direction: "in", paymentMethodId: input.paymentMethodId, accountId: input.accountId, amount: String(input.amount), paidAt: new Date(input.paidAt), referenceNo: input.referenceNo, createdBy: session.user.id }).returning({ id: s.payments.id });
      await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: d.id, amount: String(input.amount) });
      await refreshPaid(tx, d.id);
      revalidatePath(`/sales/${d.id}`); revalidatePath("/sales");
      return { id: p!.id };
    });
  },
});

// ---------- sales return (credit note) ----------
export const createSaleReturn = action({
  schema: z.object({ saleId: z.coerce.number().int(), docDate: z.string().min(1), notes: z.string().trim().nullable().default(null), refundNow: z.boolean().default(false), paymentMethodId: optInt, accountId: optInt,
    lines: z.array(z.object({ lineId: z.coerce.number().int(), quantity: z.coerce.number().min(0), resalable: z.boolean().default(true), note: z.string().trim().nullable().default(null) })) }),
  permission: "sale.return.create",
  run: async (input, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const sale = await tx.query.documents.findFirst({ where: and(eq(s.documents.id, input.saleId), eq(s.documents.businessId, bid), eq(s.documents.type, "sale"), eq(s.documents.status, "final")) });
      if (!sale) throw new AppError("Invoice not found");
      const lines = await tx.select().from(s.documentLines).where(eq(s.documentLines.documentId, sale.id));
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
        // put units back at the cost they left with (first allocation of the sold line); non-resalable goes out again as adjustment
        const alloc = (await tx.execute<{ unit_cost: string; lot_number: string | null; expiry_date: string | null; mfg_date: string | null }>(sql`select a.unit_cost, sl.lot_number, sl.expiry_date, sl.mfg_date from stock_layer_allocations a join stock_layers sl on sl.id = a.layer_id where a.document_line_id = ${op.line.id} order by a.id limit 1`))[0];
        const cost = alloc?.unit_cost ?? (await tx.select({ c: s.variations.purchasePriceExc }).from(s.variations).where(eq(s.variations.id, op.line.variationId)))[0]?.c ?? "0";
        await tx.update(s.documentLines).set({ sourceLineId: op.line.id }).where(eq(s.documentLines.id, ret.lineIds[i]!));
        const layerId = await receiveStock(tx, { businessId: bid, locationId: sale.locationId!, variationId: op.line.variationId, productId: op.line.productId, type: "sale_return", qty: op.qty.toString(), unitCost: cost, documentId: ret.id, documentLineId: ret.lineIds[i]!, movedAt: at, createdBy: session.user.id, batch: { lotNumber: alloc?.lot_number, expiryDate: alloc?.expiry_date, mfgDate: alloc?.mfg_date } });
        if (!op.resalable) await tx.execute(sql`update stock_layers set not_resalable = true where id = ${layerId}`);
        await tx.update(s.documentLines).set({ quantityReturned: new Decimal(op.line.quantityReturned).plus(op.qty).toString() }).where(eq(s.documentLines.id, op.line.id));
      }
      if (input.refundNow) {
        if (!input.paymentMethodId) throw new AppError("Pick how the refund was given", "paymentMethodId");
        if (!can(session, "sale.return.refund_cash")) throw new AppError("You need permission: sale.return.refund_cash");
        const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: sale.locationId, contactId: sale.contactId, direction: "out", paymentMethodId: input.paymentMethodId, accountId: input.accountId, amount: totals.grandTotal, paidAt: at, isRefund: true, note: `Refund ${ret.docNo}`, createdBy: session.user.id }).returning({ id: s.payments.id });
        await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: ret.id, amount: totals.grandTotal });
        await refreshPaid(tx, ret.id);
      }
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
  _prev: ActionResult<{ id: number; docNo: string | null }> | null,
  fd: FormData
): Promise<ActionResult<{ id: number; docNo: string | null }>> {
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
  };

  const res = await saveSale(input);
  if (res.ok) {
    revalidatePath("/sales");
    revalidatePath(`/sales/${res.data.id}`);
  }
  return res;
}

// ---------- queries ----------
export async function salesKpis(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const r = await db.select({
    today: sql<string>`coalesce(sum(grand_total) filter (where status = 'final' and doc_date >= date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'), 0)`,
    todayCount: sql<number>`count(*) filter (where status = 'final' and doc_date >= date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')`,
    month: sql<string>`coalesce(sum(grand_total) filter (where status = 'final' and date_trunc('month', doc_date) = date_trunc('month', now())), 0)`,
    due: sql<string>`coalesce(sum(grand_total - paid_total) filter (where status = 'final'), 0)`,
    drafts: sql<number>`count(*) filter (where status = 'draft')`,
  }).from(s.documents).where(and(eq(s.documents.businessId, bid), eq(s.documents.type, "sale")));
  return { today: r[0]!.today, todayCount: Number(r[0]!.todayCount), month: r[0]!.month, due: r[0]!.due, drafts: Number(r[0]!.drafts) };
}
export async function listSales(session: Session, q: { search?: string; status?: string; payment?: string; page?: number; pageSize?: number; sort?: string; contactId?: number; from?: string; to?: string }) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id; const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 30;
  const conds = [eq(s.documents.businessId, bid), eq(s.documents.type, "sale")];
  if (!can(session, "sale.view_all")) conds.push(eq(s.documents.createdBy, session.user.id));
  if (!can(session, "location.access_all")) conds.push(inArray(s.documents.locationId, session.locationIds.length ? session.locationIds : [-1]));
  if (q.status && q.status !== "all") conds.push(eq(s.documents.status, q.status)); else conds.push(sql`${s.documents.status} <> 'draft'`);
  if (q.payment && q.payment !== "all") conds.push(and(eq(s.documents.paymentStatus, q.payment), eq(s.documents.status, "final"))!);
  if (q.contactId) conds.push(eq(s.documents.contactId, q.contactId));
  if (q.from) conds.push(sql`${s.documents.docDate} >= ${q.from}::date`); if (q.to) conds.push(sql`${s.documents.docDate} < (${q.to}::date + 1)`);
  if (q.search) conds.push(or(ilike(s.documents.docNo, `%${q.search}%`), ilike(s.contacts.displayName, `%${q.search}%`), ilike(s.contacts.mobile, `%${q.search}%`))!);
  const where = and(...conds);
  const SORT: Record<string, typeof s.documents.id | typeof s.documents.docDate | typeof s.documents.grandTotal | typeof s.contacts.displayName> = { id: s.documents.id, date: s.documents.docDate, total: s.documents.grandTotal, customer: s.contacts.displayName };
  const col = SORT[(q.sort ?? "-id").replace(/^-/, "")] ?? s.documents.id;
  const rows = await db.select({ id: s.documents.id, docNo: s.documents.docNo, docDate: s.documents.docDate, status: s.documents.status, subType: s.documents.subType, source: s.documents.source, paymentStatus: s.documents.paymentStatus, grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal, customer: s.contacts.displayName, mobile: s.contacts.mobile, location: s.locations.name, by: s.users.firstName,
    lineCount: sql<number>`(select count(*) from document_lines dl where dl.document_id = ${s.documents.id})`, methods: sql<string | null>`(select string_agg(distinct pm.name, ', ') from payment_allocations pa join payments p on p.id = pa.payment_id and p.deleted_at is null join payment_methods pm on pm.id = p.payment_method_id where pa.document_id = ${s.documents.id})` })
    .from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).leftJoin(s.locations, eq(s.locations.id, s.documents.locationId)).leftJoin(s.users, eq(s.users.id, s.documents.createdBy))
    .where(where).orderBy(q.sort?.startsWith("-") || !q.sort ? desc(col) : asc(col)).limit(pageSize).offset((page - 1) * pageSize);
  const cnt = await db.select({ n: sql<number>`count(*)` }).from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(where);
  return { rows, total: Number(cnt[0]?.n ?? 0), page, pageSize };
}
export async function getSale(session: Session, id: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const d = await db.query.documents.findFirst({ where: and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "sale")) });
  if (!d) return null;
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
      sellPriceInc: s.variations.sellPriceInc, taxCategoryId: s.products.taxCategoryId, taxRate: s.taxCategories.nominalRate, taxMode: s.products.taxMode, soldByWeight: s.products.soldByWeight, requiresProcessing: s.products.requiresProcessing, manageStock: s.products.manageStock, trackBatches: s.products.trackBatches,
      groupPrices: sql<Record<string, string> | null>`(select json_object_agg(vp.price_group_id, case when vp.price_type = 'percentage' then round(${s.variations.sellPriceInc} * (1 - vp.value / 100), 2) else vp.value end) from variation_prices vp where vp.variation_id = ${s.variations.id})`,
      stock: sql<string>`coalesce((select qty_on_hand from stock_levels sl where sl.variation_id = ${s.variations.id} and sl.location_id = ${locationId}), 0)` })
      .from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId)).leftJoin(s.units, eq(s.units.id, s.products.unitId)).leftJoin(s.taxCategories, eq(s.taxCategories.id, s.products.taxCategoryId))
      .where(and(eq(s.variations.businessId, bid), isNull(s.variations.deletedAt), isNull(s.products.deletedAt), eq(s.products.isActive, true), eq(s.variations.isActive, true), eq(s.products.notForSelling, false))).orderBy(s.products.name, s.variations.id).limit(2000),
    db.select({ id: s.categories.id, name: s.categories.name, parentId: s.categories.parentId }).from(s.categories).where(and(eq(s.categories.businessId, bid), isNull(s.categories.deletedAt))).orderBy(s.categories.name),
    db.select({ id: s.paymentMethods.id, name: s.paymentMethods.name, kind: s.paymentMethods.kind, defaultAccountId: s.paymentMethods.defaultAccountId, accountTypeId: s.paymentMethods.accountTypeId }).from(s.paymentMethods).where(and(eq(s.paymentMethods.businessId, bid), isNull(s.paymentMethods.deletedAt), eq(s.paymentMethods.isActive, true))).orderBy(s.paymentMethods.sortOrder),
    db.select({ id: s.paymentAccounts.id, name: s.paymentAccounts.name, accountTypeId: s.paymentAccounts.accountTypeId, accountTypeName: s.accountTypes.name }).from(s.paymentAccounts).leftJoin(s.accountTypes, eq(s.accountTypes.id, s.paymentAccounts.accountTypeId)).where(and(eq(s.paymentAccounts.businessId, bid), isNull(s.paymentAccounts.deletedAt), eq(s.paymentAccounts.isClosed, false))).orderBy(s.paymentAccounts.name),
    db.select({ id: s.priceGroups.id, name: s.priceGroups.name }).from(s.priceGroups).where(and(eq(s.priceGroups.businessId, bid), isNull(s.priceGroups.deletedAt))).orderBy(s.priceGroups.id),
  ]);
  return { items: items.map((i) => ({ ...i, groupPrices: i.groupPrices ?? {}, taxRate: Number(i.taxRate ?? 0), stock: Number(i.stock) })), categories, methods, accounts, priceGroups };
}
export async function searchCustomersAction(q: string) {
  const { requireSession } = await import("@/lib/auth/session"); const session = await requireSession(); const db = await getDb(); const bid = session.business!.id;
  const term = `%${q.trim()}%`;
  // one round trip: the outstanding balance is a correlated subquery (same formula as customerOutstanding)
  return db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile, code: s.contacts.code, isDefault: s.contacts.isDefault, priceGroupId: s.contacts.priceGroupId, customerGroupId: s.contacts.customerGroupId, creditLimit: s.contacts.creditLimit, groupPriceGroupId: s.customerGroups.priceGroupId, groupDiscount: s.customerGroups.discountPercent,
    due: sql<string>`case when ${s.contacts.isDefault} then '0' else round(
      (case when ${s.contacts.openingBalanceType} = 'receivable' then ${s.contacts.openingBalance} else -${s.contacts.openingBalance} end)
      + coalesce((select sum(grand_total - paid_total) from documents d where d.contact_id = ${s.contacts.id} and d.type = 'sale' and d.status = 'final'), 0)
      - coalesce((select sum(grand_total - paid_total) from documents d where d.contact_id = ${s.contacts.id} and d.type = 'sale_return' and d.status = 'final'), 0), 2)::text end` })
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
  const { requireSession } = await import("@/lib/auth/session");
  const session = await requireSession();
  return parkedSales(session, locationId);
}
export async function loadDraftAction(id: number) {
  const { requireSession } = await import("@/lib/auth/session"); const session = await requireSession();
  const d = await getSale(session, id); if (!d || d.status !== "draft") return null;
  return {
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
      name: r.productName + (r.variationName !== "DEFAULT" ? ` · ${r.variationName}` : ""),
      sku: r.sku,
      unit: r.unit ?? "",
      quantity: Number(r.l.quantity),
      unitPrice: Number(r.l.unitPriceBeforeDiscount),
      discountType: r.l.lineDiscountType,
      discountValue: Number(r.l.lineDiscountValue),
      taxCategoryId: r.l.taxCategoryId,
      taxRate: Number(r.l.taxRate),
      note: r.l.note,
    })),
  };
}
export async function deleteDraftAction(id: number) {
  const { requireSession } = await import("@/lib/auth/session"); const session = await requireSession();
  const db = await getDb();
  await db.delete(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, session.business!.id), eq(s.documents.type, "sale"), eq(s.documents.status, "draft")));
  revalidatePath("/pos"); return { ok: true };
}

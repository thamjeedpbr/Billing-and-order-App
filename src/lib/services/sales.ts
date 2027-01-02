"use server";
import { dayStartOf } from "@/lib/dates";
import { shopClock, shopDayBegins, shopDaysWhere } from "@/lib/shop-day";
import { withBranchAccounts } from "./branch-accounts";
import { revalidatePath } from "next/cache";
import { itemName } from "@/lib/format";
import { createSalesOrder } from "./sales-orders";
import { matchTerm } from "./party-options";
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { can, getSession, requirePermission, type Session, assertServerSession } from "@/lib/auth/session";
import { loyaltySettings, type RedeemRules } from "@/lib/loyalty-config";
import { mayRedeem, pointsAllocated, pointsOnBill } from "./loyalty-pay";
import { loyaltyBalance } from "./loyalty";
import type { ActionResult } from "@/lib/validation/common";
import { inclusivePrice, parseLinesForm, refreshPaid } from "./documents";
import { parseSerialList } from "@/lib/serials";
import type { Tx } from "./stock";
import { publicShop, saleByPublicId } from "./public-docs";
import { voidOrderTickets } from "./kitchen";
import { openRegisterFor } from "./register";
import { cancelSaleTx, payBillPointsTx, paymentMethodsFor, saleSchema, saveSaleTx } from "./sale-post";
import { notifyLocation } from "@/lib/live";
import { customerBalanceSql, spendableWallet, spendWallet, walletBalance } from "./customer-balance";
import { atLocalDate } from "@/lib/dates";
import { createSaleReturnTx, saleReturnSchema } from "./return-post";
import { assertOpenPeriod } from "./period-lock";
import { logEvent } from "@/lib/db/log";
import { spendWalletOnOpenBillsTx } from "./wallet-settle";
import { myLocationsWhere, assertAccountsMine, myAccountsWhere } from "@/lib/auth/locations";
import { taxWords } from "@/lib/tax-system";
import { moneyAmount } from "@/lib/money-input";
import { editDaysOf, editWindowMessage, inEditWindow } from "@/lib/sale-rules";
import { editWindowSql, portalLockedSql } from "./edit-window";

const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());

/**
 * modules/sales.md — direct sales (POS + invoice). draft → final; cancelled. Stock (FIFO/FEFO) and payments move on final.
 * The posting itself lives in sale-post.ts so a sales order can be invoiced inside its own locked transaction.
 */
export const saveSale = action({
  // points: loyalty points the customer pays with (modules/loyalty.md §6b)
  schema: saleSchema.extend({ points: z.coerce.number().min(0).default(0) }), permission: "sale.create",
  run: async ({ points, ...input }, session) => {
    const db = await getDb();
    if (input.subType === "pos" && !can(session, "pos.access")) throw new AppError("You need permission: pos.access");
    // a repair job's / rental's bill changes only through its own screens (docs/25)
    if (input.subType === "repair" || input.subType === "rental") throw new AppError("Open the repair job or rental to bill it");
    // advancePaid / fromOrder are server-only (set by invoiceFromOrder); from the browser they would skip the credit gate and the token.
    const res = await db.transaction(async (tx) => {
      if (input.id) {
        const [d] = await tx.select({ subType: s.documents.subType }).from(s.documents).where(and(eq(s.documents.id, input.id), eq(s.documents.businessId, session.business!.id)));
        if (d?.subType === "repair" || d?.subType === "rental") throw new AppError("Open the repair job or rental to bill it");
      }
      return saveSaleTx(tx, session, { ...input, advancePaid: 0, fromOrder: null }, { points });
    });
    if (res.tokenNo) await notifyLocation(input.locationId); // kitchen sale: stations, board and queue refresh
    // Not from the POS: any revalidatePath makes Next re-render the calling page inside this response, and the POS
    // (its 2,000-item catalog) would be drawn before the cashier sees "done" — then again by its own router.refresh().
    // The POS refreshes itself after a bill; that also clears the browser's cached /sales and /inventory pages.
    if (input.subType !== "pos") { revalidatePath("/sales"); revalidatePath("/pos"); revalidatePath("/inventory/stock"); }
    return res;
  },
});

export const cancelSale = action({
  // money: what happens to what was paid — refunded, kept as the customer's advance, or set against their other dues
  schema: z.object({ id: z.coerce.number().int(), reason: z.string().trim().nullable().default(null), money: z.enum(["refund", "advance", "apply"]).default("refund") }), permission: "sale.cancel",
  run: async ({ id, reason, money }, session) => {
    const db = await getDb();
    const d = await db.transaction(async (tx) => {
      // the same visibility as opening the bill: someone else's billed sale needs sale.view_all
      const [cur] = await tx.select({ locationId: s.documents.locationId, createdBy: s.documents.createdBy, status: s.documents.status, finalisedAt: s.documents.finalisedAt, docDate: s.documents.docDate }).from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, session.business!.id)));
      if (cur && !canSeeSale(session, cur)) throw new AppError("Not found or already cancelled");
      // Settings › Business "Edit / delete bills for (days)" — the same window as editing a billed invoice
      const days = editDaysOf(session);
      if (cur?.status === "final" && !inEditWindow(cur.finalisedAt ?? cur.docDate, days)) throw new AppError(editWindowMessage(days, "invoice"), undefined, "CONFLICT");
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
  const [m] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: line.paymentMethodId, accountId: line.accountId, amount: line.amount, referenceNo: null, tendered: null }], { locationId: d.locationId });
  if (m?.kind === "credit") throw new AppError("'Credit' is not money received — pick how it was paid", "paymentMethodId");
  const reg = await openRegisterFor(tx, session.user.id);
  const due = new Decimal(d.grandTotal).minus(d.paidTotal); if (new Decimal(line.amount).gt(due.plus(0.005))) throw new AppError(`Amount exceeds due (${due.toFixed(2)})`, "amount");
  await assertOpenPeriod(tx, bid, atLocalDate(line.paidAt, session.business!.timeZone), { id: d.locationId });
  await assertAccountsMine(tx, session, [line.accountId]);
  const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: d.locationId, contactId: d.contactId, direction: "in", paymentMethodId: line.paymentMethodId, accountId: line.accountId ?? m?.defaultAccountId ?? null, amount: String(line.amount), paidAt: atLocalDate(line.paidAt, session.business!.timeZone), referenceNo: line.referenceNo, cashRegisterId: reg?.id ?? null, createdBy: session.user.id }).returning({ id: s.payments.id });
  await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: d.id, amount: String(line.amount) });
  await refreshPaid(tx, d.id);
  return { paymentId: p!.id, saleId: d.id };
}

export const addSalePayment = action({
  schema: z.object({ id: z.coerce.number().int(), amount: moneyAmount(undefined), paymentMethodId: z.coerce.number().int(), accountId: optInt, paidAt: z.string().min(1), referenceNo: z.string().trim().nullable().default(null) }), permission: "sale.add_payment",
  run: async ({ id, ...line }, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => paySaleTx(tx, session, id, line));
    revalidatePath(`/sales/${id}`); revalidatePath("/sales");
    return { id: r.paymentId };
  },
});

/** Split payment from the payment sheet (cash + UPI …): every line or none. */
export const addSalePayments = action({
  schema: z.object({ id: z.coerce.number().int(), paidAt: z.string().min(1), lines: z.array(z.object({ amount: moneyAmount(undefined), paymentMethodId: z.coerce.number().int(), accountId: optInt, referenceNo: z.string().trim().nullable().default(null) })).default([]),
    /** from the customer's wallet (their advances) — set against this invoice first, no new money */
    walletAmount: z.coerce.number().min(0).default(0),
    /** loyalty points the customer pays with, after the wallet (modules/loyalty.md §6c) */
    points: z.coerce.number().min(0).default(0) })
    .refine((v) => v.lines.length > 0 || v.walletAmount > 0 || v.points > 0, { message: "Enter an amount", path: ["lines"] }), permission: "sale.add_payment",
  run: async ({ id, paidAt, lines, walletAmount, points }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    const { fromWallet, fromPoints } = await db.transaction(async (tx) => {
      let used = new Decimal(0), byPoints = new Decimal(0);
      let contactId: number | null = null;
      if (walletAmount > 0 || points > 0) {
        const [sale] = await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "sale"), eq(s.documents.status, "final"))).for("update");
        if (!sale || !canSeeSale(session, sale)) throw new AppError("Invoice not found");
        const [c] = sale.contactId ? await tx.select({ isDefault: s.contacts.isDefault }).from(s.contacts).where(eq(s.contacts.id, sale.contactId)) : [];
        if (!c || c.isDefault) throw new AppError(walletAmount > 0 ? "A walk-in bill has no wallet" : "Pick a customer to use points. A walk-in has none");
        contactId = sale.contactId;
      }
      if (walletAmount > 0) {
        used = await spendWallet(tx, contactId!, id, walletAmount);
        await refreshPaid(tx, id);
        await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "sale", entityId: id, action: "paid_from_wallet", changes: { amount: used.toFixed(2) } });
      }
      if (points > 0) {
        const p = await payBillPointsTx(tx, session, id, points, atLocalDate(paidAt, session.business!.timeZone));
        byPoints = p.value;
        await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "sale", entityId: id, action: "paid_with_points", changes: { points: p.points.toString(), amount: p.value.toFixed(2) } });
      }
      for (const l of lines) await paySaleTx(tx, session, id, { ...l, paidAt });
      return { fromWallet: used, fromPoints: byPoints };
    });
    revalidatePath(`/sales/${id}`); revalidatePath("/sales");
    return { total: lines.reduce((a, l) => a.plus(l.amount), fromWallet.plus(fromPoints)).toFixed(2), wallet: fromWallet.toFixed(2), points: fromPoints.toFixed(2) };
  },
});

/** Settle the customer's open invoices from their wallet, oldest first (customer page → Wallet). No new money. */
export const payOpenBillsFromWallet = action({
  schema: z.object({ contactId: z.coerce.number().int() }), permission: "sale.add_payment",
  run: async ({ contactId }, session) => {
    const db = await getDb();
    const r = await db.transaction(async (tx) => {
      const { total, bills } = await spendWalletOnOpenBillsTx(tx, session, contactId, "customer");
      if (total.lte(0.004)) throw new AppError("Nothing to settle — the wallet is empty or there are no unpaid bills");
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
  return (await spendableWallet(db, Number(contactId))).toFixed(2); // what they may spend: less money locked for investments
}

/** A customer's points and the rules for using them, for the payment sheet. Null = not offered (walk-in, module off, no right). */
export async function customerPoints(contactId: number): Promise<{ balance: string; rules: RedeemRules } | null> {
  const session = await getSession();
  if (!session?.business || !mayRedeem(session)) return null;
  const cfg = loyaltySettings(session.business.settings as Record<string, unknown>);
  if (cfg.pointValue <= 0) return null;
  const db = await getDb();
  const [c] = await db.select({ isDefault: s.contacts.isDefault }).from(s.contacts).where(and(eq(s.contacts.id, Number(contactId)), eq(s.contacts.businessId, session.business.id)));
  if (!c || c.isDefault) return null;
  return { balance: (await loyaltyBalance(db, session.business.id, Number(contactId))).toString(), rules: { pointValue: cfg.pointValue, minRedeem: cfg.minRedeem, redeemStep: cfg.redeemStep, maxSharePct: cfg.maxSharePct } };
}

/** The same for a bill already made: with its total, and the points money already on it. Null also for a rental's bill. */
export async function billPoints(saleId: number): Promise<{ balance: string; rules: RedeemRules; billTotal: string; used: string } | null> {
  const session = await getSession();
  if (!session?.business || !mayRedeem(session) || !can(session, "sale.add_payment")) return null;
  const db = await getDb();
  const [d] = await db.select().from(s.documents).where(and(eq(s.documents.id, Number(saleId)), eq(s.documents.businessId, session.business.id), eq(s.documents.type, "sale"), eq(s.documents.status, "final")));
  if (!d?.contactId || d.subType === "rental" || !canSeeSale(session, d)) return null;
  const c = await customerPoints(d.contactId);
  return c && { ...c, billTotal: d.grandTotal, used: (await pointsOnBill(db as unknown as Tx, session.business.id, d.id)).value.toFixed(2) };
}

// ---------- receipt on a network thermal printer (ESC/POS) ----------
/** Queue a billed invoice's receipt on a network printer — margin-scheme wording included (sale-receipt.ts). */
export const printSaleOnNetworkPrinter = action({
  schema: z.object({ id: z.coerce.number().int(), printerId: z.coerce.number().int() }),
  permission: "sale.print",
  run: async (input, session) => {
    const db = await getDb();
    const { queueSaleReceiptTx } = await import("./sale-receipt");
    return db.transaction((tx) => queueSaleReceiptTx(tx, session, input));
  },
});

// ---------- sales return (credit note) ----------
export const createSaleReturn = action({
  schema: saleReturnSchema,
  permission: "sale.return.create",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => createSaleReturnTx(tx, session, input));
    revalidatePath(`/sales/${input.saleId}`); revalidatePath("/sales"); revalidatePath("/inventory/stock");
    return r;
  },
});
export async function saleReturnFormAction(saleId: number, _prev: ActionResult<{ id: number; docNo: string | null }> | null, fd: FormData): Promise<ActionResult<{ id: number; docNo: string | null }>> {
  const { lines } = parseLinesForm(fd);
  return createSaleReturn({ saleId, docDate: fd.get("docDate"), notes: fd.get("notes") || null, refundNow: fd.get("refundNow") === "on", paymentMethodId: fd.get("paymentMethodId") || null, accountId: fd.get("accountId") || null,
    lines: lines.map((l) => ({ lineId: l.lineId, quantity: l.quantity || 0, resalable: l.resalable !== "no", note: l.note || null, serials: l.serials ? parseSerialList(String(l.serials)) : undefined })) });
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
    atCounter: fd.get("atCounter") === "1",
    contactId,
    locationId,
    priceGroupId,
    docDate: (fd.get("docDate") as string) || null,
    referenceNo: (fd.get("referenceNo") as string)?.trim() || null,
    notes: (fd.get("notes") as string)?.trim() || null,
    commissionAgentId: fd.get("commissionAgentId") ? Number(fd.get("commissionAgentId")) : null,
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
      layerId: l.layerId ? Number(l.layerId) : null, // "Select batch" on the line
      batches: parseBatches(l.batches), // … or split across batches: JSON [{layerId, qty}]
      note: l.note ? String(l.note).trim() : null,
      // "Which unit?" on the line (LineGrid): one IMEI / serial per line of the hidden field
      serials: l.serials ? parseSerialList(String(l.serials)) : undefined,
    })),
    payments,
    walletAmount: status === "final" ? Math.max(0, Number(fd.get("walletAmount") || 0)) : 0,
    points: status === "final" ? Math.max(0, Number(fd.get("points") || 0)) : 0,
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

/** The line's split-across-batches hidden field: [{layerId, qty}]; anything unreadable counts as none. */
function parseBatches(v: unknown): Array<{ layerId: number; qty: number }> {
  if (!v) return [];
  try {
    const a = JSON.parse(String(v)) as Array<{ layerId?: unknown; qty?: unknown }>;
    return Array.isArray(a) ? a.map((p) => ({ layerId: Number(p.layerId), qty: Number(p.qty) })).filter((p) => Number.isInteger(p.layerId) && p.layerId > 0 && p.qty > 0) : [];
  } catch { return []; }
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
  const tz = session.business!.timeZone ?? "Asia/Kolkata", h = dayStartOf(session.business); // day / month boundaries on the shop's clock, not UTC
  const begins = (unit: "day" | "month") => shopDayBegins(sql`date_trunc(${sql.raw(`'${unit}'`)}, ${shopClock(sql`now()`, tz, h)})::date`, tz, h);
  const r = await db.select({
    today: sql<string>`coalesce(sum(grand_total) filter (where status = 'final' and doc_date >= ${begins("day")}), 0)`,
    todayCount: sql<number>`count(*) filter (where status = 'final' and doc_date >= ${begins("day")})`,
    month: sql<string>`coalesce(sum(grand_total) filter (where status = 'final' and doc_date >= ${begins("month")}), 0)`,
    due: sql<string>`coalesce(sum(grand_total - paid_total) filter (where status = 'final'), 0)`,
    drafts: sql<number>`count(*) filter (where status = 'draft' and coalesce(sub_type, '') not in ('repair', 'rental'))`,
  }).from(s.documents).where(and(eq(s.documents.businessId, bid), eq(s.documents.type, "sale"),
    // the same rows as the list: own shop(s), and others' bills (kept ones too) only with sale.view_all
    myLocationsWhere(session, s.documents.locationId),
    can(session, "sale.view_all") ? undefined : eq(s.documents.createdBy, session.user.id)));
  return { today: r[0]!.today, todayCount: Number(r[0]!.todayCount), month: r[0]!.month, due: r[0]!.due, drafts: Number(r[0]!.drafts) };
}
export type SaleListQuery = { search?: string; status?: string; payment?: string; page?: number; pageSize?: number; sort?: string; contactId?: number; /** bills of this sales agent */ agent?: number; from?: string; to?: string };

/** Filters shared by the invoice list and its item-wise view (expects `contacts` joined; `items` also searches product names). */
function saleListWhere(session: Session, q: SaleListQuery, items = false) {
  const bid = session.business!.id;
  const conds = [eq(s.documents.businessId, bid), eq(s.documents.type, "sale")];
  if (!can(session, "sale.view_all")) conds.push(eq(s.documents.createdBy, session.user.id));
  if (!can(session, "location.access_all")) conds.push(inArray(s.documents.locationId, session.locationIds.length ? session.locationIds : [-1]));
  if (q.status && q.status !== "all") conds.push(eq(s.documents.status, q.status)); else conds.push(sql`${s.documents.status} <> 'draft'`);
  // a repair job's / rental's open bill lives on the job (docs/25), not in the sales drafts
  conds.push(sql`not (${s.documents.status} = 'draft' and coalesce(${s.documents.subType}, '') in ('repair', 'rental'))`);
  // an order added to today's running bill leaves an unnumbered, merged-away bill behind: not a real invoice
  conds.push(sql`not (${s.documents.status} = 'cancelled' and ${s.documents.docNo} is null)`);
  // `owing` = not paid and part paid together: what "Still to collect" adds up
  if (q.payment && q.payment !== "all") conds.push(and(q.payment === "owing" ? inArray(s.documents.paymentStatus, ["due", "partial"]) : eq(s.documents.paymentStatus, q.payment), eq(s.documents.status, "final"))!);
  if (q.contactId) conds.push(eq(s.documents.contactId, q.contactId));
  if (q.agent) conds.push(eq(s.documents.commissionAgentId, q.agent));
  if (q.from || q.to) conds.push(shopDaysWhere(session.business, sql`${s.documents.docDate}`, q.from, q.to));
  if (q.search) conds.push(or(ilike(s.documents.docNo, `%${q.search}%`), ilike(s.contacts.displayName, `%${q.search}%`), ilike(s.contacts.mobile, `%${q.search}%`),
    ...(items ? [ilike(s.products.name, `%${q.search}%`), ilike(s.documentLines.description, `%${q.search}%`)] : []))!);
  return and(...conds);
}
const SALE_SORT = { id: s.documents.id, date: s.documents.docDate, total: s.documents.grandTotal, customer: s.contacts.displayName };

/** How many bills each payment tab of the list holds, under the list's other filters (search, dates, status). */
export async function salePaymentCounts(session: Session, q: SaleListQuery) {
  assertServerSession(session);
  const db = await getDb();
  const rows = await db.select({ p: s.documents.paymentStatus, final: sql<boolean>`${s.documents.status} = 'final'`, n: sql<number>`count(*)` })
    .from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(saleListWhere(session, { ...q, payment: "all" }))
    .groupBy(s.documents.paymentStatus, sql`${s.documents.status} = 'final'`);
  const out = { all: 0, paid: 0, due: 0, partial: 0, owing: 0 } as Record<string, number> & { all: number };
  for (const r of rows) { out.all += Number(r.n); if (r.final && r.p && r.p in out) out[r.p] = (out[r.p] ?? 0) + Number(r.n); }
  out.owing = (out.due ?? 0) + (out.partial ?? 0);
  return out;
}

/**
 * The tiles above the list once it is filtered: the bills in the list, added up. Money is billed bills only (a cancelled
 * bill is in the list but not in the total), unless the list shows just the cancelled ones or the drafts. `items` = the
 * item-wise view, whose search also finds products; each bill still counts once.
 */
export async function saleListKpis(session: Session, q: SaleListQuery, items = false) {
  assertServerSession(session);
  const db = await getDb();
  const only = q.status === "draft" || q.status === "cancelled" ? q.status : "final";
  const sums = async (f: SaleListQuery) => {
    const ids = items && f.search
      ? db.selectDistinct({ id: s.documents.id }).from(s.documents).innerJoin(s.documentLines, eq(s.documentLines.documentId, s.documents.id)).innerJoin(s.products, eq(s.products.id, s.documentLines.productId))
        .leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(saleListWhere(session, f, true))
      : db.select({ id: s.documents.id }).from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(saleListWhere(session, f));
    const [r] = await db.select({
      bills: sql<number>`count(*) filter (where status = ${only})`,
      total: sql<string>`coalesce(sum(grand_total) filter (where status = ${only}), 0)`,
      paid: sql<string>`coalesce(sum(paid_total) filter (where status = 'final'), 0)`,
      due: sql<string>`coalesce(sum(grand_total - paid_total) filter (where status = 'final'), 0)`,
      n: sql<number>`count(*)`,
    }).from(s.documents).where(inArray(s.documents.id, ids));
    return r!;
  };
  const [k, kept] = await Promise.all([sums(q), sums({ ...q, status: "draft", payment: "all" })]);
  return { bills: Number(k.bills), total: k.total, paid: k.paid, due: k.due, drafts: Number(kept.n) };
}

export async function listSales(session: Session, q: SaleListQuery & { noCount?: boolean }) {
  assertServerSession(session);
  const db = await getDb(); const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 30;
  const where = saleListWhere(session, q);
  const col = SALE_SORT[(q.sort ?? "-id").replace(/^-/, "") as keyof typeof SALE_SORT] ?? s.documents.id;
  const inWindowSql = editWindowSql(editDaysOf(session));
  const rows = await db.select({ id: s.documents.id, publicId: s.documents.publicId, docNo: s.documents.docNo, docDate: s.documents.docDate, status: s.documents.status, subType: s.documents.subType, source: s.documents.source, paymentStatus: s.documents.paymentStatus, grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal, customer: s.contacts.displayName, mobile: s.contacts.mobile, altMobile: s.contacts.alternateNumber, location: s.locations.name, by: s.users.firstName, agent: sql<string | null>`(select trim(ag.first_name || ' ' || coalesce(ag.last_name, '')) from users ag where ag.id = ${s.documents.commissionAgentId})`,
    laneId: s.documents.laneId,
    // for the list's merge tick boxes (the merge itself re-checks everything on the server)
    contactId: s.documents.contactId, locationId: s.documents.locationId, tripId: s.documents.tripId, walkIn: s.contacts.isDefault,
    mergedInto: sql<string | null>`${s.documents.meta}->'mergedInto'->>'docNo'`,
    lineCount: sql<number>`(select count(*) from document_lines dl where dl.document_id = ${s.documents.id})`, methods: sql<string | null>`(select string_agg(distinct pm.name, ', ') from payment_allocations pa join payments p on p.id = pa.payment_id and p.deleted_at is null join payment_methods pm on pm.id = p.payment_method_id where pa.document_id = ${s.documents.id})` ,
    // something left to take back (drives the list's Return action)
    returnable: sql<boolean>`exists (select 1 from document_lines rl where rl.document_id = ${s.documents.id} and rl.quantity > rl.quantity_returned)`,
    // a billed invoice that editFinalSaleTx would accept (edit window, no active returns, not a kitchen bill)
    editable: sql<boolean>`(${s.documents.status} = 'final' and not ${s.documents.isKitchenOrder} and ${s.documents.tokenNo} is null and ${s.documents.parentId} is null
      and ${inWindowSql} and not ${portalLockedSql} and not exists (select 1 from documents rr where rr.parent_id = ${s.documents.id} and rr.type = 'sale_return' and rr.status <> 'cancelled'))`,
    // Delete (cancel) on the list: billed, inside the edit window, not with ZATCA / an IRN / e-way bill / the UAE ASP, no active returns (cancelSale re-checks)
    cancellable: sql<boolean>`(${s.documents.status} = 'final' and ${inWindowSql} and not ${portalLockedSql}
      and not exists (select 1 from documents rr where rr.parent_id = ${s.documents.id} and rr.type = 'sale_return' and rr.status <> 'cancelled'))` })
    .from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).leftJoin(s.locations, eq(s.locations.id, s.documents.locationId)).leftJoin(s.users, eq(s.users.id, s.documents.createdBy))
    .where(where).orderBy(q.sort?.startsWith("-") || !q.sort ? desc(col) : asc(col), desc(s.documents.id) /* tiebreak: stable pages */).limit(pageSize).offset((page - 1) * pageSize);
  // a later scroll page keeps the total page 1 counted (noCount: -1)
  const cnt = q.noCount ? [{ n: -1 }] : await db.select({ n: sql<number>`count(*)` }).from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(where);
  return { rows, total: Number(cnt[0]?.n ?? 0), page, pageSize };
}
/**
 * Item-wise view of the sales list: one row per invoice line, same filters as listSales. Lines of one invoice stay
 * together (invoice order, then line no.); `first` marks an invoice's first line so the grid prints its header once.
 */
export async function listSaleLines(session: Session, q: SaleListQuery & { noCount?: boolean }) {
  assertServerSession(session);
  const db = await getDb(); const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 30;
  const where = saleListWhere(session, q, true);
  const col = SALE_SORT[(q.sort ?? "-id").replace(/^-/, "") as keyof typeof SALE_SORT] ?? s.documents.id;
  const from = () => db.select({
    lineId: s.documentLines.id, id: s.documents.id, docNo: s.documents.docNo, docDate: s.documents.docDate, status: s.documents.status, subType: s.documents.subType,
    paymentStatus: s.documents.paymentStatus, grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal, party: s.contacts.displayName, mobile: s.contacts.mobile, altMobile: s.contacts.alternateNumber,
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
    q.noCount ? [{ n: -1 }] : db.select({ n: sql<number>`count(*)` }).from(s.documentLines).innerJoin(s.documents, eq(s.documents.id, s.documentLines.documentId))
      .innerJoin(s.products, eq(s.products.id, s.documentLines.productId)).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(where),
  ]);
  return { rows, total: Number(cnt[0]?.n ?? 0), page, pageSize };
}

export async function getSale(session: Session, id: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const d = await db.query.documents.findFirst({ where: and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "sale")) });
  if (!d || !canSeeSale(session, d)) return null;
  const [lines, customer, location, pays, by, agent, returns] = await Promise.all([
    db.select({
      l: s.documentLines,
      productName: sql<string>`coalesce(nullif(${s.documentLines.description}, ''), ${s.products.name})`,
      // the Arabic name prints only while the line still carries the product's own name (the counter saves it as the line text), not a typed-over one
      productNameAr: sql<string | null>`case when starts_with(lower(coalesce(nullif(btrim(${s.documentLines.description}), ''), ${s.products.name})), lower(${s.products.name})) then ${s.products.nameAr} end`,
      variationName: sql<string>`case when ${s.documentLines.description} is not null and ${s.documentLines.description} <> '' then 'DEFAULT' else ${s.variations.name} end`,
      sku: s.variations.sku,
      unit: s.units.shortName,
      hsn: s.products.hsnCode,
      category: sql<string | null>`(select c.name from ${s.categories} c where c.id = ${s.products.categoryId})`,
      serialised: s.products.enableSerialNumbers
    }).from(s.documentLines).innerJoin(s.products, eq(s.products.id, s.documentLines.productId)).innerJoin(s.variations, eq(s.variations.id, s.documentLines.variationId)).leftJoin(s.units, eq(s.units.id, s.products.unitId)).where(eq(s.documentLines.documentId, id)).orderBy(s.documentLines.lineNo),
    d.contactId ? db.query.contacts.findFirst({ where: eq(s.contacts.id, d.contactId) }) : Promise.resolve(null),
    d.locationId ? db.query.locations.findFirst({ where: eq(s.locations.id, d.locationId) }) : Promise.resolve(null),
    db.select({ p: s.payments, method: s.paymentMethods.name, account: s.paymentAccounts.name, amount: s.paymentAllocations.amount }).from(s.paymentAllocations).innerJoin(s.payments, eq(s.payments.id, s.paymentAllocations.paymentId)).leftJoin(s.paymentMethods, eq(s.paymentMethods.id, s.payments.paymentMethodId)).leftJoin(s.paymentAccounts, eq(s.paymentAccounts.id, s.payments.accountId)).where(and(eq(s.paymentAllocations.documentId, id), isNull(s.payments.deletedAt))).orderBy(s.payments.paidAt),
    db.query.users.findFirst({ where: eq(s.users.id, d.createdBy) }),
    d.commissionAgentId ? db.query.users.findFirst({ where: eq(s.users.id, d.commissionAgentId) }) : Promise.resolve(null),
    db.select({ d: s.documents }).from(s.documents).where(and(eq(s.documents.parentId, id), eq(s.documents.type, "sale_return"), sql`${s.documents.status} <> 'cancelled'`)).orderBy(desc(s.documents.id)),
  ]);
  return { ...d, lines, customer: customer ?? null, location: location ?? null, payments: pays, createdByName: by ? `${by.firstName} ${by.lastName ?? ""}`.trim() : "", agentName: agent ? `${agent.firstName} ${agent.lastName ?? ""}`.trim() : null, returns: returns.map((r) => r.d) };
}

/** Everything the POS needs in one go: sellable products with prices/stock at the location, categories, methods, customers count. */
/** How many items the POS page carries up front; a business with more is searched on the server (posItemsAction). */
// 500: a big catalog was ~1 MB of page data on every POS load; items past it are a search or scan away (posItemsAction)
const POS_PRELOAD = 500;
/** Sellable items for the POS, in the shape the counter works with (by name, each core item before its variants). */
async function posItems(session: Session, locationId: number, where: SQL | undefined, limit: number) {
  const db = await getDb(); const bid = session.business!.id;
  const items = await db.select({ variationId: s.variations.id, productId: s.products.id, name: s.products.name, nameAr: s.products.nameAr, variation: s.variations.name, sku: s.variations.sku, barcode: s.variations.barcode, plu: s.variations.scalePlu, unit: s.units.shortName, categoryId: s.products.categoryId, image: s.products.imageUrl,
      sellPriceInc: s.variations.sellPriceInc, taxCategoryId: s.products.taxCategoryId, taxRate: s.taxCategories.nominalRate, taxMode: s.products.taxMode, soldByWeight: s.products.soldByWeight, requiresProcessing: s.products.requiresProcessing, serialised: s.products.enableSerialNumbers, manageStock: sql<boolean>`(${s.products.manageStock} or ${s.products.stockFromVariationId} is not null)`, trackBatches: s.products.trackBatches,
      groupPrices: sql<Record<string, string> | null>`(select json_object_agg(vp.price_group_id, case when vp.price_type = 'percentage' then round(${s.variations.sellPriceInc} * (1 - vp.value / 100), 2) else vp.value end) from variation_prices vp where vp.variation_id = ${s.variations.id})`,
      // product variants (modules/products.md §Variants): grouped under their core item on the POS; one sharing the core's stock shows it
      baseVariationId: s.variations.baseVariationId, isFeatured: s.variations.isFeatured,
      stock: sql<string>`coalesce((select qty_on_hand from stock_levels sl where sl.variation_id = coalesce(${s.products.stockFromVariationId}, case when not ${s.variations.ownStock} then ${s.variations.baseVariationId} end, ${s.variations.id}) and sl.location_id = ${locationId}), 0) / (case when ${s.products.stockFromVariationId} is not null and ${s.products.stockFromFactor} > 0 then ${s.products.stockFromFactor} else 1 end)` })
      .from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId)).leftJoin(s.units, eq(s.units.id, s.products.unitId)).leftJoin(s.taxCategories, eq(s.taxCategories.id, s.products.taxCategoryId))
      .where(and(eq(s.variations.businessId, bid), where, isNull(s.variations.deletedAt), isNull(s.products.deletedAt), eq(s.products.isActive, true), eq(s.variations.isActive, true), eq(s.products.notForSelling, false))).orderBy(s.products.name, sql`${s.variations.baseVariationId} is not null`, s.variations.id).limit(limit);
  return items.map((i) => ({ ...i, groupPrices: i.groupPrices ?? {}, taxRate: Number(i.taxRate ?? 0), stock: Math.round(Number(i.stock) * 1000) / 1000 }));
}
export async function posCatalog(session: Session, locationId: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [items, categories, methods, accounts, priceGroups] = await Promise.all([
    posItems(session, locationId, undefined, POS_PRELOAD + 1),
    db.select({ id: s.categories.id, name: s.categories.name, parentId: s.categories.parentId }).from(s.categories).where(and(eq(s.categories.businessId, bid), isNull(s.categories.deletedAt))).orderBy(s.categories.name),
    // Settings › Payment methods › "Available at POS" — a method switched off there is back office only
    db.select({ id: s.paymentMethods.id, name: s.paymentMethods.name, kind: s.paymentMethods.kind, defaultAccountId: s.paymentMethods.defaultAccountId, accountTypeId: s.paymentMethods.accountTypeId, allowedInPurchase: s.paymentMethods.allowedInPurchase }).from(s.paymentMethods).where(and(eq(s.paymentMethods.businessId, bid), isNull(s.paymentMethods.deletedAt), eq(s.paymentMethods.isActive, true), eq(s.paymentMethods.allowedInPos, true))).orderBy(s.paymentMethods.sortOrder),
    db.select({ id: s.paymentAccounts.id, name: s.paymentAccounts.name, accountTypeId: s.paymentAccounts.accountTypeId, accountTypeName: s.accountTypes.name }).from(s.paymentAccounts).leftJoin(s.accountTypes, eq(s.accountTypes.id, s.paymentAccounts.accountTypeId)).where(and(eq(s.paymentAccounts.businessId, bid), myAccountsWhere(session), isNull(s.paymentAccounts.deletedAt), eq(s.paymentAccounts.isClosed, false))).orderBy(s.paymentAccounts.name),
    db.select({ id: s.priceGroups.id, name: s.priceGroups.name }).from(s.priceGroups).where(and(eq(s.priceGroups.businessId, bid), isNull(s.priceGroups.deletedAt))).orderBy(s.priceGroups.id),
  ]);
  // more than POS_PRELOAD: the rest are found by search / scan / category on the server (posItemsAction)
  const more = items.length > POS_PRELOAD;
  let shown = more ? items.slice(0, POS_PRELOAD) : items;
  if (more) {
    // the Favourites tab must be whole even when a favourite sorts past the cut-off
    const ids = new Set(shown.map((i) => i.variationId));
    shown = [...shown, ...(await posItems(session, locationId, eq(s.variations.isFeatured, true), 300)).filter((i) => !ids.has(i.variationId))];
  }
  return { items: shown, more, categories, ...(await withBranchAccounts(session, { methods, accounts }, locationId)), priceGroups,
    // how a weighing scale's labels are read (Settings › Labels; lib/barcode/scan.ts)
    scaleBarcode: (await import("@/lib/barcode/scan-settings")).scaleBarcodeOf(session.business!.settings as Record<string, unknown> | null) };
}
/**
 * Items beyond the ones the POS page carried (a business with more than POS_PRELOAD): a name / SKU search, an exact
 * barcode or SKU (a scan), one category, or the items of a cart brought back after a reload (`ids`). The counter merges them into its list.
 */
export async function posItemsAction(locationId: number, by: { q?: string; categoryId?: number; ids?: number[] }) {
  const session = await requirePermission("pos.access", { locationId });
  if (by.ids) {
    const ids = by.ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 300);
    return ids.length ? posItems(session, locationId, inArray(s.variations.id, ids), 300) : [];
  }
  const q = (by.q ?? "").trim().slice(0, 80);
  const term = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  // a scale label (docs/35): its item code names the scale code / SKU — the counter's resolveScan makes the exact pick
  const { parseScaleBarcode } = await import("@/lib/barcode/scan");
  const { scaleBarcodeOf } = await import("@/lib/barcode/scan-settings");
  const label = q ? parseScaleBarcode(q, scaleBarcodeOf(session.business!.settings as Record<string, unknown> | null)) : null;
  const code = label ? label.itemCode.replace(/^0+(?=.)/, "").toLowerCase() : null;
  // a scan (a code: no spaces, has a digit): try the exact barcode / SKU first — both indexed — before the name search,
  // whose ORed ILIKEs can't use an index and read every item
  if (q && !label && /^\S+$/.test(q) && /\d/.test(q)) {
    const exact = await posItems(session, locationId, or(eq(s.variations.barcode, q), sql`lower(${s.variations.sku}) = lower(${q})`), 300);
    if (exact.length) return exact;
  }
  const where = q
    ? or(ilike(s.products.name, term), ilike(s.products.nameAr, term), ilike(s.variations.name, term), ilike(s.variations.sku, term), eq(s.variations.barcode, q), sql`lower(${s.variations.sku}) = lower(${q})`,
        ...(code ? [eq(s.variations.scalePlu, code), sql`lower(regexp_replace(${s.variations.sku}, '^0+(?=.)', '')) = ${code}`] : []))
    : by.categoryId ? eq(s.products.categoryId, Number(by.categoryId)) : undefined;
  if (!where) return [];
  return posItems(session, locationId, where, 300);
}
export async function searchCustomersAction(q: string) {
  const session = await requirePermission("contact.customer.view_all"); const db = await getDb(); const bid = session.business!.id;
  // modules/loyalty.md §6: the customer's points (null when the module is off), and whether they reached the redeem minimum
  const loyaltyOn = can(session, "loyalty.view");
  const minRedeem = loyaltySettings(session.business!.settings as Record<string, unknown>).minRedeem;
  const points = loyaltyOn ? sql<string | null>`case when ${s.contacts.isDefault} then null else (select coalesce(sum(le.points), 0)::text from loyalty_entries le where le.business_id = ${bid} and le.contact_id = ${s.contacts.id}) end` : sql<string | null>`null`;
  // one round trip: the account balance is a correlated subquery (customerBalanceSql — same as the statement)
  const rows = await db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile, code: s.contacts.code, isDefault: s.contacts.isDefault, priceGroupId: s.contacts.priceGroupId, customerGroupId: s.contacts.customerGroupId, creditLimit: s.contacts.creditLimit, groupPriceGroupId: s.customerGroups.priceGroupId, groupDiscount: s.customerGroups.discountPercent,
    due: sql<string>`case when ${s.contacts.isDefault} then '0' else round(${customerBalanceSql(s.contacts.id)}, 2)::text end`, points })
    .from(s.contacts).leftJoin(s.customerGroups, eq(s.customerGroups.id, s.contacts.customerGroupId))
    .where(and(eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isActive, true), or(eq(s.contacts.kind, "customer"), eq(s.contacts.kind, "both")),
      // name, mobile or code; a mobile typed with spaces or without the country code still finds it (party-options matchTerm)
      matchTerm(q)))
    .orderBy(desc(s.contacts.isDefault), s.contacts.displayName).limit(12);
  return rows.map((r) => ({ ...r, pointsMin: r.points == null ? null : minRedeem }));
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
/** Bills kept for later the POS loads at once (newest first); `total` says how many there are in all, and a search looks past them. */
const PARKED_CAP = 30;

export async function parkedSales(session: Session, locationId: number, q?: string) {
  assertServerSession(session);
  const db = await getDb();
  const t = q?.trim().slice(0, 60);
  const like = t ? `%${t.replace(/[\\%_]/g, (x) => `\\${x}`)}%` : "";
  return db.select({
    id: s.documents.id,
    contactId: s.documents.contactId,
    createdAt: s.documents.createdAt,
    grandTotal: s.documents.grandTotal,
    customer: s.contacts.displayName,
    subType: s.documents.subType,
    source: s.documents.source,
    lines: sql<number>`(select count(*) from document_lines dl where dl.document_id = ${s.documents.id})`,
    itemsSummary: sql<string>`(select string_agg(concat(coalesce(nullif(dl.description, ''), p.name), ' (', trim_scale(dl.quantity), ')'), ', ') from document_lines dl join products p on p.id = dl.product_id where dl.document_id = ${s.documents.id})`,
    // every kept bill at the location, not only the ones loaded (a window count runs before the limit)
    total: sql<number>`(count(*) over ())::int`,
  })
    .from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId))
    .where(and(eq(s.documents.businessId, session.business!.id), eq(s.documents.type, "sale"), eq(s.documents.status, "draft"), eq(s.documents.locationId, locationId), sql`coalesce(${s.documents.subType}, '') not in ('repair', 'rental')`,
      // a search: bill no., customer name or mobile, item names (`%` and `_` literal)
      t ? or(sql`${s.documents.id}::text = ${t}`, ilike(s.contacts.displayName, like), ilike(s.contacts.mobile, like),
        t.replace(/\D/g, "").length >= 3 ? sql`regexp_replace(coalesce(${s.contacts.mobile}, ''), '\\D', '', 'g') like ${`%${t.replace(/\D/g, "")}%`}` : undefined,
        sql`exists (select 1 from document_lines dl join products p on p.id = dl.product_id where dl.document_id = ${s.documents.id} and (p.name ilike ${like} or dl.description ilike ${like}))`) : undefined))
    .orderBy(desc(s.documents.id)).limit(PARKED_CAP);
}

export async function getParkedSalesAction(locationId: number, q?: string) {
  const session = await requirePermission("pos.access", { locationId });
  return parkedSales(session, locationId, typeof q === "string" ? q : undefined);
}
export async function loadDraftAction(id: number) {
  const session = await requirePermission("sale.create");
  const d = await getSale(session, Number(id)); if (!d || d.status !== "draft" || d.subType === "repair" || d.subType === "rental") return null;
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
      ...inclusivePrice(r.l), // the counter works in tax-inclusive prices
      discountType: r.l.lineDiscountType,
      isKitchenItem: r.l.isKitchenItem,
      taxCategoryId: r.l.taxCategoryId,
      taxRate: Number(r.l.taxRate),
      note: r.l.note,
    })),
  };
}
/** Delete a draft / a bill kept for later. `ok: false` = it was already billed or removed, or isn't theirs to see. */
export async function deleteDraftAction(id: number) {
  const session = await requirePermission("sale.create");
  const db = await getDb(); const bid = session.business!.id;
  const ok = await db.transaction(async (tx) => {
    const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, Number(id)), eq(s.documents.businessId, bid), eq(s.documents.type, "sale"), eq(s.documents.status, "draft"))).for("update");
    if (!d || !canSeeSale(session, d) || d.subType === "repair" || d.subType === "rental") return false;
    await tx.delete(s.documents).where(eq(s.documents.id, d.id));
    await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "sale", entityId: d.id, action: "draft_deleted", changes: { grandTotal: d.grandTotal } });
    return true;
  });
  revalidatePath("/pos"); revalidatePath("/sales"); return { ok };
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
    business: { name: b.name, taxLabel: b.taxLabel1 || taxWords(b).number, taxNumber: b.taxNumber1 ?? null },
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
  // what was paid with loyalty points always goes back as points, so only the money is asked about
  const points = await pointsAllocated(db as unknown as Tx, d.id);
  return { docNo: d.docNo, paid: new Decimal(d.paidTotal).minus(points).toFixed(4), points: points.toFixed(2), customer: d.customer, walkIn: d.walkIn ?? true, otherDue: String(o?.due ?? 0) };
}

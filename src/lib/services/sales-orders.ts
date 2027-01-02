"use server";
import { agentOrNull } from "./commissions";
import { shopDayOf } from "@/lib/shop-day";
import { revalidatePath } from "next/cache";
import { and, eq, sql, inArray, asc, desc, isNull, or, ilike, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import Decimal from "decimal.js";
import { actorName, can, requirePermission, type Session, assertServerSession } from "@/lib/auth/session";
import { sign, verify } from "@/lib/auth/signing";
import { isBilled } from "@/lib/orders";
import { isDesktop } from "@/lib/runtime";
import { liveTopic, notifyLocation } from "@/lib/live";
import { chargesTaxedFor, computeLine, computeTotals, findByClientKey, insertDocument, storedPriceMode, taxContextFor, type LineInput, refreshPaid } from "./documents";
import { BY_WEIGHT, nextToken, sendToKitchen, voidOrderTickets, forceCompleteKitchen, rollUpKitchenStatus } from "./kitchen";
import { openRegisterFor } from "./register";
import { mergeSalesTx } from "./sale-merge-post";
import { issueOrderAdvanceTx } from "./advance-post";
import { assertPricing, cancelSaleTx, getOrCreateCustomProduct, paymentMethodsFor, paymentSchema, postPayments, roundToWholeFor, saleSchema, saveSaleTx, signSaleTx, voidDocumentPayments } from "./sale-post";
import { keepExcessOf, onlinePaidOnOrder, onlineRefundsMadeTx, refundOrderOnlineTx } from "./online-pay";
import { logEvent } from "@/lib/db/log";
import { orderAcceptOf } from "@/lib/order-alerts";
import { posOrdersOf, registerRequired, stationPrints } from "@/lib/pos-orders";
import { acceptOrderTx } from "./order-flow";

const num = z.preprocess((v) => (v === "" || v == null ? "0" : v), z.coerce.number());
const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());

const lineSchema = z.object({
  variationId: z.coerce.number().int().min(0), quantity: z.coerce.number().positive(),   // 0 = custom (ad-hoc) item
  unitPrice: num.pipe(z.number().min(0)), priceMode: z.enum(["inclusive", "exclusive"]).default("inclusive"),
  discountType: z.enum(["fixed", "percentage"]).nullable().default(null), discountValue: num.pipe(z.number().min(0)).default(0),
  taxCategoryId: optInt, isKitchenItem: z.boolean().default(false), kitchenNote: z.string().trim().nullable().default(null),
  description: z.string().trim().nullable().default(null), note: z.string().trim().nullable().default(null),
});

const salesOrderSchema = z.object({
  clientKey: z.string().trim().min(8).max(64).nullable().default(null), // POS idempotency key — see findByClientKey
  status: z.enum(["draft", "confirmed"]),
  /** sent from a POS screen: its slips follow Settings › POS settings */
  fromPos: z.boolean().default(false),
  locationId: z.coerce.number().int(),
  contactId: optInt,
  priceGroupId: optInt,
  commissionAgentId: optInt,
  orderType: z.enum(["dine_in", "takeaway", "delivery"]).nullable().default(null),
  promisedAt: z.string().nullable().default(null),
  promisedMins: z.coerce.number().optional(),
  stationId: optInt,
  tableId: optInt,
  covers: optInt,
  notes: z.string().trim().nullable().default(null),
  staffNote: z.string().trim().nullable().default(null),
  discountType: z.enum(["fixed", "percentage"]).nullable().default(null), discountValue: num.pipe(z.number().min(0)).default(0),
  shippingCharges: num.pipe(z.number().min(0)).default(0),
  otherCharges: z.array(z.object({ label: z.string().trim(), amount: num.pipe(z.number().min(0)) })).default([]),
  lines: z.array(lineSchema).min(1),
  payments: z.array(paymentSchema).default([]),
});

export const createSalesOrder = action({
  schema: salesOrderSchema, permission: 'sales_order.create',
  run: async (input, session) => {
    const db = await getDb();
    const bid = session.business!.id;
    if (!can(session, "location.access_all") && !session.locationIds.includes(input.locationId)) throw new AppError("No access to this location", "locationId");
    const res = await db.transaction(async (tx) => {
      const dup = await findByClientKey(tx, bid, "sales_order", input.clientKey);
      if (dup) return { id: dup.id, docNo: dup.docNo, tokenNo: dup.tokenNo, change: "0.00", held: false }; // same cart sent twice: one order, one token
      if (input.fromPos && registerRequired(session.business!.settings as Record<string, unknown>) && !(await openRegisterFor(tx, session.user.id))) throw new AppError("Open your cash register before billing", undefined, "CONFLICT");
      let contactId = input.contactId;
      if (contactId) {
        const c = await tx.query.contacts.findFirst({ where: and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt)) });
        if (!c || c.kind === "supplier") throw new AppError("Pick a customer", "contactId");
      } else {
        const def = await tx.query.contacts.findFirst({ where: and(eq(s.contacts.businessId, bid), eq(s.contacts.isDefault, true)) });
        if (def) {
          contactId = def.id;
        } else {
          const [created] = await tx.insert(s.contacts).values({
            businessId: bid,
            kind: "customer",
            firstName: "Walk-in",
            displayName: "Walk-in customer",
            mobile: "0000000000",
            isDefault: true,
            code: "WALKIN",
          }).returning({ id: s.contacts.id });
          contactId = created!.id;
        }
      }
      const at = new Date();
      // An order can be for later today, tomorrow or any future day — not for a time that has already passed.
      if (input.promisedAt && new Date(input.promisedAt).getTime() < at.getTime() - 15 * 60000) throw new AppError("The delivery time is in the past — pick a later date or time", "promisedAt");
      const ctx = await taxContextFor(tx, bid, input.locationId, contactId, at.toISOString().slice(0, 10));

      // Any product can be ordered; custom (ad-hoc) lines go on the business's custom product.
      const custom = input.lines.some((l) => !l.variationId) ? await getOrCreateCustomProduct(tx, bid) : null;
      const orderLines = input.lines.map((l) => (l.variationId ? l : { ...l, variationId: custom!.variationId, description: l.description || "Custom Item" }));
      await assertPricing(tx, session, orderLines, input.discountValue);
      // Cutting / kitchen items follow the product setting even when the screen that took the order didn't say.
      const vids = [...new Set(orderLines.map((l) => l.variationId))];
      const processing = new Set((await tx.select({ id: s.variations.id }).from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId))
        .where(and(eq(s.variations.businessId, bid), inArray(s.variations.id, vids), eq(s.products.requiresProcessing, true)))).map((r) => r.id));
      const lines = [];
      let n = 1;
      for (const l of orderLines) {
        const computed = await computeLine(tx, ctx, { ...l, priceMode: l.priceMode } as LineInput, n++);
        const kitchen = l.isKitchenItem || processing.has(l.variationId);
        lines.push({ ...computed, isKitchenItem: kitchen, kitchenNote: l.kitchenNote ?? (kitchen ? l.note : null), note: l.note });
      }

      // Same round-off as the final bill, so "paid in full" on the order means paid in full on the invoice.
      const totals = computeTotals(lines, { discountType: input.discountType, discountValue: input.discountValue, shippingCharges: input.shippingCharges, otherCharges: input.otherCharges, roundToWhole: roundToWholeFor(session), chargesTaxed: chargesTaxedFor(session.business) });

      let tokenNo = null;
      if (input.status === 'confirmed') {
        tokenNo = await nextToken(tx, bid, input.locationId);
      }

      const resolvedPromisedAt = input.promisedAt
        ? new Date(input.promisedAt)
        : input.promisedMins
          ? new Date(Date.now() + input.promisedMins * 60000)
          : null;

      // Settings › Accepting orders: an order from the counter may wait in New until someone accepts it. It keeps its token
      // and any money taken; only the kitchen waits.
      const held = input.status === 'confirmed' && orderAcceptOf(session.business!.settings as Record<string, unknown>).staff === "staff";
      if (input.priceGroupId != null && !(await tx.select({ id: s.priceGroups.id }).from(s.priceGroups).where(and(eq(s.priceGroups.id, input.priceGroupId), eq(s.priceGroups.businessId, bid))))[0]) throw new AppError("Unknown price group", "priceGroupId");
      const d = await insertDocument(tx, session, {
        type: 'sales_order', status: held ? 'draft' : input.status, docType: 'sales_order',
        header: {
          locationId: input.locationId, contactId, priceGroupId: input.priceGroupId, commissionAgentId: await agentOrNull(tx, session.business!, input.commissionAgentId), orderType: input.orderType,
          docDate: at,
          promisedAt: resolvedPromisedAt,
          stationId: input.stationId, tableId: input.tableId, covers: input.covers,
          notes: input.notes, staffNote: input.staffNote, tokenNo,
          isKitchenOrder: lines.some(l => l.isKitchenItem),
          ...(input.clientKey ? { meta: { clientKey: input.clientKey } } : {}),
        },
        lines, totals
      });

      let change = "0.00";
      if (input.status === 'confirmed' && input.payments.length > 0) {
        const methodRows = await paymentMethodsFor(tx, bid, input.payments, { locationId: input.locationId, looseAccount: true });
        // Advance taken at the counter goes into the cashier's open register.
        const reg = await openRegisterFor(tx, session.user.id);
        change = (await postPayments(tx, session, d.id, { locationId: input.locationId, contactId }, input.payments, methodRows, totals.grandTotal, at, reg?.id ?? null)).change;
        // ZATCA Phase 2: the deposit on an order is an advance — its advance tax invoice (docs/36 B2)
        await issueOrderAdvanceTx(tx, session, d.id);
      }

      if (input.status === 'confirmed' && !held && lines.some(l => l.isKitchenItem)) {
        // an order from the POS: the shop says where the kitchen's slip prints (Settings › POS settings)
        await sendToKitchen(tx, d.id, bid, input.locationId, session.user.id, { stationPrints: !input.fromPos || stationPrints(posOrdersOf(session.business!.settings as Record<string, unknown>)) });
      }
      return { id: d.id, docNo: d.docNo, tokenNo, change, held };
    });
    await notifyLocation(input.locationId);
    // no revalidatePath: only the POS sends orders, and it refreshes itself after (see saveSale); the orders board and
    // kitchen screens follow notifyLocation's live ping
    return res;
  }
});

/** Accept an order in New (`readyMinutes` = ready in so long; else the shop's usual time): a token, and the kitchen gets its items. */
export const confirmOrder = action({
  schema: z.object({ id: z.coerce.number().int(), readyMinutes: z.coerce.number().int().min(1).max(600).nullable().default(null) }), permission: 'sales_order.confirm',
  run: async ({ id, readyMinutes }, session) => {
    const db = await getDb();
    const locationId = await db.transaction((tx) => acceptOrderTx(tx, session.business!.id, id, { userId: session.user.id, session, readyMinutes }));
    await notifyLocation(locationId);
    revalidatePath("/sales/orders");
    revalidatePath(`/sales/orders/${id}`);
    return { ok: true };
  }
});

/**
 * Cancel from the POS / orders board. An unbilled sales order: kitchen items off the stations, advance payments voided.
 * A billed kitchen sale (paid first): a full sale cancel — stock back, payments voided — which needs `sale.cancel`.
 */
export const cancelOrder = action({
  schema: z.object({ id: z.coerce.number().int(), reason: z.string().trim().min(1).max(200) }),
  permission: 'pos.access',
  run: async ({ id, reason }, session) => {
    const db = await getDb();
    const bid = session.business!.id;
    const locationId = await db.transaction(async (tx) => {
      const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid))).for("update");
      if (!d || d.status === 'cancelled') throw new AppError("Order not found or already cancelled");
      assertLocation(session, d.locationId);

      if (d.type === 'sale') {
        if (!can(session, 'sale.cancel')) throw new AppError("You need permission: sale.cancel (cancel a billed sale)");
        await cancelSaleTx(tx, session, id, reason);
        if (d.isKitchenOrder) await voidOrderTickets(tx, id, reason, session.user.id);
        return d.locationId;
      }
      if (d.type !== 'sales_order') throw new AppError("Order not found");
      if (!can(session, 'sales_order.cancel') && !can(session, 'kitchen.cancel_sent')) throw new AppError("You need permission: sales_order.cancel");
      if (d.status === 'invoiced' || d.status === 'partially_invoiced') throw new AppError("This order is already billed — cancel the bill instead");

      // a shop PC has no record of what Razorpay took, so it can't send it back: never cancel a paid order there
      const web = (d.meta as { online?: { payment?: string; paymentStatus?: string } } | null)?.online;
      if (isDesktop() && web?.payment === "online" && web.paymentStatus === "paid") throw new AppError("This order was paid online. Reject it on the website, so the customer gets the money back.");
      // paid online (docs/27 §7d): cancelling gives the money back through Razorpay — that needs ecommerce.refund
      if ((await onlinePaidOnOrder(tx, bid, id)).gt(0.004)) {
        if (!can(session, "ecommerce.refund")) throw new AppError("This order was paid online: cancelling it refunds the customer, which needs the permission \"Refund online payments\" (Settings › Roles › Online store).");
        await refundOrderOnlineTx(tx, bid, session.user.id, id, `Order cancelled: ${reason}`);
      }

      await voidOrderTickets(tx, id, reason, session.user.id);

      // Void the advance payments taken on this order
      const refunded = await voidDocumentPayments(tx, id, session);

      await tx.update(s.documents).set({
        status: 'cancelled',
        kitchenStatus: 'voided',
        paidTotal: '0',
        paymentStatus: 'due',
        cancelledAt: new Date(),
        cancelledReason: reason,
      }).where(eq(s.documents.id, id));
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: 'sales_order', entityId: id, action: 'cancelled', changes: { reason, refunded } });
      return d.locationId;
    });
    await notifyLocation(locationId);

    revalidatePath("/sales/orders");
    revalidatePath(`/sales/orders/${id}`);
    revalidatePath("/sales");
    revalidatePath("/pos");
    revalidatePath("/inventory/stock");
    revalidatePath("/payments/accounts");
    revalidatePath("/register");
    return { ok: true };
  }
});

/** A kitchen item still to be weighed on this order: not confirmed yet, and sold by weight or in kg / litres. */
function itemToWeigh(orderId: SQL) {
  return sql`exists (select 1 from kitchen_ticket_lines tl join kitchen_tickets kt on kt.id = tl.ticket_id join document_lines dl on dl.id = tl.document_line_id
    join products p on p.id = dl.product_id left join units u on u.id = coalesce(dl.unit_id, p.unit_id)
    where kt.document_id = ${orderId} and tl.status in ('sent', 'preparing') and tl.confirmed_qty is null
      and ${BY_WEIGHT})`;
}
async function hasItemToWeigh(tx: Parameters<typeof rollUpKitchenStatus>[0], orderId: number): Promise<boolean> {
  const [r] = await tx.execute<{ x: boolean }>(sql`select ${itemToWeigh(sql`${orderId}::bigint`)} as x`);
  return !!r?.x;
}

/** Branch-restricted staff act only on their own locations' orders (ids come from the client). */
function assertLocation(session: Session, locationId: number | null) {
  if (locationId != null && !can(session, "location.access_all") && !session.locationIds.includes(locationId)) throw new AppError("Order not found");
}
const locationFilter = (session: Session) => can(session, "location.access_all") ? undefined : inArray(s.documents.locationId, session.locationIds.length ? session.locationIds : [-1]);

type OrderPayment = { paymentMethodId: number; accountId?: number | null; amount: number; referenceNo?: string | null; tendered?: number | null };

/**
 * Bill a sales order (sales-orders.md): one transaction with the order row locked, so two taps (Quick Cash + Delivered)
 * can't both invoice it. Cancelled items (qty 0) are left off the bill; the advance moves to the invoice and any excess
 * over the final (re-weighed) total is refunded in the same method.
 */
/** `appendTo`: add this order to the customer's bill from today instead of a new bill (todaysBillForOrder offers it). */
async function internalInvoiceFromOrder(input: { orderId: number; contactId?: number; payments: OrderPayment[]; markDelivered?: boolean; requirePaid?: boolean; forceKitchen?: boolean; appendTo?: number | null; walletAmount?: number; points?: number }, session: Session) {
  if (!can(session, "sale.create")) throw new AppError("You need permission: sale.create");
  const db = await getDb();
  const bid = session.business!.id;
  const { orderId, contactId, markDelivered } = input;

  const result = await db.transaction(async (tx) => {
    const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, orderId), eq(s.documents.businessId, bid), eq(s.documents.type, 'sales_order'))).for("update");
    if (!d || (d.status !== 'confirmed' && d.status !== 'ready')) throw new AppError("Order not found, or it was already billed or cancelled");
    assertLocation(session, d.locationId);

    let kitchenStatus = d.kitchenStatus;
    if (d.isKitchenOrder) {
      // "Complete order" at the counter may close the kitchen side first (items handed over as they are).
      const st = input.forceKitchen ? await forceCompleteKitchen(tx, orderId, actorName(session)) : await rollUpKitchenStatus(tx, orderId);
      const ready = st === 'ready' || st === 'served' || st === 'none'; // 'none' = every kitchen item was cancelled
      kitchenStatus = st === 'none' ? null : st;
      // taking money early can only go wrong where the weight may still change; a plate of food costs the same either way
      const early = ready || can(session, "sale.finalise_without_kitchen_confirmation") || (posOrdersOf(session.business!.settings as Record<string, unknown>).button !== "off" && !(await hasItemToWeigh(tx, orderId)));
      if (!early) throw new AppError("Some kitchen items are not ready yet");
      if (markDelivered && !ready) throw new AppError("The kitchen has not finished this order yet");
    }

    const lines = await tx.select().from(s.documentLines).where(and(eq(s.documentLines.documentId, orderId), sql`${s.documentLines.quantity} > 0`)).orderBy(asc(s.documentLines.lineNo));
    if (!lines.length) throw new AppError("Every item on this order was cancelled — cancel the order instead");

    // Advance = what is actually allocated to the order right now.
    const advRows = await tx.select({ paymentId: s.paymentAllocations.paymentId, amount: s.paymentAllocations.amount, methodId: s.payments.paymentMethodId, accountId: s.payments.accountId })
      .from(s.paymentAllocations).innerJoin(s.payments, eq(s.payments.id, s.paymentAllocations.paymentId))
      .where(and(eq(s.paymentAllocations.documentId, orderId), isNull(s.payments.deletedAt))).orderBy(asc(s.paymentAllocations.paymentId));
    const advance = advRows.reduce((a, r) => a.plus(r.amount), new Decimal(0));

    const parsed = saleSchema.safeParse({
      status: "final",
      subType: "invoice",
      contactId: contactId ?? d.contactId,
      locationId: d.locationId,
      priceGroupId: d.priceGroupId,
      commissionAgentId: await agentOrNull(tx, session.business!, d.commissionAgentId),
      orderType: d.orderType ?? null,
      tableId: d.tableId,
      covers: d.covers,
      stationId: d.stationId,
      staffNote: d.staffNote,
      discountType: d.discountType ?? null,
      discountValue: Number(d.discountValue),
      shippingCharges: Number(d.shippingCharges),
      otherCharges: (d.otherCharges ?? []).map((c) => ({ label: c.label, amount: Number(c.amount) })),
      notes: d.notes,
      advancePaid: advance.toNumber(),
      walletAmount: input.walletAmount ?? 0,
      fromOrder: { id: d.id, tokenNo: d.tokenNo, kitchenStatus },
      deliverNow: markDelivered ?? false,
      lines: lines.map(l => ({
        variationId: l.variationId,
        quantity: Number(l.quantity),
        unitPrice: Number(l.unitPriceBeforeDiscount),
        priceMode: storedPriceMode(l),   // an order taken in the table view may carry tax-exclusive prices
        discountType: l.lineDiscountType ?? null,
        discountValue: Number(l.lineDiscountValue),
        taxCategoryId: l.taxCategoryId,
        description: l.description,
        note: l.note || l.kitchenNote || null,
        isKitchenItem: l.isKitchenItem ?? false,
        kitchenNote: l.kitchenNote || null,
      })),
      payments: input.payments,
    });
    if (!parsed.success) throw new AppError(parsed.error.issues[0]?.message ?? "Order can't be billed");

    const unpaid = new Decimal(d.grandTotal).minus(advance);
    if (input.requirePaid && unpaid.gt(0.005)) {
      throw new AppError(`Order has an unpaid balance of ${unpaid.toFixed(2)}. Please collect payment before delivering.`);
    }
    const inv = await saveSaleTx(tx, session, parsed.data, { unnumbered: !!input.appendTo, signLater: true, points: input.points, walkInMayOwe: orderAcceptOf(session.business!.settings as Record<string, unknown>).walkInUnpaid });

    // Move the advance to the invoice, capped at what the new payments left open; refund anything above it.
    // saveSaleTx allocated max(total − advance, 0) − due of new money, so the room left for the advance is:
    const total = new Decimal(inv.grandTotal);
    let room = total.minus(Decimal.max(total.minus(advance), 0).minus(inv.due));
    let excess = new Decimal(0);
    // paid online (docs/27 §7d): the shop's "When the bill is less" — refund through Razorpay, or keep as an advance
    const keep = await keepExcessOf(tx, bid, advRows.map((r) => r.paymentId));
    await tx.delete(s.paymentAllocations).where(eq(s.paymentAllocations.documentId, orderId));
    const moved: Array<typeof s.paymentAllocations.$inferInsert> = [];
    const refunds: Array<typeof s.payments.$inferInsert> = [];
    for (const r of advRows) {
      const take = Decimal.min(new Decimal(r.amount), Decimal.max(room, 0));
      if (take.gt(0)) moved.push({ paymentId: r.paymentId, documentId: inv.id, amount: take.toString() });
      room = room.minus(take);
      const left = new Decimal(r.amount).minus(take);
      if (left.gt(0.004) && !keep.has(r.paymentId)) {
        excess = excess.plus(left);
        refunds.push({
          businessId: bid, locationId: d.locationId, contactId: inv.contactId, direction: 'out', paymentMethodId: r.methodId, accountId: r.accountId,
          amount: left.toFixed(2), paidAt: new Date(), isRefund: true, refundOfPaymentId: r.paymentId, cashRegisterId: inv.registerId,
          note: `Advance over bill ${inv.docNo ?? ''}`.trim(), createdBy: session.user.id,
        });
      }
    }
    if (moved.length) await tx.insert(s.paymentAllocations).values(moved);
    if (refunds.length) {
      const made = await tx.insert(s.payments).values(refunds).returning({ id: s.payments.id, refundOfPaymentId: s.payments.refundOfPaymentId, amount: s.payments.amount });
      await onlineRefundsMadeTx(tx, bid, made);
    }
    await refreshPaid(tx, inv.id);
    // ZATCA: signed now that the deposit is on the bill, so the bill deducts the deposit's advance invoice (docs/36 B2)
    if (!input.appendTo) await signSaleTx(tx, session, inv.id);

    // The order mirrors its invoice (a credit bill stays "due" on the board). Delivered only when requested —
    // regular invoicing keeps the order in "To deliver" so staff can hand it over.
    await tx.execute(sql`
      update documents o
      set status = 'invoiced', paid_total = i.paid_total, payment_status = i.payment_status, parent_id = i.id, updated_at = now(),
          delivery_status = case when ${markDelivered ?? false}::boolean then 'delivered' else o.delivery_status end,
          delivered_at = case when ${markDelivered ?? false}::boolean then now() else o.delivered_at end,
          -- nothing for a station, paid before it was ready: the counter still has to press Ready (docs/43 §3.3)
          meta = case when ${!d.isKitchenOrder && d.status === "confirmed" && !markDelivered && posOrdersOf(session.business!.settings as Record<string, unknown>).button !== "off"}::boolean
            then coalesce(o.meta, '{}'::jsonb) || '{"counterPreparing": true}'::jsonb else o.meta end,
          contact_id = coalesce(${contactId ?? null}::bigint, o.contact_id)
      from documents i where o.id = ${orderId} and i.id = ${inv.id}
    `);

    // Continue today's bill: this bill (unnumbered) folds into it — lines, stock links, payments, and the order now points there.
    if (input.appendTo) {
      const m = await mergeSalesTx(tx, session, input.appendTo, [inv.id], false, { appendOrder: true });
      await tx.execute(sql`update documents o set paid_total = i.paid_total, payment_status = i.payment_status from documents i where o.id = ${orderId} and i.id = ${m.id}`);
      return { ...inv, id: m.id, docNo: m.docNo, grandTotal: m.grandTotal, due: m.due, refunded: excess.toFixed(2), locationId: d.locationId, appended: true };
    }

    // Billing does not clear the station screen: the cutter finishes and presses Done (or the item is cancelled).
    // Paying before cutting only locks the quantities (KDS shows "PAID", confirm without changing weight).
    return { ...inv, refunded: excess.toFixed(2), locationId: d.locationId, appended: false };
  });
  await notifyLocation(result.locationId);

  revalidatePath("/sales");
  revalidatePath("/sales/orders");
  revalidatePath(`/sales/orders/${orderId}`);
  revalidatePath("/pos");
  revalidatePath("/inventory/stock");
  return result;
}

/**
 * The customer's bill from today that an order can be added to (a running bill): same customer (not walk-in), location
 * and trip, billed, no active returns, dated today in the business time zone. Null = bill it on its own.
 */
export async function todaysBillForOrder(orderId: number, contactId?: number | null) {
  const session = await requirePermission("sales_order.create_invoice");
  if (!can(session, "sale.merge")) return null;
  const db = await getDb(); const bid = session.business!.id;
  const [o] = await db.select({ contactId: s.documents.contactId, locationId: s.documents.locationId, tripId: s.documents.tripId }).from(s.documents)
    .where(and(eq(s.documents.id, Number(orderId)), eq(s.documents.businessId, bid), eq(s.documents.type, "sales_order")));
  const cid = contactId ?? o?.contactId;
  if (!o || !cid) return null;
  const [c] = await db.select({ isDefault: s.contacts.isDefault, name: s.contacts.displayName }).from(s.contacts).where(and(eq(s.contacts.id, cid), eq(s.contacts.businessId, bid)));
  if (!c || c.isDefault) return null;
  const days = shopDayOf(session.business);
  const rows = await db.execute<{ id: number; doc_no: string | null; grand_total: string; paid_total: string; doc_date: string; orders: number }>(sql`
    select d.id, d.doc_no, d.grand_total, d.paid_total, d.doc_date,
      (select count(*)::int from documents x where x.type = 'sales_order' and x.parent_id = d.id) as orders
    from documents d
    where d.business_id = ${bid} and d.type = 'sale' and d.status = 'final' and d.contact_id = ${cid} and d.location_id = ${o.locationId}
      and d.trip_id is not distinct from ${o.tripId} and d.doc_no is not null and coalesce(d.sub_type, '') <> 'debit'
      and ${days.of(sql`d.doc_date`)} = ${days.today}
      and not exists (select 1 from documents r where r.parent_id = d.id and (r.type = 'sale_return' or (r.type = 'sale' and r.sub_type = 'debit')) and r.status <> 'cancelled')
    order by d.doc_date desc, d.id desc limit 1`);
  const r = rows[0];
  return r ? { id: Number(r.id), docNo: r.doc_no, grandTotal: String(r.grand_total), paidTotal: String(r.paid_total), docDate: String(r.doc_date), orders: Number(r.orders), customer: c.name } : null;
}

export const invoiceFromOrder = action({
  schema: z.object({
    orderId: z.coerce.number().int(),
    contactId: z.coerce.number().int().optional(),
    payments: z.array(paymentSchema),
    /** "Complete order": bill and hand over in one step. */
    markDelivered: z.boolean().default(false),
    /** With markDelivered: close open kitchen items even if the station hasn't finished. */
    forceKitchen: z.boolean().default(false),
    /** Add to the customer's bill from today (todaysBillForOrder) instead of a new bill. */
    appendTo: z.coerce.number().int().nullable().default(null),
    /** Pay part of the bill from the customer's wallet (their advances). */
    walletAmount: z.coerce.number().min(0).default(0),
    /** Loyalty points the customer pays with (modules/loyalty.md §6b). */
    points: z.coerce.number().min(0).default(0),
  }),
  permission: 'sales_order.create_invoice',
  run: async (input, session) => {
    return internalInvoiceFromOrder({ ...input, forceKitchen: input.markDelivered && input.forceKitchen }, session);
  },
});

/**
 * "Give, pay later": the order is billed with no new money and handed over, whether or not anyone accepted it first.
 * The bill stays due until the money is received on it. A walk-in only when the shop allows it (Settings › Accepting orders).
 */
export const giveUnpaid = action({
  schema: z.object({ orderId: z.coerce.number().int() }),
  permission: "sales_order.create_invoice",
  run: async ({ orderId }, session) => {
    if (!can(session, "sale.credit_sale")) throw new AppError("You need permission: sale.credit_sale (credit sale)");
    const db = await getDb(); const bid = session.business!.id;
    const [d] = await db.select({ status: s.documents.status, kitchen: s.documents.isKitchenOrder, kitchenStatus: s.documents.kitchenStatus, walkIn: s.contacts.isDefault }).from(s.documents)
      .leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(and(eq(s.documents.id, orderId), eq(s.documents.businessId, bid), eq(s.documents.type, "sales_order")));
    if (!d) throw new AppError("Order not found");
    if ((d.walkIn ?? true) && !orderAcceptOf(session.business!.settings as Record<string, unknown>).walkInUnpaid) throw new AppError("Walk-in customers must pay in full. The owner can change this in Settings › Accepting orders.");
    // a weight nobody has put in can't be billed as ordered
    if (d.kitchen && d.kitchenStatus !== "ready" && d.kitchenStatus !== "served" && await db.transaction((tx) => hasItemToWeigh(tx, orderId))) throw new AppError("Weigh the items and press Ready first");
    if (d.status === "draft") {
      if (!can(session, "sales_order.confirm")) throw new AppError("You need permission: sales_order.confirm");
      await db.transaction((tx) => acceptOrderTx(tx, bid, orderId, { userId: session.user.id, session }));
    }
    return internalInvoiceFromOrder({ orderId, payments: [], markDelivered: true, forceKitchen: true }, session);
  },
});

/** Mark a billed, finished order handed over (shared by the POS "Delivered" and the orders board). Null = not billed yet. */
async function setDelivered(session: Session, id: number, forceKitchen = false) {
  const db = await getDb();
  const bid = session.business!.id;
  return db.transaction(async (tx) => {
    const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid))).for("update");
    if (!d || d.status === "cancelled" || (d.type !== "sale" && d.type !== "sales_order")) throw new AppError("Order not found or cancelled");
    assertLocation(session, d.locationId);
    if (d.deliveryStatus === "delivered") throw new AppError("Already delivered");
    if (!isBilled(d.type, d.status)) return null;
    // Tickets hang off this document (the order, or a paid-first POS sale); a cancelled-items order ('voided') counts as done.
    let kitchenStatus: string | null = null;
    if (d.kitchenStatus && !["ready", "served", "voided"].includes(d.kitchenStatus)) {
      if (!forceKitchen) throw new AppError("The kitchen has not finished this order yet");
      kitchenStatus = await forceCompleteKitchen(tx, id, actorName(session));
    }
    const now = new Date();
    await tx.update(s.documents).set({ deliveryStatus: "delivered", deliveredAt: now, updatedAt: now }).where(eq(s.documents.id, id));
    // The linked invoice carries a copy of the order's kitchen status.
    // A running bill (several orders on one invoice) is handed over only when its last order is.
    if (d.parentId) {
      const [left] = await tx.select({ n: sql<number>`count(*)::int` }).from(s.documents)
        .where(and(eq(s.documents.type, "sales_order"), eq(s.documents.parentId, d.parentId), sql`${s.documents.id} <> ${id}`, sql`${s.documents.status} <> 'cancelled'`, sql`coalesce(${s.documents.deliveryStatus}, '') <> 'delivered'`));
      if (!Number(left?.n)) await tx.update(s.documents).set({ deliveryStatus: "delivered", deliveredAt: now, ...(kitchenStatus ? { kitchenStatus } : {}) }).where(eq(s.documents.id, d.parentId));
    }
    await logEvent(tx, { businessId: bid, userId: session.user.id, entity: d.type, entityId: id, action: "delivered" });
    return d;
  });
}

export const deliverOrder = action({
  schema: z.object({
    orderId: z.coerce.number().int(),
    /** Complete even if the station hasn't pressed Done (counter override). */
    forceKitchen: z.boolean().default(false),
  }),
  permission: 'sales_order.confirm',
  run: async ({ orderId, forceKitchen }, session) => {
    const d = await setDelivered(session, orderId, forceKitchen);
    if (d) {
      await notifyLocation(d.locationId);
      revalidatePath("/sales/orders"); revalidatePath("/pos");
      return { ok: true, id: orderId, docNo: d.docNo, grandTotal: d.grandTotal, change: "0.00" };
    }
    // Unbilled: bill it with no new money (must already be fully paid) and mark it delivered in the same transaction.
    return internalInvoiceFromOrder({ orderId, payments: [], markDelivered: true, requirePaid: true, forceKitchen }, session);
  },
});

/** Item count + "Name (qty), …" for an order in one pass over its lines. */
const ITEMS = sql<{ n: number; s: string | null }>`(select json_build_object('n', count(*), 's', string_agg(concat(coalesce(nullif(dl.description, ''), p.name || case when v.name <> 'DEFAULT' then ' - ' || v.name else '' end), ' (', trim_scale(dl.quantity), ')'), ', ' order by dl.line_no)) from document_lines dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id where dl.document_id = ${s.documents.id} and dl.quantity > 0)`; // not the items taken off or cancelled

/** Open orders the POS panel loads at once; past it the panel says how many it left out (`openTotal`). */
const POS_ORDERS_CAP = 100;

/** What the POS orders search matches on the server, past the loaded ones: bill / token no., customer name or mobile
 *  (digits, spaces or not), item names. `%` and `_` are literal. */
function orderMatch(q: string) {
  const t = q.trim().slice(0, 60);
  if (!t) return undefined;
  const like = `%${t.replace(/[\\%_]/g, (x) => `\\${x}`)}%`;
  const d = t.replace(/\D/g, "");
  return or(
    ilike(s.documents.docNo, like), ilike(s.documents.tokenNo, like), ilike(s.contacts.displayName, like), ilike(s.contacts.mobile, like),
    d.length >= 3 ? sql`regexp_replace(coalesce(${s.contacts.mobile}, ''), '\\D', '', 'g') like ${`%${d}%`}` : undefined,
    sql`exists (select 1 from document_lines dl join products p on p.id = dl.product_id
      where dl.document_id = ${s.documents.id} and (p.name ilike ${like} or dl.description ilike ${like}))`,
  );
}

export async function pendingOrders(session: Session, locationId: number, q?: string) {
  assertServerSession(session);
  const db = await getDb();
  const rows = await db.select({
    id: s.documents.id,
    type: s.documents.type,
    deliveryStatus: s.documents.deliveryStatus,
    deliveredAt: s.documents.deliveredAt,
    canDeliver: sql<boolean>`${BILLED} and ${KITCHEN_DONE} and (${DELIVERED}) is not true`,
    contactId: s.documents.contactId,
    docNo: s.documents.docNo,
    tokenNo: s.documents.tokenNo,
    orderType: s.documents.orderType,
    status: s.documents.status,
    kitchenStatus: s.documents.kitchenStatus,
    promisedAt: s.documents.promisedAt,
    grandTotal: s.documents.grandTotal,
    paidTotal: s.documents.paidTotal,
    /** the name a guest at a table gave, when the order is on the walk-in customer */
    customer: sql<string | null>`coalesce(case when ${s.contacts.isDefault} then nullif(${s.documents.meta}->'online'->>'name', '') end, ${s.contacts.displayName})`,
    /** the table or area it is for (docs/41) */
    table: TABLE_NAME,
    mobile: s.contacts.mobile,
    createdAt: s.documents.createdAt,
    items: ITEMS,
    online: sql<boolean>`${ONLINE}`, // placed on the shop front (docs/27)
    /** paid before the counter pressed Ready, with nothing for a station (orders.ts counterState) */
    counterPreparing: sql<boolean>`${COUNTER_PREPARING}`,
    /** an open item whose weight is still to be put in: sold by weight, or in kg / litres */
    toWeigh: sql<boolean>`${itemToWeigh(sql`${s.documents.id}`)}`,
    /** an open item at a station (Weigh "Always") */
    atStation: sql<boolean>`exists (select 1 from kitchen_ticket_lines tl join kitchen_tickets kt on kt.id = tl.ticket_id where kt.document_id = ${s.documents.id} and tl.status in ('sent', 'preparing'))`,
    // every open order at the location, not only the ones loaded (a window count runs before the limit)
    openTotal: sql<number>`(count(*) over ())::int`,
    // An open item at a station that has no screen (printer only): the counter must type the weight from the slip.
    noScreen: sql<boolean>`exists (select 1 from kitchen_tickets kt join kitchen_stations ks on ks.id = kt.station_id
      where kt.document_id = ${s.documents.id} and kt.status in ('sent', 'preparing') and not ks.has_display)`,
  })
  .from(s.documents)
  .leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId))
  .where(and(
    eq(s.documents.businessId, session.business!.id),
    eq(s.documents.locationId, locationId),
    KITCHEN_OR_ORDER,
    sql`(${DELIVERED}) is not true`,
    sql`${s.documents.status} not in ('cancelled', 'draft')`,
    q ? orderMatch(q) : undefined
  ))
  .orderBy(
    sql`case when ${s.documents.status} = 'ready' or ${s.documents.kitchenStatus} = 'ready' then 0
             when ${s.documents.status} = 'confirmed' or ${s.documents.kitchenStatus} in ('sent','preparing') then 1
             else 2 end`,
    asc(s.documents.promisedAt),
    desc(s.documents.id)
  )
  .limit(POS_ORDERS_CAP);
  return rows.map(({ items, ...r }) => ({ ...r, lines: Number(items?.n ?? 0), itemsSummary: items?.s ?? null }));
}

export async function getPendingOrdersAction(locationId: number, q?: string) {
  const session = await requirePermission("pos.access");
  if (!can(session, "location.access_all") && !session.locationIds.includes(Number(locationId))) return [];
  return pendingOrders(session, Number(locationId), typeof q === "string" ? q : undefined);
}

export async function listKitchenStations(session: Session, locationId: number) {
  assertServerSession(session);
  const db = await getDb();
  return db.select({
    id: s.kitchenStations.id,
    name: s.kitchenStations.name,
    code: s.kitchenStations.code,
    color: s.kitchenStations.color,
  })
  .from(s.kitchenStations)
  .where(and(
    eq(s.kitchenStations.businessId, session.business!.id),
    eq(s.kitchenStations.locationId, locationId),
    eq(s.kitchenStations.isActive, true),
    isNull(s.kitchenStations.deletedAt)
  ))
  .orderBy(asc(s.kitchenStations.sortOrder));
}

export async function getOrderDetailsAction(id: number) {
  const session = await requirePermission("pos.access");
  const db = await getDb();
  const d = await db.query.documents.findFirst({
    where: and(eq(s.documents.id, Number(id)), eq(s.documents.businessId, session.business!.id), eq(s.documents.type, "sales_order"))
  });
  if (!d || (d.locationId != null && !can(session, "location.access_all") && !session.locationIds.includes(d.locationId))) return null;
  const lines = await db.select({
    id: s.documentLines.id,
    variationId: s.documentLines.variationId,
    productId: s.documentLines.productId,
    productName: s.products.name,
    variationName: s.variations.name,
    unit: s.units.shortName,
    quantity: s.documentLines.quantity,
    orderedQuantity: s.documentLines.orderedQuantity,
    unitPrice: s.documentLines.unitPriceInc,
    lineTotal: s.documentLines.lineTotal,
    isKitchenItem: s.documentLines.isKitchenItem,
    kitchenNote: s.documentLines.kitchenNote,
  })
  .from(s.documentLines)
  .innerJoin(s.products, eq(s.products.id, s.documentLines.productId))
  .innerJoin(s.variations, eq(s.variations.id, s.documentLines.variationId))
  .leftJoin(s.units, eq(s.units.id, s.products.unitId))
  .where(eq(s.documentLines.documentId, id))
  .orderBy(asc(s.documentLines.lineNo));

  return { ...d, lines };
}

/** An order with no kitchen items that was paid before the counter pressed Ready (internalInvoiceFromOrder, markReadyTx). */
const COUNTER_PREPARING = sql`coalesce((${s.documents.meta}->>'counterPreparing')::boolean, false)`;
/** Billed = the customer has an invoice: a final POS sale, or a sales order that has been invoiced. */
const BILLED = sql`((${s.documents.type} = 'sale' and ${s.documents.status} = 'final') or (${s.documents.type} = 'sales_order' and ${s.documents.status} = 'invoiced'))`;
/** Kitchen finished (or nothing needed cooking): ready / served, or no kitchen lines at all. */
const KITCHEN_DONE = sql`(${s.documents.kitchenStatus} in ('ready', 'served') or (${s.documents.kitchenStatus} is null and not ${COUNTER_PREPARING}))`;
const DELIVERED = sql`${s.documents.deliveryStatus} = 'delivered'`;
/** Phone board tabs (New · Preparing · Ready · Done) split the orders with no overlap; waiting / cutting = the two halves of preparing. */
const NOT_DONE = sql`(${DELIVERED}) is not true and ${s.documents.status} <> 'cancelled'`;
const READY_NOW = sql`(${s.documents.status} = 'ready' or ${s.documents.kitchenStatus} in ('ready', 'served') or (${BILLED} and ${s.documents.kitchenStatus} is null and not ${COUNTER_PREPARING}))`;
const TO_ACCEPT = sql`(${s.documents.type} = 'sales_order' and ${s.documents.status} = 'draft')`;
const BOARD_TAB = {
  new: sql`${TO_ACCEPT}`,
  preparing: sql`${NOT_DONE} and not ${TO_ACCEPT} and not ${READY_NOW}`,
  done: sql`((${DELIVERED}) is true or ${s.documents.status} = 'cancelled')`,
  waiting: sql`${NOT_DONE} and not ${READY_NOW} and coalesce(${s.documents.kitchenStatus}, '') <> 'preparing'`,
  cutting: sql`${NOT_DONE} and not ${READY_NOW} and ${s.documents.kitchenStatus} = 'preparing'`,
  handover: sql`${NOT_DONE} and ${READY_NOW}`,
};
/** Orders board scope: sales orders, plus POS sales that were sent to the kitchen (paid first, cut after). */
const KITCHEN_OR_ORDER = sql`(${s.documents.type} = 'sales_order' or (${s.documents.type} = 'sale' and ${s.documents.isKitchenOrder} and ${s.documents.status} <> 'draft' and ${s.documents.parentId} is null))`;

/** An order placed on the shop front (Store API, docs/27 §7b). */
/** The table's name, from its code on the order. */
const TABLE_NAME = sql<string | null>`(select t.name from tables_ t where t.id = ${s.documents.tableId})`;
const ONLINE = sql`(${s.documents.type} = 'sales_order' and ${s.documents.source} = 'web')`;
/** What the orders list shows of an online order: guest or signed in, how it is paid, what came in online. */
export type OnlineListInfo = { /** from a table's code (docs/41) */ qr: boolean; guest: boolean; payment: "cod" | "pay_at_pickup" | "online" | "later" | "cash" | null; paid: string | null; method: string | null; failed: boolean; /** paid with test keys: no real money */ test: boolean };

type OrderListQuery = { search?: string; status?: string; orderType?: string; from?: string; when?: string; date?: string; pay?: string };
/** The orders list's filters except the status tab (expects `contacts` joined): the list and the counts above it share them. */
function orderFilters(session: Session, q: OrderListQuery): SQL[] {
  const conds: SQL[] = [];
  if (q.orderType && q.orderType !== "all") {
    conds.push(eq(s.documents.orderType, q.orderType));
  }
  // docs/27 — From: Online (the shop front) / In shop (everything else)
  if (q.from === "online") conds.push(ONLINE);
  else if (q.from === "shop") conds.push(sql`not (${ONLINE})`);
  const days = shopDayOf(session.business);
  const day = days.of(sql`coalesce(${s.documents.promisedAt}, ${s.documents.docDate})`), today = days.today;
  if (q.date && /^\d{4}-\d{2}-\d{2}$/.test(q.date)) conds.push(sql`${day} = ${q.date}::date`);
  else if (q.when === "today") conds.push(sql`${day} = ${today}`);
  else if (q.when === "tomorrow") conds.push(sql`${day} = ${today} + 1`);
  else if (q.when === "upcoming") conds.push(sql`${day} > ${today}`);
  else if (q.when === "overdue") conds.push(sql`${s.documents.promisedAt} < now() and (${DELIVERED}) is not true and ${s.documents.status} <> 'cancelled'`);
  if (q.pay === "paid") conds.push(sql`${s.documents.paidTotal} >= ${s.documents.grandTotal} - 0.005`);
  else if (q.pay === "unpaid") conds.push(sql`${s.documents.paidTotal} < ${s.documents.grandTotal} - 0.005`);
  if (q.search) {
    const term = `%${q.search.trim()}%`;
    conds.push(or(ilike(s.documents.docNo, term), ilike(s.documents.tokenNo, term), ilike(s.contacts.displayName, term), ilike(s.contacts.mobile, term), sql`${s.documents.meta}->'online'->>'name' ilike ${term}`, sql`${TABLE_NAME} ilike ${term}`)!);
  }
  return conds;
}

/** Tab and tile counts; with `q` they follow the list's filters (not its status tab). */
export async function salesOrdersKpis(session: Session, q: OrderListQuery = {}) {
  assertServerSession(session);
  const db = await getDb();
  const bid = session.business!.id;
  const extra = orderFilters(session, q);
  // a sub-select, so the bare column names below stay unambiguous
  const shown = extra.length ? inArray(s.documents.id, db.select({ id: s.documents.id }).from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId)).where(and(eq(s.documents.businessId, bid), ...extra))) : undefined;
  const r = await db.select({
    // Kitchen orders = sales orders + direct POS sales that went to a station (type 'sale', is_kitchen_order)
    open: sql<number>`count(*) filter (where (type = 'sales_order' and status in ('draft', 'confirmed')) or (type = 'sale' and status = 'final' and kitchen_status in ('sent', 'preparing')))`,
    ready: sql<number>`count(*) filter (where (type = 'sales_order' and status = 'ready') or (type = 'sale' and status = 'final' and kitchen_status = 'ready'))`,
    invoicedToday: sql<number>`count(*) filter (where ((type = 'sales_order' and status = 'invoiced') or type = 'sale') and updated_at >= ${shopDayOf(session.business).begins(shopDayOf(session.business).today)})`,
    toDeliver: sql<number>`count(*) filter (where ${BILLED} and ${KITCHEN_DONE} and (${DELIVERED}) is not true and status <> 'cancelled')`,
    totalOpenAmt: sql<string>`coalesce(sum(grand_total) filter (where type = 'sales_order' and status in ('draft', 'confirmed', 'ready')), 0)`,
    waiting: sql<number>`count(*) filter (where ${BOARD_TAB.waiting})`,
    cutting: sql<number>`count(*) filter (where ${BOARD_TAB.cutting})`,
    handover: sql<number>`count(*) filter (where ${BOARD_TAB.handover})`,
    fresh: sql<number>`count(*) filter (where ${BOARD_TAB.new})`,
    preparing: sql<number>`count(*) filter (where ${BOARD_TAB.preparing})`,
    // docs/27 — online orders still waiting for staff to confirm them, the oldest, and how many are already paid online
    onlineToConfirm: sql<number>`count(*) filter (where ${ONLINE} and status = 'draft')`,
    onlineOldest: sql<string | null>`min(created_at) filter (where ${ONLINE} and status = 'draft')`,
    onlinePaid: sql<number>`count(*) filter (where ${ONLINE} and status = 'draft' and exists (select 1 from ecom_online_payments op where op.business_id = documents.business_id and op.document_id = documents.id and op.status = 'paid'))`,
  })
  .from(s.documents)
  .where(and(eq(s.documents.businessId, bid), KITCHEN_OR_ORDER, locationFilter(session), shown));

  return {
    open: Number(r[0]?.open ?? 0),
    ready: Number(r[0]?.ready ?? 0),
    invoicedToday: Number(r[0]?.invoicedToday ?? 0),
    toDeliver: Number(r[0]?.toDeliver ?? 0),
    totalOpenAmt: r[0]?.totalOpenAmt ?? "0",
    waiting: Number(r[0]?.waiting ?? 0),
    cutting: Number(r[0]?.cutting ?? 0),
    handover: Number(r[0]?.handover ?? 0),
    fresh: Number(r[0]?.fresh ?? 0),
    preparing: Number(r[0]?.preparing ?? 0),
    onlineToConfirm: Number(r[0]?.onlineToConfirm ?? 0),
    onlineOldest: r[0]?.onlineOldest ? new Date(r[0].onlineOldest) : null,
    onlinePaid: Number(r[0]?.onlinePaid ?? 0),
  };
}


/** Hand the finished, billed order to the customer — the last step on the orders board (kitchen-orders.md §5). */
export const markDelivered = action({
  schema: z.object({ id: z.coerce.number().int() }),
  permission: "kitchen.orders.mark_served",
  run: async ({ id }, session) => {
    const d = await setDelivered(session, id);
    if (!d) throw new AppError("Bill the order first (collect balance), then mark it delivered");
    await notifyLocation(d.locationId);
    revalidatePath("/sales/orders"); revalidatePath("/pos");
    return { ok: true };
  },
});


/** Delivery-date buckets for the orders board, on the promised time in the business's time zone. */
export type OrderWhen = "all" | "today" | "tomorrow" | "upcoming" | "overdue";

export async function listSalesOrders(session: Session, q: OrderListQuery & { page?: number; pageSize?: number }) {
  assertServerSession(session);
  const db = await getDb();
  const bid = session.business!.id;
  const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 30;
  const conds = [eq(s.documents.businessId, bid), KITCHEN_OR_ORDER];
  const lf = locationFilter(session); if (lf) conds.push(lf);

  if (q.status && q.status !== "all") {
    if (q.status === "active") {
      // everything still owed to a customer: not delivered, not cancelled
      conds.push(sql`(${DELIVERED}) is not true and ${s.documents.status} <> 'cancelled'`);
    } else if (q.status in BOARD_TAB) {
      conds.push(BOARD_TAB[q.status as keyof typeof BOARD_TAB]);
    } else if (q.status === "to_deliver") {
      conds.push(sql`${BILLED} and ${KITCHEN_DONE} and (${DELIVERED}) is not true`);
    } else if (q.status === "delivered") {
      conds.push(DELIVERED);
    } else if (q.status === "open") {
      conds.push(sql`((${s.documents.type} = 'sales_order' and ${s.documents.status} in ('draft', 'confirmed')) or (${s.documents.type} = 'sale' and ${s.documents.kitchenStatus} in ('sent', 'preparing')))`);
    } else if (q.status === "ready") {
      conds.push(sql`((${s.documents.type} = 'sales_order' and ${s.documents.status} = 'ready') or (${s.documents.type} = 'sale' and ${s.documents.kitchenStatus} = 'ready'))`);
    } else if (q.status === "invoiced") {
      conds.push(sql`((${s.documents.type} = 'sales_order' and ${s.documents.status} = 'invoiced') or (${s.documents.type} = 'sale' and ${s.documents.status} = 'final'))`);
    } else {
      conds.push(eq(s.documents.status, q.status));
    }
  }
  conds.push(...orderFilters(session, q));

  const where = and(...conds);

  const rows = await db.select({
    id: s.documents.id,
    type: s.documents.type,
    deliveryStatus: s.documents.deliveryStatus,
    deliveredAt: s.documents.deliveredAt,
    canDeliver: sql<boolean>`${BILLED} and ${KITCHEN_DONE} and (${DELIVERED}) is not true`,
    docNo: s.documents.docNo,
    tokenNo: s.documents.tokenNo,
    docDate: s.documents.docDate,
    createdAt: s.documents.createdAt,
    status: s.documents.status,
    kitchenStatus: s.documents.kitchenStatus,
    orderType: s.documents.orderType,
    promisedAt: s.documents.promisedAt,
    cancelledReason: s.documents.cancelledReason,
    cancelledAt: s.documents.cancelledAt,
    /** the bill an invoiced order became */
    billId: sql<number | null>`(select b.id from documents b where b.id = ${s.documents.parentId} and b.type = 'sale')`,
    billNo: sql<string | null>`(select b.doc_no from documents b where b.id = ${s.documents.parentId} and b.type = 'sale')`,
    /** when the kitchen (or, with no kitchen items, the counter) started on it, and when it was finished */
    preparingAt: sql<string | null>`coalesce((select min(tl.preparing_at) from kitchen_ticket_lines tl join kitchen_tickets kt on kt.id = tl.ticket_id where kt.document_id = ${s.documents.id}), (${s.documents.meta}->>'preparingAt')::timestamptz)`,
    counterPreparing: sql<boolean>`${COUNTER_PREPARING}`,
    readyAt: sql<string | null>`(select max(tl.ready_at) from kitchen_ticket_lines tl join kitchen_tickets kt on kt.id = tl.ticket_id where kt.document_id = ${s.documents.id})`,
    grandTotal: s.documents.grandTotal,
    paidTotal: s.documents.paidTotal,
    /** the name a guest at a table gave, when the order is on the walk-in customer */
    customer: sql<string | null>`coalesce(case when ${s.contacts.isDefault} then nullif(${s.documents.meta}->'online'->>'name', '') end, ${s.contacts.displayName})`,
    /** the table or area it is for (docs/41) */
    table: TABLE_NAME,
    walkIn: s.contacts.isDefault,
    customerMobile: s.contacts.mobile,
    location: s.locations.name,
    items: ITEMS,
    /** "Chicken curry cut 2 kg, Eggs 12 pcs" (the phone card) */
    itemsText: sql<string | null>`(select string_agg(concat(coalesce(nullif(dl.description, ''), p.name || case when v.name <> 'DEFAULT' then ' - ' || v.name else '' end), ' ', trim_scale(dl.quantity::numeric), ' ' || u.short_name), ', ' order by dl.line_no)
      from document_lines dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id left join units u on u.id = coalesce(dl.unit_id, p.unit_id) where dl.document_id = ${s.documents.id} and dl.quantity > 0)`,
    online: sql<OnlineListInfo | null>`case when ${ONLINE} then jsonb_build_object(
      'qr', coalesce(${s.documents.meta}->'online'->>'channel' = 'qr', false),
      'guest', coalesce((${s.documents.meta}->'online'->>'guest')::boolean, false) and coalesce(${s.documents.meta}->'online'->>'channel', '') <> 'qr',
      'payment', ${s.documents.meta}->'online'->>'payment',
      'test', coalesce(${s.documents.meta}->'online'->>'payment' = 'online' and (${s.documents.meta}->'online'->>'test')::boolean, false),
      'paid', coalesce((select sum(op.amount)::text from ecom_online_payments op where op.business_id = ${s.documents.businessId} and op.document_id = ${s.documents.id} and op.status = 'paid'),
        case when ${s.documents.meta}->'online'->>'paymentStatus' = 'paid' then ${s.documents.paidTotal}::text end),
      'method', (select op.method from ecom_online_payments op where op.business_id = ${s.documents.businessId} and op.document_id = ${s.documents.id} and op.status = 'paid' order by op.paid_at desc nulls last limit 1),
      'failed', exists (select 1 from ecom_online_payments op where op.business_id = ${s.documents.businessId} and op.document_id = ${s.documents.id} and op.status = 'failed')
    ) end`,
  })
  .from(s.documents)
  .leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId))
  .leftJoin(s.locations, eq(s.locations.id, s.documents.locationId))
  .where(where)
  .orderBy(
    // Live board (active / in kitchen / ready / to deliver): ready orders float up so they get handed over; history
    // views (delivered, cancelled, invoiced, all) are plain newest first.
    q.when === "tomorrow" || q.when === "upcoming" || q.date ? sql`coalesce(${s.documents.promisedAt}, ${s.documents.docDate}) asc` :
    // the phone tabs: the longest-waiting customer first; Preparing by the time promised
    q.status === "new" ? sql`${s.documents.createdAt} asc` : q.status === "preparing" ? sql`coalesce(${s.documents.promisedAt}, ${s.documents.createdAt}) asc` :
    ["delivered", "cancelled", "invoiced", "all", "done"].includes(q.status ?? "") ? sql`null::int` /* a bare 0 would mean "column 0" */ : sql`case when ${s.documents.status} = 'ready' or (${s.documents.type} = 'sale' and ${s.documents.kitchenStatus} = 'ready') then 0
             when ${s.documents.status} = 'confirmed' or (${s.documents.type} = 'sale' and ${s.documents.kitchenStatus} in ('sent','preparing')) then 1
             when ${s.documents.status} = 'draft' then 2 else 3 end`,
    desc(s.documents.id)
  )
  .limit(pageSize)
  .offset((page - 1) * pageSize);

  const cnt = await db.select({ n: sql<number>`count(*)` })
    .from(s.documents)
    .leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId))
    .where(where);

  return { rows: rows.map(({ items, ...r }) => ({ ...r, lineCount: Number(items?.n ?? 0), itemsSummary: items?.s ?? null })), total: Number(cnt[0]?.n ?? 0), page, pageSize };
}

export async function getSalesOrder(session: Session, id: number) {
  assertServerSession(session);
  const db = await getDb();
  const bid = session.business!.id;
  const d = await db.query.documents.findFirst({
    where: and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "sales_order")),
  });
  // same locations as the orders list (locationFilter): an order elsewhere is "not found", not shown by its id
  if (!d || (d.locationId != null && !can(session, "location.access_all") && !session.locationIds.includes(d.locationId))) return null;

  const [lines, customer, location, user, tickets, [table]] = await Promise.all([
    db.select({
      id: s.documentLines.id,
      lineNo: s.documentLines.lineNo,
      productId: s.documentLines.productId,
      variationId: s.documentLines.variationId,
      productName: s.products.name,
      category: sql<string | null>`(select c.name from ${s.categories} c where c.id = ${s.products.categoryId})`,
      variationName: s.variations.name,
      unit: s.units.shortName,
      quantity: s.documentLines.quantity,
      orderedQuantity: s.documentLines.orderedQuantity,
      unitPriceInc: s.documentLines.unitPriceInc,
      unitPriceExc: s.documentLines.unitPriceExc,
      unitPriceBeforeDiscount: s.documentLines.unitPriceBeforeDiscount,
      lineDiscountType: s.documentLines.lineDiscountType,
      lineDiscountValue: s.documentLines.lineDiscountValue,
      taxRate: s.documentLines.taxRate,
      lineTotal: s.documentLines.lineTotal,
      isKitchenItem: s.documentLines.isKitchenItem,
      kitchenNote: s.documentLines.kitchenNote,
      qtyEditableInKitchen: s.products.qtyEditableInKitchen,
      kitchenQtyTolerancePercent: s.products.kitchenQtyTolerancePercent,
    })
    .from(s.documentLines)
    .innerJoin(s.products, eq(s.products.id, s.documentLines.productId))
    .innerJoin(s.variations, eq(s.variations.id, s.documentLines.variationId))
    .leftJoin(s.units, eq(s.units.id, s.products.unitId))
    .where(eq(s.documentLines.documentId, id))
    .orderBy(asc(s.documentLines.lineNo)),

    d.contactId ? db.query.contacts.findFirst({ where: eq(s.contacts.id, d.contactId) }) : Promise.resolve(null),
    d.locationId ? db.query.locations.findFirst({ where: eq(s.locations.id, d.locationId) }) : Promise.resolve(null),
    db.query.users.findFirst({ where: eq(s.users.id, d.createdBy) }),
    db.select({
      ticket: s.kitchenTickets,
      stationName: s.kitchenStations.name,
      stationColor: s.kitchenStations.color,
    })
    .from(s.kitchenTickets)
    .innerJoin(s.kitchenStations, eq(s.kitchenStations.id, s.kitchenTickets.stationId))
    .where(eq(s.kitchenTickets.documentId, id))
    .orderBy(asc(s.kitchenTickets.ticketNo)),
    d.tableId ? db.select({ name: s.tables_.name }).from(s.tables_).where(eq(s.tables_.id, d.tableId)) : Promise.resolve([]),
  ]);

  const ticketIds = tickets.map((t) => t.ticket.id);
  const ticketLines = ticketIds.length
    ? await db.select({
        id: s.kitchenTicketLines.id,
        ticketId: s.kitchenTicketLines.ticketId,
        documentLineId: s.kitchenTicketLines.documentLineId,
        quantity: s.kitchenTicketLines.quantity,
        confirmedQty: s.kitchenTicketLines.confirmedQty,
        confirmedBy: s.kitchenTicketLines.confirmedBy,
        confirmedFrom: s.kitchenTicketLines.confirmedFrom,
        status: s.kitchenTicketLines.status,
      }).from(s.kitchenTicketLines).where(inArray(s.kitchenTicketLines.ticketId, ticketIds))
    : [];

  return {
    ...d,
    lines,
    customer: customer ?? null,
    location: location ?? null,
    table: table?.name ?? null,
    createdByName: user ? `${user.firstName} ${user.lastName ?? ""}`.trim() : "",
    tickets: tickets.map((t) => ({
      ...t.ticket,
      stationName: t.stationName,
      stationColor: t.stationColor,
      lines: ticketLines.filter((tl) => tl.ticketId === t.ticket.id),
    })),
  };
}

/** Signed key for the public queue display link of a location (see QueueLinkCard). */
export async function queueKeyFor(session: Session, locationId: number) {
  assertServerSession(session);
  return sign("queue", await queueKeyValue(locationId));
}
/**
 * What the queue key signs: the location, prefixed with the business where businesses have their own database —
 * location ids repeat there, so a key from one business must not open another's queue (lib/db/tenant.ts).
 */
const queueKeyValue = async (locationId: number) => `${await (await import("@/lib/db/tenant")).tenantScopeKey()}${locationId}`;
/** The shareable link of a location's token queue screen: its key, plus the business hint when it has its own database. */
export async function queuePathFor(session: Session, locationId: number) {
  const hint = await (await import("@/lib/db/tenant")).screenLinkHint(session.business!.id);
  return `/queue/${locationId}?k=${await queueKeyFor(session, locationId)}${hint ? `&${hint}` : ""}`;
}

/**
 * Public token display (/queue/[locationId]?k=…): no login, so the signed key is required and only token numbers
 * and the location name leave the server. Today's orders only.
 */
export async function getQueueTokensAction(locationId: number, key: string) {
  const locId = Number(locationId);
  if (!Number.isInteger(locId) || !(await verify("queue", await queueKeyValue(locId), typeof key === "string" ? key : null))) return null;
  const db = await getDb();
  const [loc, orders] = await Promise.all([
    db.query.locations.findFirst({ where: eq(s.locations.id, locId) }),
    db.execute<{
      id: number;
      token_no: string | null;
      status: string;
      kitchen_status: string | null;
      created_at: string;
      customer_name: string | null;
      customer_mobile: string | null;
    }>(sql`
      select d.id, d.token_no, d.status, d.kitchen_status, d.created_at::text,
             -- a named customer is shown on the tile (name, phone ending, time); the walk-in customer is not
             case when c.is_default then null else c.display_name end as customer_name,
             case when c.is_default then null else c.mobile end as customer_mobile
      from documents d
      join locations l on l.id = d.location_id and l.business_id = d.business_id
      join businesses b on b.id = d.business_id
      cross join lateral (select make_interval(hours => coalesce((b.settings->>'day_start')::int, 0)) as h) st
      left join contacts c on c.id = d.contact_id
      where d.location_id = ${locId}
        and d.token_no is not null
        -- today's tokens only, on the shop's clock and day: numbers restart daily, so yesterday's #043 must never sit next to today's #001
        and d.created_at >= (date_trunc('day', (now() - st.h) at time zone b.time_zone) at time zone b.time_zone) + st.h
        and (
          (d.type = 'sales_order' and d.status in ('confirmed', 'ready', 'invoiced'))
          or
          (d.type = 'sale' and d.is_kitchen_order and d.status = 'final' and d.parent_id is null)
        )
        and (d.delivery_status is null or d.delivery_status <> 'delivered')
      order by d.id asc
    `)
  ]);
  if (!loc) return null;

  // Nothing to cook (kitchen status empty) counts as ready, same as the orders board.
  const isReady = (o: { status: string; kitchen_status: string | null }) =>
    o.status === "ready" || o.kitchen_status === "ready" || o.kitchen_status === "served" || o.kitchen_status == null;

  // Public screen: only the last 4 digits of the phone leave the server.
  const tile = (o: (typeof orders)[number]) => ({
    id: o.id,
    tokenNo: o.token_no!,
    orderedAt: o.created_at,
    customer: o.customer_name ? { name: o.customer_name, phoneEnd: (o.customer_mobile ?? "").replace(/\D/g, "").slice(-4) || null } : null,
  });
  return {
    topic: await liveTopic(locId),
    locationName: loc.name ?? "Store",
    ready: orders.filter(isReady).map(tile),
    preparing: orders.filter((o) => !isReady(o) && o.kitchen_status !== "voided").map(tile),
  };
}

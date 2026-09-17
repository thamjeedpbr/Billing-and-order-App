"use server";
import { revalidatePath } from "next/cache";
import { and, eq, sql, inArray, asc, desc, isNull, or, ilike } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { can, type Session } from "@/lib/auth/session";
import { computeLine, computeTotals, insertDocument, taxContextFor, type LineInput, refreshPaid } from "./documents";
import { nextToken, sendToKitchen, voidKitchenLines, checkAllReady } from "./kitchen";

const num = z.preprocess((v) => (v === "" || v == null ? "0" : v), z.coerce.number());
const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());
const paymentSchema = z.object({ paymentMethodId: z.coerce.number().int(), accountId: optInt, amount: z.coerce.number().positive(), referenceNo: z.string().trim().nullable().default(null), tendered: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().nullable()) });

const lineSchema = z.object({
  variationId: z.coerce.number().int(), quantity: z.coerce.number().positive(),
  unitPrice: num.pipe(z.number().min(0)), priceMode: z.enum(["inclusive", "exclusive"]).default("inclusive"),
  discountType: z.enum(["fixed", "percentage"]).nullable().default(null), discountValue: num.pipe(z.number().min(0)).default(0),
  taxCategoryId: optInt, isKitchenItem: z.boolean().default(false), kitchenNote: z.string().trim().nullable().default(null),
});

const salesOrderSchema = z.object({
  status: z.enum(["draft", "confirmed"]),
  locationId: z.coerce.number().int(),
  contactId: optInt,
  priceGroupId: optInt,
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
  lines: z.array(lineSchema).min(1),
  payments: z.array(paymentSchema).default([]),
});

export const createSalesOrder = action({
  schema: salesOrderSchema, permission: 'sales_order.create',
  run: async (input, session) => {
    const db = await getDb();
    const bid = session.business!.id;
    return db.transaction(async (tx) => {
      let contactId = input.contactId;
      if (!contactId) {
        const def = await tx.query.contacts.findFirst({ where: and(eq(s.contacts.businessId, bid), eq(s.contacts.isDefault, true)) });
        if (def) {
          contactId = def.id;
        } else {
          const anyCust = await tx.query.contacts.findFirst({ where: eq(s.contacts.businessId, bid) });
          if (anyCust) {
            contactId = anyCust.id;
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
      }
      const at = new Date();
      const ctx = await taxContextFor(tx, bid, input.locationId, contactId, at.toISOString().slice(0, 10));
      
      const lines = [];
      let n = 1;
      for (const l of input.lines) {
        const computed = await computeLine(tx, ctx, { ...l, priceMode: l.priceMode } as LineInput, n++);
        lines.push({ ...computed, isKitchenItem: l.isKitchenItem, kitchenNote: l.kitchenNote });
      }

      const totals = computeTotals(lines, { discountType: input.discountType, discountValue: input.discountValue, shippingCharges: input.shippingCharges });
      
      let tokenNo = null;
      if (input.status === 'confirmed') {
        tokenNo = await nextToken(tx, bid, input.locationId);
      }

      const resolvedPromisedAt = input.promisedAt
        ? new Date(input.promisedAt)
        : input.promisedMins
          ? new Date(Date.now() + input.promisedMins * 60000)
          : null;

      const d = await insertDocument(tx, session, {
        type: 'sales_order', status: input.status, docType: 'sales_order',
        header: {
          locationId: input.locationId, contactId, orderType: input.orderType,
          docDate: at,
          promisedAt: resolvedPromisedAt,
          stationId: input.stationId, tableId: input.tableId, covers: input.covers,
          notes: input.notes, staffNote: input.staffNote, tokenNo,
          isKitchenOrder: lines.some(l => l.isKitchenItem)
        },
        lines, totals
      });

      if (input.status === 'confirmed' && input.payments.length > 0) {
        const methodRows = await tx.select({ id: s.paymentMethods.id, defaultAccountId: s.paymentMethods.defaultAccountId }).from(s.paymentMethods).where(inArray(s.paymentMethods.id, input.payments.map((p) => p.paymentMethodId)));
        for (const p of input.payments) {
          const m = methodRows.find((k) => k.id === p.paymentMethodId);
          const accountId = p.accountId ?? m?.defaultAccountId ?? null;
          const [pay] = await tx.insert(s.payments).values({
            businessId: bid, locationId: input.locationId, contactId, direction: 'in',
            paymentMethodId: p.paymentMethodId, accountId, amount: p.amount.toString(),
            paidAt: at, referenceNo: p.referenceNo, createdBy: session.user.id
          }).returning({ id: s.payments.id });
          await tx.insert(s.paymentAllocations).values({ paymentId: pay!.id, documentId: d.id, amount: p.amount.toString() });
        }
        await refreshPaid(tx, d.id);
      }

      if (input.status === 'confirmed' && lines.some(l => l.isKitchenItem)) {
        await sendToKitchen(tx, d.id, bid, input.locationId, session.user.id);
      }

      revalidatePath("/sales/orders");
      revalidatePath("/pos");
      return { id: d.id, docNo: d.docNo, tokenNo };
    });
  }
});

export const confirmOrder = action({
  schema: z.object({ id: z.coerce.number().int() }), permission: 'sales_order.confirm',
  run: async ({ id }, session) => {
    const db = await getDb();
    const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const d = await tx.query.documents.findFirst({ where: and(eq(s.documents.id, id), eq(s.documents.businessId, bid)) });
      if (!d || d.status !== 'draft') throw new AppError("Order not found or not draft");

      const tokenNo = await nextToken(tx, bid, d.locationId!);
      await tx.update(s.documents).set({ status: 'confirmed', tokenNo }).where(eq(s.documents.id, id));

      if (d.isKitchenOrder) {
        await sendToKitchen(tx, d.id, bid, d.locationId!, session.user.id);
      }

      revalidatePath("/sales/orders");
      revalidatePath(`/sales/orders/${id}`);
      return { ok: true };
    });
  }
});

export const cancelOrder = action({
  schema: z.object({ id: z.coerce.number().int(), reason: z.string().trim().min(1) }),
  permission: 'pos.access',
  run: async ({ id, reason }, session) => {
    if (!can(session, 'sales_order.cancel') && !can(session, 'pos.access') && !can(session, 'kitchen.cancel_sent')) {
      throw new AppError("You do not have permission to cancel this order");
    }
    const db = await getDb();
    const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const d = await tx.query.documents.findFirst({ where: and(eq(s.documents.id, id), eq(s.documents.businessId, bid)) });
      if (!d || d.status === 'cancelled') throw new AppError("Order not found or already cancelled");
      if (d.status === 'invoiced') throw new AppError("Cannot cancel an already completed / invoiced order");

      const lines = await tx.select({ id: s.kitchenTicketLines.id }).from(s.kitchenTicketLines)
        .innerJoin(s.documentLines, eq(s.documentLines.id, s.kitchenTicketLines.documentLineId))
        .where(eq(s.documentLines.documentId, id));
      if (lines.length) {
        await voidKitchenLines(tx, lines.map(l => l.id), reason, session.user.id);
      }

      await tx.update(s.kitchenTickets)
        .set({ status: 'voided' })
        .where(and(eq(s.kitchenTickets.documentId, id), sql`${s.kitchenTickets.status} != 'served'`));

      // Void any payments and allocations associated with this order
      const allocs = await tx.select({ paymentId: s.paymentAllocations.paymentId }).from(s.paymentAllocations).where(eq(s.paymentAllocations.documentId, id));
      await tx.delete(s.paymentAllocations).where(eq(s.paymentAllocations.documentId, id));
      if (allocs.length) {
        await tx.update(s.payments).set({ deletedAt: new Date() }).where(inArray(s.payments.id, allocs.map((a) => a.paymentId)));
      }

      await tx.update(s.documents).set({
        status: 'cancelled',
        kitchenStatus: 'voided',
        paidTotal: '0',
        paymentStatus: 'due',
        cancelledAt: new Date(),
        cancelledReason: reason,
      }).where(eq(s.documents.id, id));

      revalidatePath("/sales/orders");
      revalidatePath(`/sales/orders/${id}`);
      revalidatePath("/pos");
      revalidatePath("/payments/accounts");
      revalidatePath("/register");
      return { ok: true };
    });
  }
});

async function internalInvoiceFromOrder(
  { orderId, contactId, payments }: { orderId: number; contactId?: number; payments: Array<{ paymentMethodId: number; accountId?: number | null; amount: number; referenceNo?: string | null; tendered?: number | null }> },
  session: Session
) {
  const db = await getDb();
  const bid = session.business!.id;
  const d = await db.query.documents.findFirst({ where: and(eq(s.documents.id, orderId), eq(s.documents.businessId, bid)) });
  if (!d || (d.status !== 'confirmed' && d.status !== 'ready')) throw new AppError("Order not found or not ready for invoicing");

  if (d.isKitchenOrder) {
    const ready = await checkAllReady(db, orderId);
    if (!ready && !can(session, "sale.finalise_without_kitchen_confirmation")) {
      throw new AppError("Some kitchen items are not ready yet");
    }
  }

  const lines = await db.select().from(s.documentLines).where(eq(s.documentLines.documentId, orderId));
  const advancePaid = Number(d.paidTotal || 0);

  const { saveSale } = await import("./sales");
  
  const targetContactId = contactId ?? d.contactId;

  const invoiceData = {
    status: "final" as const,
    subType: "invoice" as const,
    contactId: targetContactId,
    locationId: d.locationId!,
    priceGroupId: d.priceGroupId,
    orderType: (d.orderType as "dine_in" | "takeaway" | "delivery" | null) ?? null,
    tableId: d.tableId,
    covers: d.covers,
    stationId: d.stationId,
    staffNote: d.staffNote,
    discountType: (d.discountType as "fixed" | "percentage" | null) ?? null,
    discountValue: Number(d.discountValue),
    shippingCharges: Number(d.shippingCharges),
    advancePaid,
    fromOrder: { id: d.id, tokenNo: d.tokenNo, kitchenStatus: d.kitchenStatus },
    lines: lines.map(l => ({
      variationId: l.variationId,
      quantity: Number(l.quantity),
      unitPrice: Number(l.unitPriceBeforeDiscount),
      priceMode: "inclusive" as const,
      discountType: (l.lineDiscountType as "fixed" | "percentage" | null) ?? null,
      discountValue: Number(l.lineDiscountValue),
      taxCategoryId: l.taxCategoryId,
      note: l.kitchenNote || l.note || null,
      isKitchenItem: l.isKitchenItem ?? false,
      kitchenNote: l.kitchenNote || null,
    })),
    payments: payments
  };

  const result = await saveSale(invoiceData);
  if (!result.ok) {
    throw new AppError(result.error.message);
  }

  // Transfer advance payment allocations from the order to the finalized invoice
  if (advancePaid > 0) {
    await db.update(s.paymentAllocations)
      .set({ documentId: result.data.id })
      .where(eq(s.paymentAllocations.documentId, orderId));
    await refreshPaid(db, result.data.id);
  }

  await db.update(s.documents).set({
    status: 'invoiced',
    deliveryStatus: 'delivered',
    deliveredAt: new Date(),
    parentId: result.data.id,
    ...(contactId ? { contactId } : {})
  }).where(eq(s.documents.id, orderId));

  // Billing does not clear the station screen: the cutter finishes and presses Done (or the item is cancelled).
  // Paying before cutting only locks the quantities (KDS shows "PAID", confirm without changing weight).

  revalidatePath("/sales/orders");
  revalidatePath(`/sales/orders/${orderId}`);
  revalidatePath("/pos");
  return result.data;
}

export const invoiceFromOrder = action({
  schema: z.object({
    orderId: z.coerce.number().int(),
    contactId: z.coerce.number().int().optional(),
    payments: z.array(paymentSchema),
  }),
  permission: 'sales_order.create_invoice',
  run: async (input, session) => {
    return internalInvoiceFromOrder(input, session);
  },
});

export const deliverOrder = action({
  schema: z.object({
    orderId: z.coerce.number().int(),
  }),
  permission: 'sales_order.confirm',
  run: async ({ orderId }, session) => {
    const db = await getDb();
    const bid = session.business!.id;
    const d = await db.query.documents.findFirst({
      where: and(eq(s.documents.id, orderId), eq(s.documents.businessId, bid)),
    });
    if (!d || d.status === "invoiced" || d.status === "cancelled") {
      throw new AppError("Order not found or already completed");
    }
    const due = Math.max(0, Number(d.grandTotal) - Number(d.paidTotal));
    if (due > 0.005) {
      throw new AppError(`Order has an unpaid balance of ${due.toFixed(2)}. Please collect payment before delivering.`);
    }

    // When already paid, finalize bill and mark delivered with 0 additional payments
    return internalInvoiceFromOrder({ orderId, payments: [] }, session);
  },
});

export async function pendingOrders(session: Session, locationId: number) {
  const db = await getDb();
  return db.select({
    id: s.documents.id,
    contactId: s.documents.contactId,
    docNo: s.documents.docNo,
    tokenNo: s.documents.tokenNo,
    orderType: s.documents.orderType,
    status: s.documents.status,
    kitchenStatus: s.documents.kitchenStatus,
    promisedAt: s.documents.promisedAt,
    grandTotal: s.documents.grandTotal,
    paidTotal: s.documents.paidTotal,
    customer: s.contacts.displayName,
    mobile: s.contacts.mobile,
    createdAt: s.documents.createdAt,
    lines: sql<number>`(select count(*) from document_lines dl where dl.document_id = ${s.documents.id})`,
    itemsSummary: sql<string>`(select string_agg(concat(p.name, ' (', dl.quantity, ')'), ', ') from document_lines dl join products p on p.id = dl.product_id where dl.document_id = ${s.documents.id})`,
  })
  .from(s.documents)
  .leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId))
  .where(and(
    eq(s.documents.businessId, session.business!.id),
    eq(s.documents.type, "sales_order"),
    inArray(s.documents.status, ["confirmed", "ready"]),
    eq(s.documents.locationId, locationId)
  ))
  .orderBy(
    sql`case when ${s.documents.status} = 'ready' then 0 else 1 end`,
    asc(s.documents.promisedAt),
    desc(s.documents.id)
  )
  .limit(30);
}

export async function getPendingOrdersAction(locationId: number) {
  const { requireSession } = await import("@/lib/auth/session");
  const session = await requireSession();
  return pendingOrders(session, locationId);
}

export async function listKitchenStations(session: Session, locationId: number) {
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
  const { requireSession } = await import("@/lib/auth/session");
  const session = await requireSession();
  const db = await getDb();
  const d = await db.query.documents.findFirst({
    where: and(eq(s.documents.id, id), eq(s.documents.businessId, session.business!.id), eq(s.documents.type, "sales_order"))
  });
  if (!d) return null;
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

/** Billed = the customer has an invoice: a final POS sale, or a sales order that has been invoiced. */
const BILLED = sql`((${s.documents.type} = 'sale' and ${s.documents.status} = 'final') or (${s.documents.type} = 'sales_order' and ${s.documents.status} = 'invoiced'))`;
/** Kitchen finished (or nothing needed cooking): ready / served, or no kitchen lines at all. */
const KITCHEN_DONE = sql`(${s.documents.kitchenStatus} in ('ready', 'served') or ${s.documents.kitchenStatus} is null)`;
const DELIVERED = sql`${s.documents.deliveryStatus} = 'delivered'`;
/** Orders board scope: sales orders, plus POS sales that were sent to the kitchen (paid first, cut after). */
const KITCHEN_OR_ORDER = sql`(${s.documents.type} = 'sales_order' or (${s.documents.type} = 'sale' and ${s.documents.isKitchenOrder} and ${s.documents.status} <> 'draft' and ${s.documents.parentId} is null))`;

export async function salesOrdersKpis(session: Session) {
  const db = await getDb();
  const bid = session.business!.id;
  const r = await db.select({
    // Kitchen orders = sales orders + direct POS sales that went to a station (type 'sale', is_kitchen_order)
    open: sql<number>`count(*) filter (where (type = 'sales_order' and status in ('draft', 'confirmed')) or (type = 'sale' and status = 'final' and kitchen_status in ('sent', 'preparing')))`,
    ready: sql<number>`count(*) filter (where (type = 'sales_order' and status = 'ready') or (type = 'sale' and status = 'final' and kitchen_status = 'ready'))`,
    invoicedToday: sql<number>`count(*) filter (where ((type = 'sales_order' and status = 'invoiced') or type = 'sale') and updated_at >= date_trunc('day', now()))`,
    toDeliver: sql<number>`count(*) filter (where ${BILLED} and ${KITCHEN_DONE} and (${DELIVERED}) is not true and status <> 'cancelled')`,
    totalOpenAmt: sql<string>`coalesce(sum(grand_total) filter (where type = 'sales_order' and status in ('draft', 'confirmed', 'ready')), 0)`,
  })
  .from(s.documents)
  .where(and(eq(s.documents.businessId, bid), KITCHEN_OR_ORDER));

  return {
    open: Number(r[0]?.open ?? 0),
    ready: Number(r[0]?.ready ?? 0),
    invoicedToday: Number(r[0]?.invoicedToday ?? 0),
    toDeliver: Number(r[0]?.toDeliver ?? 0),
    totalOpenAmt: r[0]?.totalOpenAmt ?? "0",
  };
}


/** Hand the finished, billed order to the customer — the last step on the orders board (kitchen-orders.md §5). */
export const markDelivered = action({
  schema: z.object({ id: z.coerce.number().int() }),
  permission: "kitchen.orders.mark_served",
  run: async ({ id }, session) => {
    const db = await getDb();
    const bid = session.business!.id;
    const d = await db.query.documents.findFirst({ where: and(eq(s.documents.id, id), eq(s.documents.businessId, bid)) });
    if (!d || d.status === "cancelled") throw new AppError("Order not found");
    if (d.deliveryStatus === "delivered") throw new AppError("Already delivered");
    const billed = (d.type === "sale" && d.status === "final") || (d.type === "sales_order" && d.status === "invoiced");
    if (!billed) throw new AppError("Bill the order first (collect balance), then mark it delivered");
    if (d.kitchenStatus && !["ready", "served"].includes(d.kitchenStatus)) throw new AppError("The kitchen has not finished this order yet");
    await db.update(s.documents).set({ deliveryStatus: "delivered", deliveredAt: new Date(), updatedAt: new Date() }).where(eq(s.documents.id, id));
    if (d.parentId) await db.update(s.documents).set({ deliveryStatus: "delivered", deliveredAt: new Date() }).where(eq(s.documents.id, d.parentId));
    await db.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: d.type, entityId: id, action: "delivered" });
    revalidatePath("/sales/orders"); revalidatePath("/pos");
    return { ok: true };
  },
});


export async function listSalesOrders(session: Session, q: { search?: string; status?: string; orderType?: string; page?: number; pageSize?: number }) {
  const db = await getDb();
  const bid = session.business!.id;
  const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 30;
  const conds = [eq(s.documents.businessId, bid), KITCHEN_OR_ORDER];

  if (q.status && q.status !== "all") {
    if (q.status === "active") {
      // everything still owed to a customer: not delivered, not cancelled
      conds.push(sql`(${DELIVERED}) is not true and ${s.documents.status} <> 'cancelled'`);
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
  if (q.orderType && q.orderType !== "all") {
    conds.push(eq(s.documents.orderType, q.orderType));
  }
  if (q.search) {
    const term = `%${q.search.trim()}%`;
    conds.push(or(ilike(s.documents.docNo, term), ilike(s.documents.tokenNo, term), ilike(s.contacts.displayName, term))!);
  }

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
    grandTotal: s.documents.grandTotal,
    paidTotal: s.documents.paidTotal,
    customer: s.contacts.displayName,
    customerMobile: s.contacts.mobile,
    location: s.locations.name,
    lineCount: sql<number>`(select count(*) from document_lines dl where dl.document_id = ${s.documents.id})`,
    itemsSummary: sql<string>`(select string_agg(concat(p.name, ' (', dl.quantity, ')'), ', ') from document_lines dl join products p on p.id = dl.product_id where dl.document_id = ${s.documents.id})`,
  })
  .from(s.documents)
  .leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId))
  .leftJoin(s.locations, eq(s.locations.id, s.documents.locationId))
  .where(where)
  .orderBy(
    sql`case when ${s.documents.status} = 'ready' or (${s.documents.type} = 'sale' and ${s.documents.kitchenStatus} = 'ready') then 0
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

  return { rows, total: Number(cnt[0]?.n ?? 0), page, pageSize };
}

export async function getSalesOrder(session: Session, id: number) {
  const db = await getDb();
  const bid = session.business!.id;
  const d = await db.query.documents.findFirst({
    where: and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "sales_order")),
  });
  if (!d) return null;

  const [lines, customer, location, user, tickets] = await Promise.all([
    db.select({
      id: s.documentLines.id,
      lineNo: s.documentLines.lineNo,
      productId: s.documentLines.productId,
      variationId: s.documentLines.variationId,
      productName: s.products.name,
      variationName: s.variations.name,
      unit: s.units.shortName,
      quantity: s.documentLines.quantity,
      orderedQuantity: s.documentLines.orderedQuantity,
      unitPriceInc: s.documentLines.unitPriceInc,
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
    createdByName: user ? `${user.firstName} ${user.lastName ?? ""}`.trim() : "",
    tickets: tickets.map((t) => ({
      ...t.ticket,
      stationName: t.stationName,
      stationColor: t.stationColor,
      lines: ticketLines.filter((tl) => tl.ticketId === t.ticket.id),
    })),
  };
}

export async function getQueueTokensAction(locationId: number) {
  const db = await getDb();
  const [loc, orders] = await Promise.all([
    db.query.locations.findFirst({ where: eq(s.locations.id, locationId) }),
    db.select({
      id: s.documents.id,
      tokenNo: s.documents.tokenNo,
      status: s.documents.status,
      kitchenStatus: s.documents.kitchenStatus,
    })
    .from(s.documents)
    .where(and(
      eq(s.documents.locationId, locationId),
      eq(s.documents.type, "sales_order"),
      inArray(s.documents.status, ["confirmed", "ready"])
    ))
    .orderBy(asc(s.documents.id))
  ]);

  const ready = orders
    .filter((o) => o.status === "ready" || o.kitchenStatus === "ready")
    .map((o) => ({ id: o.id, tokenNo: o.tokenNo ?? String(o.id) }));

  const preparing = orders
    .filter((o) => o.status === "confirmed" && o.kitchenStatus !== "ready")
    .map((o) => ({ id: o.id, tokenNo: o.tokenNo ?? String(o.id) }));

  return {
    locationName: loc?.name ?? "Store",
    ready,
    preparing,
  };
}




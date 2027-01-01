"use server";
import { withBranchAccounts } from "./branch-accounts";
import { revalidatePath } from "next/cache";
import { and, eq, isNull, ne } from "drizzle-orm";
import Decimal from "decimal.js";
import { z } from "zod";
import { action, AppError } from "@/lib/actions";
import { can } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { notifyLocation } from "@/lib/live";
import { orderAcceptOf, orderAcceptSchema, orderAlertsSchema } from "@/lib/order-alerts";
import { posSettingsSchema } from "@/lib/pos-orders";
import { markReadyTx, reviewOrdersTx, saveOrderSettings, savePosSettings, startPreparingTx } from "./order-flow";

const id = z.coerce.number().int().positive();
const orderChanged = async (locationId: number | null, orderId: number) => {
  await notifyLocation(locationId);
  revalidatePath("/sales/orders"); revalidatePath(`/sales/orders/${orderId}`);
};

/** Orders board › Start preparing (the permission depends on the order: order-flow.ts openOrderTx). */
export const startPreparing = action({
  schema: z.object({ id }), permission: "sales_order.view_all",
  run: async ({ id }, session) => {
    const db = await getDb();
    await orderChanged(await db.transaction((tx) => startPreparingTx(tx, session, id)), id);
    return { ok: true };
  },
});

/** Orders board › Ready, with the real weight of items sold by weight (ticket line → quantity). */
export const markOrderReady = action({
  schema: z.object({ id, weights: z.record(z.string().regex(/^\d+$/), z.string().trim().max(20)).default({}) }), permission: "sales_order.view_all",
  run: async ({ id, weights }, session) => {
    const db = await getDb();
    await orderChanged(await db.transaction((tx) => markReadyTx(tx, session, id, weights)), id);
    return { ok: true };
  },
});

/** The order was opened (or "Review orders" pressed): it stops ringing for everyone. */
export const reviewOrders = action({
  schema: z.object({ ids: z.array(id).min(1).max(50) }), permission: "sales_order.view_all",
  run: async ({ ids }, session) => {
    const db = await getDb();
    const places = await db.transaction((tx) => reviewOrdersTx(tx, session, ids));
    await Promise.all(places.map((l) => notifyLocation(l)));
    return { ok: true };
  },
});

/** Orders board › Bill: what is still to pay and how it can be paid. */
export const orderBillOptions = action({
  schema: z.object({ id }), permission: "sales_order.create_invoice",
  run: async ({ id }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    const [[d], methods] = await Promise.all([
      db.select({ total: s.documents.grandTotal, paid: s.documents.paidTotal, locationId: s.documents.locationId, walkIn: s.contacts.isDefault }).from(s.documents).leftJoin(s.contacts, eq(s.contacts.id, s.documents.contactId))
        .where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "sales_order"))),
      db.select({ id: s.paymentMethods.id, name: s.paymentMethods.name }).from(s.paymentMethods)
        .where(and(eq(s.paymentMethods.businessId, bid), isNull(s.paymentMethods.deletedAt), eq(s.paymentMethods.isActive, true), eq(s.paymentMethods.allowedInPos, true), ne(s.paymentMethods.kind, "credit"))).orderBy(s.paymentMethods.sortOrder),
    ]);
    if (!d || (d.locationId != null && !can(session, "location.access_all") && !session.locationIds.includes(d.locationId))) throw new AppError("Order not found");
    return { due: Decimal.max(new Decimal(d.total).minus(d.paid), 0).toFixed(2), walkIn: (d.walkIn ?? true) && !orderAcceptOf(session.business!.settings as Record<string, unknown>).walkInUnpaid, methods: (await withBranchAccounts(session, { methods, accounts: [] }, d.locationId)).methods.map((m) => ({ id: m.id, name: m.name })) };
  },
});

export const saveOrderAlerts = action({
  schema: orderAlertsSchema, permission: "settings.business",
  run: async (input, session) => {
    const db = await getDb();
    if (input.roleIds) {
      const known = new Set((await db.select({ id: s.roles.id }).from(s.roles).where(and(eq(s.roles.businessId, session.business!.id)))).map((r) => r.id));
      input = { ...input, roleIds: input.roleIds.filter((r) => known.has(r)) };
      if (!input.roleIds!.length) throw new AppError("Pick at least one role", "roleIds");
    }
    await db.transaction((tx) => saveOrderSettings(tx, session, "orderAlerts", input));
    revalidatePath("/", "layout");
    return { ok: true };
  },
});

export const saveOrderAccept = action({
  schema: orderAcceptSchema, permission: "settings.business",
  run: async (input, session) => {
    const db = await getDb();
    await db.transaction((tx) => saveOrderSettings(tx, session, "orderAccept", { ...input, reasons: [...new Set(input.reasons)] }));
    revalidatePath("/sales/orders"); revalidatePath("/settings/order-alerts/accepting");
    return { ok: true };
  },
});

/** Settings › POS settings. */
export const savePosSettingsAction = action({
  schema: posSettingsSchema, permission: "settings.business",
  run: async (input, session) => {
    const db = await getDb();
    await db.transaction((tx) => savePosSettings(tx, session, input));
    revalidatePath("/", "layout");
    return { ok: true };
  },
});

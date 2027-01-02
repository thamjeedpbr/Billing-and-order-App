"use server";
import { createHash } from "node:crypto";
import Decimal from "decimal.js";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { action, AppError } from "@/lib/actions";
import { can, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { logEvent } from "@/lib/db/log";
import * as s from "@/lib/db/schema";
import { itemName } from "@/lib/format";
import { notifyLocation } from "@/lib/live";
import { canEditOrder } from "@/lib/orders";
import { posOrdersOf, registerRequired, stationPrints } from "@/lib/pos-orders";
import { computeLine, inclusivePrice, insertLines, refreshGroupSaving, storedPriceMode, taxContextFor, type LineInput } from "./documents";
import { reduceKitchenLine, recomputeOrderTotals, rollUpKitchenStatus, sendToKitchen, voidKitchenLines } from "./kitchen";
import { openRegisterFor } from "./register";
import { assertPricing } from "./sale-post";
import type { Tx } from "./stock";

/**
 * Change an order that is not billed yet, from ORDERS on the POS (docs/43 §3.3): it comes back into the cart and is saved
 * on the same order and token. The kitchen hears only what changed: more of an item is an "added" ticket, less of it or an
 * item taken off is a "cancel", and what is already being made stays as it is. A line taken off stays on the order at
 * quantity 0, as when the kitchen cancels it.
 */

const WEIGHT = /^(kg|kgs|g|gm|gms|l|ltr|litre|liter)$/i;
const REASON = "Order changed";

const num = z.coerce.number();
const schema = z.object({
  id: num.int(),
  /** what the cashier was shown (loadOrderForEdit): an order changed by someone else meanwhile is not overwritten */
  seen: z.string().min(1).max(100),
  contactId: num.int().nullable().default(null),
  /** the price group the cart is on; left out = as it was */
  priceGroupId: num.int().nullable().optional(),
  orderType: z.enum(["dine_in", "takeaway", "delivery"]).nullable().default(null),
  /** null = as it was */
  promisedAt: z.string().nullable().default(null),
  discountType: z.enum(["fixed", "percentage"]).nullable().default(null), discountValue: num.min(0).default(0),
  lines: z.array(z.object({
    lineId: num.int().nullable().default(null),
    variationId: num.int().min(1), quantity: num.positive(), unitPrice: num.min(0),
    discountType: z.enum(["fixed", "percentage"]).nullable().default(null), discountValue: num.min(0).default(0),
    taxCategoryId: num.int().nullable().default(null), isKitchenItem: z.boolean().default(false),
    kitchenNote: z.string().trim().nullable().default(null),
  })).min(1, "Every item was taken off. Cancel the order instead."),
});

type Doc = typeof s.documents.$inferSelect;
type DocLine = typeof s.documentLines.$inferSelect;
const noteOf = (l: DocLine) => l.kitchenNote || l.note || "";

/** The part of an order the cashier edits. Kitchen progress is left out: an item being started is no reason to refuse. */
const stampOf = (d: Doc, lines: DocLine[]) => createHash("sha1").update(JSON.stringify([
  d.contactId, d.discountType, Number(d.discountValue),
  lines.map((l) => [l.id, l.variationId, Number(l.quantity), Number(l.unitPriceBeforeDiscount), l.lineDiscountType, Number(l.lineDiscountValue), noteOf(l)]),
])).digest("hex");

async function orderLines(tx: Tx, id: number) {
  return tx.select({
    l: s.documentLines, product: s.products.name, variation: s.variations.name, sku: s.variations.sku, unit: s.units.shortName, soldByWeight: s.products.soldByWeight,
  }).from(s.documentLines)
    .innerJoin(s.products, eq(s.products.id, s.documentLines.productId))
    .innerJoin(s.variations, eq(s.variations.id, s.documentLines.variationId))
    .leftJoin(s.units, sql`${s.units.id} = coalesce(${s.documentLines.unitId}, ${s.products.unitId})`)
    .where(and(eq(s.documentLines.documentId, id), sql`${s.documentLines.quantity} > 0`))
    .orderBy(asc(s.documentLines.lineNo), asc(s.documentLines.id));
}

function assertEditable(session: Session, d: Doc | undefined): asserts d is Doc {
  if (!d || (d.locationId != null && !can(session, "location.access_all") && !session.locationIds.includes(d.locationId))) throw new AppError("Order not found");
  if (!canEditOrder(d)) throw new AppError(d.status === "cancelled" ? "This order was cancelled" : d.status === "draft" ? "This order is not accepted yet" : "This order is already billed. Change the bill from SALES.");
}

/** An open order as the cart takes it: prices with tax in them, as the counter works. */
export const loadOrderForEdit = action({
  schema: z.object({ id: num.int() }), permission: "sales_order.update",
  run: async ({ id }, session) => {
    const tx = (await getDb()) as unknown as Tx;
    const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, session.business!.id), eq(s.documents.type, "sales_order")));
    assertEditable(session, d);
    const rows = await orderLines(tx, id);
    const [c] = d.contactId ? await tx.select({ c: s.contacts, groupPriceGroupId: s.customerGroups.priceGroupId }).from(s.contacts)
      .leftJoin(s.customerGroups, eq(s.customerGroups.id, s.contacts.customerGroupId)).where(eq(s.contacts.id, d.contactId)) : [];
    return {
      id: d.id, tokenNo: d.tokenNo, seen: stampOf(d, rows.map((r) => r.l)), paid: d.paidTotal,
      orderType: d.orderType as "dine_in" | "takeaway" | "delivery" | null, promisedAt: d.promisedAt?.toISOString() ?? null, stationId: d.stationId,
      customer: c && !c.c.isDefault ? { id: c.c.id, name: c.c.displayName, mobile: c.c.mobile, code: c.c.code, isDefault: false, priceGroupId: c.c.priceGroupId, customerGroupId: c.c.customerGroupId, creditLimit: c.c.creditLimit } : null,
      groupPriceGroupId: c?.groupPriceGroupId ?? null, priceGroupId: d.priceGroupId, // none = the normal price
      discountType: d.discountType, discountValue: Number(d.discountValue),
      lines: rows.map(({ l, ...r }) => ({
        lineId: l.id, variationId: l.variationId, name: l.description || itemName(r.product, r.variation), sku: r.sku ?? "", unit: r.unit ?? "", quantity: Number(l.quantity),
        ...inclusivePrice(l), discountType: l.lineDiscountType as "fixed" | "percentage" | null,
        taxCategoryId: l.taxCategoryId, taxRate: Number(l.taxRate), isKitchenItem: l.isKitchenItem, soldByWeight: r.soldByWeight, note: noteOf(l),
      })),
    };
  },
});

export const updateSalesOrder = action({
  schema, permission: "sales_order.update",
  run: async (input, session) => {
    const db = await getDb(), bid = session.business!.id, settings = session.business!.settings as Record<string, unknown>;
    const res = await db.transaction(async (tx: Tx) => {
      const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, input.id), eq(s.documents.businessId, bid), eq(s.documents.type, "sales_order"))).for("update");
      assertEditable(session, d);
      if (registerRequired(settings) && !(await openRegisterFor(tx, session.user.id))) throw new AppError("Open your cash register before billing", undefined, "CONFLICT");
      const rows = await orderLines(tx, d.id), old = new Map(rows.map((r) => [r.l.id, r]));
      if (stampOf(d, rows.map((r) => r.l)) !== input.seen) throw new AppError("This order was changed on another screen. Open it again from ORDERS.", undefined, "CONFLICT");

      // ----- the customer -----
      let contactId = d.contactId;
      const [current] = d.contactId ? await tx.select({ isDefault: s.contacts.isDefault }).from(s.contacts).where(eq(s.contacts.id, d.contactId)) : [];
      if (input.contactId ? input.contactId !== d.contactId : current && !current.isDefault) {
        const [c] = await tx.select({ id: s.contacts.id, kind: s.contacts.kind }).from(s.contacts)
          .where(and(eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), input.contactId ? eq(s.contacts.id, input.contactId) : eq(s.contacts.isDefault, true)));
        if (!c || c.kind === "supplier") throw new AppError("Pick a customer", "contactId");
        if (c.id !== d.contactId) {
          // the money taken is on that customer's account (and, in Saudi, on their advance invoice)
          if (Number(d.paidTotal) > 0.004) throw new AppError("Money was already taken on this order, so its customer can't be changed", "contactId");
          contactId = c.id;
        }
      }
      const priceGroupId = input.priceGroupId === undefined ? d.priceGroupId : input.priceGroupId;
      if (priceGroupId != null && priceGroupId !== d.priceGroupId && !(await tx.select({ id: s.priceGroups.id }).from(s.priceGroups).where(and(eq(s.priceGroups.id, priceGroupId), eq(s.priceGroups.businessId, bid))))[0]) throw new AppError("Unknown price group", "priceGroupId");
      const promisedAt = input.promisedAt ? new Date(input.promisedAt) : d.promisedAt;
      const newTime = !!input.promisedAt && Math.abs(promisedAt!.getTime() - (d.promisedAt?.getTime() ?? 0)) >= 60_000;
      if (newTime && promisedAt!.getTime() < Date.now() - 15 * 60_000) throw new AppError("The delivery time is in the past — pick a later date or time", "promisedAt");

      // ----- what changed, line by line -----
      const used = new Set<number>();
      const wanted = input.lines.map((l) => {
        const was = l.lineId && !used.has(l.lineId) ? old.get(l.lineId) : undefined;
        if (!was || was.l.variationId !== l.variationId) return { ...l, was: null, samePrice: false, sameDiscount: false };
        used.add(was.l.id);
        const shown = inclusivePrice(was.l);
        const sameDiscount = (l.discountType ?? null) === (was.l.lineDiscountType ?? null) ? l.discountValue === shown.discountValue : !l.discountValue && !shown.discountValue;
        return { ...l, was, samePrice: l.unitPrice === shown.unitPrice, sameDiscount };
      });
      const removed = rows.filter((r) => !used.has(r.l.id));

      // Only what this person changed needs their permission: an agreed price or discount stays as it was given.
      const sameHeader = (input.discountType ?? null) === (d.discountType ?? null) ? input.discountValue === Number(d.discountValue) : !input.discountValue && !Number(d.discountValue);
      const priced = wanted.filter((w) => !w.samePrice).map((w) => ({ w, line: { variationId: w.variationId, unitPrice: w.unitPrice, priceMode: "inclusive" as const, discountValue: w.sameDiscount ? 0 : w.discountValue, taxCategoryId: w.taxCategoryId } }));
      await assertPricing(tx, session, priced.map((p) => p.line), (sameHeader ? 0 : input.discountValue) + wanted.reduce((a, w) => a + (w.samePrice && !w.sameDiscount ? w.discountValue : 0), 0));
      for (const p of priced) if (!p.w.was) p.w.taxCategoryId = p.line.taxCategoryId;
      const fresh = wanted.filter((w) => !w.was);
      const processing = new Set(fresh.length ? (await tx.select({ id: s.variations.id }).from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId))
        .where(and(eq(s.variations.businessId, bid), inArray(s.variations.id, fresh.map((w) => w.variationId)), eq(s.products.requiresProcessing, true)))).map((r) => r.id) : []);

      // where each kitchen item stands
      const tickets = new Map((rows.length ? [...await tx.execute<{ id: number; line: number; status: string; confirmed: boolean }>(sql`
        select tl.id, tl.document_line_id as line, tl.status, tl.confirmed_qty is not null as confirmed from kitchen_ticket_lines tl
        where tl.document_line_id in ${rows.map((r) => r.l.id)} and tl.status not in ('voided', 'moved') order by tl.id for update`)] : []).map((t) => [Number(t.line), { ...t, id: Number(t.id) }]));

      const ctx = await taxContextFor(tx, bid, d.locationId!, contactId, new Date().toISOString().slice(0, 10));
      let lineNo = Number((await tx.execute<{ n: number }>(sql`select coalesce(max(line_no), 0) as n from document_lines where document_id = ${d.id}`))[0]!.n);
      const added: Array<Awaited<ReturnType<typeof computeLine>> & Partial<typeof s.documentLines.$inferInsert>> = [];
      const gone: Array<{ id: number; ticket?: number }> = removed.map((r) => ({ id: r.l.id, ticket: tickets.get(r.l.id)?.id }));
      const less: Array<{ ticket: number; to: string }> = [];
      const log: string[] = removed.map((r) => `- ${Number(r.l.quantity)} ${itemName(r.product, r.variation)}`);
      let more = false, kitchenChanged = removed.length > 0, edited = removed.length > 0;

      for (const w of wanted) {
        if (!w.was) {
          const kitchen = w.isKitchenItem || processing.has(w.variationId);
          added.push({ ...(await computeLine(tx, ctx, { ...w, priceMode: "inclusive" } as LineInput, ++lineNo)), isKitchenItem: kitchen, kitchenNote: w.kitchenNote });
          more = kitchenChanged = edited = true;
          log.push(`+ ${w.quantity} #${w.variationId}`);
          continue;
        }
        const l = w.was.l, t = tickets.get(l.id), qty = new Decimal(w.quantity), had = new Decimal(l.quantity), name = itemName(w.was.product, w.was.variation);
        const note = (w.kitchenNote ?? "") !== noteOf(l), moved = !qty.eq(had);
        // priced with what is on the order unless it was changed here, so a tax-exclusive line is not rounded on the way
        const price = { unitPrice: w.samePrice && w.sameDiscount ? l.unitPriceBeforeDiscount : w.unitPrice, discountType: w.sameDiscount ? l.lineDiscountType : w.discountType,
          discountValue: w.samePrice && w.sameDiscount ? l.lineDiscountValue : w.discountValue, priceMode: w.samePrice && w.sameDiscount ? storedPriceMode(l) : "inclusive" };
        const at = (quantity: Decimal, no: number) => computeLine(tx, ctx, { ...price, variationId: l.variationId, quantity: quantity.toString(), taxCategoryId: l.taxCategoryId, unitId: l.unitId, description: l.description, note: l.note } as LineInput, no);
        const keep = { description: l.description, unitId: l.unitId, modifiers: l.modifiers, isKitchenItem: l.isKitchenItem };
        if (moved || note || !w.samePrice || !w.sameDiscount) edited = true;
        if (moved || note) { kitchenChanged = true; log.push(`${name}: ${had} → ${qty}${note ? `, ${w.kitchenNote || "no note"}` : ""}`); }
        else if (!w.samePrice || !w.sameDiscount) log.push(`${name}: price ${Number(l.unitPriceInc)} → ${w.unitPrice}${w.discountValue ? ` less ${w.discountValue}${w.discountType === "percentage" ? "%" : ""}` : ""}`);

        const started = t && (t.status === "ready" || t.status === "served" || t.confirmed);
        const weighed = w.was.soldByWeight || WEIGHT.test((w.was.unit ?? "").trim());
        if (t && !started && (note || (moved && weighed))) {
          // a new instruction, or another weight of one piece: the kitchen gets the item again and drops the old slip
          gone.push({ id: l.id, ticket: t.id });
          added.push({ ...(await at(qty, ++lineNo)), ...keep, kitchenNote: w.kitchenNote });
          more ||= qty.gt(had);
          continue;
        }
        let quantity = qty;
        if (t && qty.gt(had)) { // the kitchen makes only the rest
          quantity = had;
          added.push({ ...(await at(qty.minus(had), ++lineNo)), ...keep, kitchenNote: w.kitchenNote });
        } else if (t && qty.lt(had)) less.push({ ticket: t.id, to: qty.toString() });
        more ||= qty.gt(had);
        const c = await at(quantity, l.lineNo);
        await tx.update(s.documentLines).set({
          quantity: c.quantity, quantityOrdered: c.quantity, ...(l.orderedQuantity != null && moved ? { orderedQuantity: c.quantity } : {}),
          unitPriceBeforeDiscount: c.unitPriceBeforeDiscount, lineDiscountType: c.lineDiscountType, lineDiscountValue: c.lineDiscountValue,
          unitPriceExc: c.unitPriceExc, unitPriceInc: c.unitPriceInc, unitTax: c.unitTax, taxRate: c.taxRate, taxBreakup: c.taxBreakup, lineTotal: c.lineTotal,
          ...(note ? { kitchenNote: w.kitchenNote, note: null } : {}),
        }).where(eq(s.documentLines.id, l.id));
      }
      if (!sameHeader) { edited = true; log.push(`discount ${Number(d.discountValue)} → ${input.discountValue}${input.discountType === "percentage" ? "%" : ""}`); }
      const orderType = input.orderType ?? d.orderType;
      if (contactId !== d.contactId || orderType !== d.orderType || newTime) edited = true;
      if (!edited) return { id: d.id, tokenNo: d.tokenNo, changed: false, kitchenChanged: false, hasKitchen: !!d.isKitchenOrder, giveBack: "0.00", locationId: d.locationId };

      // ----- the kitchen: what comes off, then what is new -----
      const offKitchen = gone.some((g) => g.ticket && tickets.get(g.id)?.status !== "served") || less.length > 0;
      if (offKitchen && !can(session, "sales_order.cancel") && !can(session, "kitchen.cancel_sent")) throw new AppError("The kitchen already has this item: taking it off needs the permission to cancel orders (sales_order.cancel)");
      await voidKitchenLines(tx, gone.flatMap((g) => (g.ticket ? [g.ticket] : [])), REASON, session.user.id, bid);
      if (gone.length) await tx.execute(sql`update document_lines set quantity = 0, line_total = 0, tax_breakup = '[]'::jsonb,
        is_kitchen_item = is_kitchen_item and exists (select 1 from kitchen_ticket_lines k where k.document_line_id = document_lines.id)
        where id in ${gone.map((g) => g.id)}`);
      for (const r of less) await reduceKitchenLine(tx, r.ticket, r.to, REASON, session.user.id);
      await insertLines(tx, bid, d.id, added);

      const live = await tx.select({ total: s.documentLines.lineTotal, kitchen: s.documentLines.isKitchenItem }).from(s.documentLines).where(and(eq(s.documentLines.documentId, d.id), sql`${s.documentLines.quantity} > 0`));
      const subtotal = live.reduce((a, l) => a.plus(l.total), new Decimal(0)), hasKitchen = live.some((l) => l.kitchen);
      const discount = input.discountType === "percentage" ? subtotal.mul(input.discountValue).div(100) : new Decimal(input.discountType ? input.discountValue : 0);
      if (discount.gt(subtotal)) throw new AppError("Discount cannot be more than the items total", "discountValue");
      await tx.update(s.documents).set({
        contactId, priceGroupId, orderType, promisedAt, isKitchenOrder: hasKitchen,
        discountType: input.discountType, discountValue: String(input.discountValue), discountAmount: discount.toFixed(4),
      }).where(eq(s.documents.id, d.id));
      if (added.some((l) => l.isKitchenItem)) await sendToKitchen(tx, d.id, bid, d.locationId!, session.user.id, { stationPrints: stationPrints(posOrdersOf(settings)) });
      if (hasKitchen) await rollUpKitchenStatus(tx, d.id);
      // nothing at a station: an order that was ready goes back to being prepared when something was added
      else await tx.update(s.documents).set({ kitchenStatus: null, status: more ? "confirmed" : d.status }).where(eq(s.documents.id, d.id));
      await recomputeOrderTotals(tx, d.id);
      await refreshGroupSaving(tx, d.id);

      const [now] = await tx.select({ total: s.documents.grandTotal, paid: s.documents.paidTotal }).from(s.documents).where(eq(s.documents.id, d.id));
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "sales_order", entityId: d.id, action: "edited", changes: { lines: log, total: { from: d.grandTotal, to: now!.total } } });
      return { id: d.id, tokenNo: d.tokenNo, changed: true, kitchenChanged, hasKitchen, giveBack: Decimal.max(new Decimal(now!.paid).minus(now!.total), 0).toFixed(2), locationId: d.locationId };
    });
    if (res.changed) {
      await notifyLocation(res.locationId);
      revalidatePath("/sales/orders");
      revalidatePath(`/sales/orders/${res.id}`);
    }
    return res;
  },
});

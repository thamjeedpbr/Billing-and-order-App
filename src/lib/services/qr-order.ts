import "server-only";
import { and, eq, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { ulid } from "ulid";
import { getDb, schema as s } from "@/lib/db/client";
import { linkBusiness, PUBLIC_TOKEN_RE, publicToken } from "@/lib/db/tenant";
import { logEvent } from "@/lib/db/log";
import { businessCountry } from "@/lib/countries";
import { normalizePhone } from "@/lib/phone";
import { notifyLocation } from "@/lib/live";
import { AppError } from "@/lib/errors";
import type { Session } from "@/lib/auth/session";
import { orderAcceptOf } from "@/lib/order-alerts";
import { guestStage, matchLines, ORDER_LIMITS, payments, placeSchema, type GuestOrder, type QrPayment } from "@/lib/qr-menu/order";
import { guestMenu, qrMenuSettings as guestSettings } from "@/lib/qr-menu/rules";
import { matchCustomer } from "@/lib/store/customers";
import { onlineActor } from "@/lib/store/orders";
import { localNow, storeSettings } from "@/lib/store/rules";
import { nextContactCode } from "./contact-code";
import { chargesTaxedFor, computeLine, computeTotals, findByClientKey, insertDocument, taxContextFor } from "./documents";
import { autoAcceptOnline } from "./order-flow";
import { arrangedMenu } from "./qr-menu";
import { closedNow, open, placeOf } from "./qr-menu-public";
import type { Tx } from "./stock";

/**
 * docs/41 §6, §9 — a guest's order from a table's code: placing it, reading it back, cancelling it. It is the same kind
 * of order as the online store's (a draft sales order, `source = 'web'`) with `meta.online.channel = 'qr'` and the
 * table, so the alarm, Accept and billing are the usual ones. Nothing about a customer is ever read back to the phone.
 */

/** `reload`: the menu the guest sees is out of date. */
export type Refused = { ok: false; message: string; field?: "name" | "phone"; reload?: boolean };
export type Placed = { ok: true; order: GuestOrder } | Refused;
const no = (message: string, more: Partial<Refused> = {}): Refused => ({ ok: false, message, ...more });
const REFUSED = "The shop can't take this order here. Please ask the staff.";
type OnlineMeta = { online?: { channel?: string; payment?: QrPayment; cancelledBy?: "customer" } };
class Stop extends Error { constructor(readonly refused: Refused) { super(refused.message); } }

export async function placeTableOrder(token: string, body: unknown): Promise<Placed> {
  const input = placeSchema.safeParse(body);
  if (!input.success) return no(input.error.issues[0]?.message ?? "Check your order and try again.");
  const v = input.data;
  const r = await open(token, async (bid): Promise<Placed> => {
    const p = await placeOf(bid, token);
    if (!p || p === "off" || (p.table && !p.table.enabled)) return no("This table's code doesn't take orders now. Please ask the staff.");
    if (!p.table) return no("Scan the code on your table to order.");
    const o = p.settings.order, table = p.table;
    if (!o.on) return no("The shop isn't taking orders from the menu now. Please ask the staff.", { reload: true });
    if (closedNow(p)) return no("The shop is closed now.", { reload: true });
    if (!payments(o).includes(v.payment)) return no("The shop changed how you can pay. Check it, then place the order again.", { reload: true });
    const name = o.name === "off" ? "" : v.name.replace(/\s+/g, " ");
    if (o.name === "must" && !name) return no("Enter your name.", { field: "name" });
    if (name && !/\p{L}/u.test(name)) return no("The name needs at least one letter.", { field: "name" });
    const db = await getDb();
    const [b] = await db.select().from(s.businesses).where(eq(s.businesses.id, bid));
    const country = businessCountry(b!);
    const ph = normalizePhone(o.phone === "off" ? "" : v.phone, country, { required: o.phone === "must", label: "Phone number" });
    if (!ph.ok) return no(ph.message, { field: "phone" });
    const phone = ph.value;
    if (phone && storeSettings(p.all).blockedPhones.includes(phone)) return no(REFUSED);

    let out: { id: number; again: boolean };
    try {
      out = await db.transaction(async (tx) => {
        const clientKey = `qr:${v.key}`;
        const dup = await findByClientKey(tx, bid, "sales_order", clientKey);
        if (dup) return { id: dup.id, again: true };
        // one order at a time per table, so two at once can't both pass the limits
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`qr-table:${bid}:${table.id}`}))`);
        const [n] = await tx.execute<{ device: number; at_table: number; day: number }>(sql`
          select count(*) filter (where status = 'draft' and meta->'online'->>'deviceId' = ${v.device})::int as device,
                 count(*) filter (where status = 'draft' and table_id = ${table.id})::int as at_table, count(*)::int as day
          from documents where business_id = ${bid} and type = 'sales_order' and source = 'web' and created_at > now() - interval '1 day' and meta->'online'->>'channel' = 'qr'`);
        if (n!.device >= ORDER_LIMITS.waitingPerDevice || n!.at_table >= ORDER_LIMITS.waitingPerTable) throw new Stop(no("Your earlier orders are still waiting for the shop. Please wait a moment, or ask the staff."));
        if (n!.day >= ORDER_LIMITS.perDay) throw new Stop(no(REFUSED));

        // the menu as it is now decides what can be ordered, and at which price
        const a = await arrangedMenu(bid);
        const m = matchLines(guestMenu({ ...a, design: null }), v.lines);
        if (!m.ok) throw new Stop(no(`${m.message} Check your order and try again.`, { reload: true }));
        const contactId = phone ? await customerFor(tx, bid, phone, name, country.dialCode) : await walkIn(tx, bid);
        const facts = new Map((await tx.execute<{ id: number; tax: number | null; unit: number | null; kitchen: boolean }>(sql`
          select v.id, p.tax_category_id as tax, p.unit_id as unit, p.requires_processing as kitchen from variations v join products p on p.id = v.product_id
          where v.business_id = ${bid} and v.id = any(${`{${m.lines.map((l) => l.id).join(",")}}`}::bigint[])`)).map((f) => [Number(f.id), f]));
        const tax = await taxContextFor(tx, bid, table.locationId, contactId, localNow(p.tz).date);
        const lines = [];
        for (const [i, l] of m.lines.entries()) {
          const f = facts.get(l.id)!;
          const c = await computeLine(tx, tax, { variationId: l.id, quantity: String(l.qty), unitPrice: l.price, priceMode: "inclusive", taxCategoryId: f.tax, unitId: f.unit, note: l.note || null }, i + 1);
          lines.push({ ...c, isKitchenItem: f.kitchen, kitchenNote: l.note || null });
        }
        const totals = computeTotals(lines, { roundToWhole: (p.all.pos as { round_to_whole?: unknown } | undefined)?.round_to_whole === true, chargesTaxed: chargesTaxedFor(b!) });
        const actor = { user: { id: await onlineActor(tx, bid) }, business: b, permissions: new Set(["location.access_all"]), denied: new Set<string>(), locationIds: [] } as unknown as Session;
        const d = await insertDocument(tx, actor, {
          type: "sales_order", status: "draft", docType: "sales_order",
          header: {
            locationId: table.locationId, tableId: table.id, contactId, orderType: "dine_in", docDate: new Date(), notes: null, source: "web", isKitchenOrder: lines.some((l) => l.isKitchenItem),
            meta: { clientKey, online: { channel: "qr", guest: true, name, ...(phone ? { phone } : {}), payment: v.payment, deviceId: v.device, test: false } },
          },
          lines, totals,
        });
        await logEvent(tx, { businessId: bid, userId: null, entity: "sales_order", entityId: d.id, action: "placed_online", changes: { channel: "qr", table: table.name } });
        return { id: d.id, again: false };
      });
    } catch (e) {
      if (e instanceof Stop) return e.refused;
      if (e instanceof AppError) return no(e.message);
      throw e;
    }
    if (!out.again) { await autoAcceptOnline(bid, out.id); await notifyLocation(table.locationId); }
    return { ok: true, order: (await orderView(bid, eq(s.documents.id, out.id)))! };
  });
  return !r || r === "off" ? no("The menu isn't available right now. Please ask the staff.") : r;
}

/** The customer with this number, or a new one from what the guest typed. An existing one is never changed. */
async function customerFor(tx: Tx, bid: number, phone: string, name: string, dialCode: string): Promise<number> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ecom-signin:${bid}:${phone}`}))`); // the online store's lock too: one customer per number
  const found = await matchCustomer(tx, bid, phone, dialCode, false);
  if (found === "blocked") throw new Stop(no(REFUSED));
  if (found) return found.id;
  const [c] = await tx.insert(s.contacts).values({
    businessId: bid, kind: "customer", entityType: "individual", firstName: name || "Guest", displayName: name || "Guest", mobile: phone,
    code: await nextContactCode(tx, bid, "customer"), publicToken: publicToken(await linkBusiness(tx, bid), ulid().toLowerCase()),
  }).returning({ id: s.contacts.id });
  await logEvent(tx, { businessId: bid, userId: null, entity: "contact", entityId: c!.id, action: "created_online", changes: { channel: "qr", guest: true } });
  return c!.id;
}
async function walkIn(tx: Tx, bid: number): Promise<number> {
  const [c] = await tx.select({ id: s.contacts.id }).from(s.contacts).where(and(eq(s.contacts.businessId, bid), eq(s.contacts.isDefault, true))).limit(1);
  if (c) return c.id;
  const [n] = await tx.insert(s.contacts).values({ businessId: bid, kind: "customer", firstName: "Walk-in", displayName: "Walk-in customer", mobile: "0000000000", isDefault: true, code: "WALKIN" }).returning({ id: s.contacts.id });
  return n!.id;
}

const byToken = (bid: number, id: string) => and(eq(s.documents.publicId, id), eq(s.documents.businessId, bid), eq(s.documents.type, "sales_order"), eq(s.documents.source, "web"), sql`${s.documents.meta}->'online'->>'channel' = 'qr'`)!;

async function orderView(bid: number, which: ReturnType<typeof byToken>): Promise<GuestOrder | null> {
  const db = await getDb();
  const [r] = await db.select({ d: s.documents, table: s.tables_.name, shop: s.businesses.name, sym: s.businesses.currencySymbol, settings: s.businesses.settings }).from(s.documents)
    .innerJoin(s.businesses, eq(s.businesses.id, s.documents.businessId)).leftJoin(s.tables_, eq(s.tables_.id, s.documents.tableId)).where(and(eq(s.documents.businessId, bid), which));
  if (!r) return null;
  const { d } = r, all = (r.settings ?? {}) as Record<string, unknown>, online = ((d.meta ?? {}) as OnlineMeta).online;
  const lines = await db.execute<{ name: string; variation: string; quantity: string; note: string | null; total: string }>(sql`
    select coalesce(nullif(m.title, ''), p.name) as name, v.name as variation, dl.quantity::text, dl.kitchen_note as note, dl.line_total::text as total
    from document_lines dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id left join qr_menu_items m on m.product_id = p.id and m.business_id = ${bid}
    where dl.document_id = ${d.id} order by dl.line_no`);
  // billed: the money is on the bill
  const [bill] = d.parentId ? await db.select({ paid: s.documents.paidTotal, total: s.documents.grandTotal }).from(s.documents).where(and(eq(s.documents.id, d.parentId), eq(s.documents.businessId, bid), eq(s.documents.type, "sale"), eq(s.documents.status, "final"))) : [];
  const stage = guestStage(d), { shopName, order } = guestSettings(all);
  return {
    id: d.publicId, number: d.docNo, token: d.tokenNo, table: r.table, shop: shopName || r.shop, sym: r.sym, stage,
    // the staff's own words are written for the shop: only a reason from the shop's list is shown
    ended: stage !== "cancelled" ? null : online?.cancelledBy === "customer" ? { by: "guest", reason: null }
      : { by: d.tokenNo ? "shop" : "refused", reason: d.cancelledReason && orderAcceptOf(all).reasons.includes(d.cancelledReason) ? d.cancelledReason : null },
    readyAt: d.promisedAt?.toISOString() ?? null, now: new Date().toISOString(), placedAt: d.createdAt.toISOString(), payment: online?.payment ?? null,
    paid: bill ? new Decimal(bill.paid).gte(bill.total) : new Decimal(d.paidTotal).gt(0) && new Decimal(d.paidTotal).gte(d.grandTotal), canCancel: stage === "waiting" && order.cancel,
    items: lines.map((l) => ({ name: l.variation === "DEFAULT" ? l.name : `${l.name} - ${l.variation}`, qty: new Decimal(l.quantity).toString(), note: l.note, total: l.total })), total: d.grandTotal,
  };
}

/** Reading an order needs only its own token; the address's token just names the shop (a table's code may be new by now). */
export async function guestOrder(token: string, id: string): Promise<GuestOrder | null> {
  if (!PUBLIC_TOKEN_RE.test(id)) return null;
  const r = await open(token, (bid) => orderView(bid, byToken(bid, id)));
  return r === "off" ? null : r;
}

/** The guest changed their mind, before the shop accepted. */
export async function cancelTableOrder(token: string, id: string): Promise<Placed> {
  if (!PUBLIC_TOKEN_RE.test(id)) return no("No such order.");
  const r = await open(token, async (bid): Promise<Placed> => {
    const loc = await (await getDb()).transaction(async (tx) => {
      const [d] = await tx.select().from(s.documents).where(byToken(bid, id)).for("update");
      if (!d) return "none";
      if (d.status === "cancelled") return null;
      const [b] = await tx.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bid));
      if (d.status !== "draft" || !guestSettings((b?.settings ?? {}) as Record<string, unknown>).order.cancel) return "late";
      const meta = (d.meta ?? {}) as Record<string, unknown> & OnlineMeta;
      await tx.update(s.documents).set({ status: "cancelled", cancelledAt: new Date(), cancelledReason: "Cancelled by the customer", meta: { ...meta, online: { ...meta.online, cancelledBy: "customer" } }, updatedAt: new Date() }).where(eq(s.documents.id, d.id));
      await logEvent(tx, { businessId: bid, userId: null, entity: "sales_order", entityId: d.id, action: "cancelled_online", changes: { channel: "qr" } });
      return d.locationId;
    });
    if (loc === "none") return no("No such order.");
    if (loc === "late") return no("The shop has already accepted this order. Please ask the staff.");
    if (loc) await notifyLocation(loc);
    return { ok: true, order: (await orderView(bid, byToken(bid, id)))! };
  });
  return !r || r === "off" ? no("The menu isn't available right now. Please ask the staff.") : r;
}

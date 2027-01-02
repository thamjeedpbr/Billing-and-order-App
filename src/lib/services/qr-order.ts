import "server-only";
import { and, eq, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { ulid } from "ulid";
import { getDb, schema as s } from "@/lib/db/client";
import { linkBusiness, PUBLIC_TOKEN_RE, publicToken } from "@/lib/db/tenant";
import { logEvent } from "@/lib/db/log";
import { businessCountry } from "@/lib/countries";
import { normalizePhone } from "@/lib/phone";
import { notifyOutsideOrder } from "@/lib/live";
import { AppError } from "@/lib/errors";
import type { Session } from "@/lib/auth/session";
import { orderAcceptOf } from "@/lib/order-alerts";
import { guestStage, matchLines, ORDER_LIMITS, orderStepSchema, PAYING_MS, placeSchema, UNPAID_MS, type GuestOrder, type OrderStep, type QrPayment } from "@/lib/qr-menu/order";
import { guestMenu, pricedMenu, qrMenuSettings as guestSettings } from "@/lib/qr-menu/rules";
import { matchCustomer } from "@/lib/store/customers";
import { onlineActor } from "@/lib/store/orders";
import { localNow, storeSettings } from "@/lib/store/rules";
import { confirmPayment, recheckOrderPayment, startPayment, storePayAccount, type PayCtx, type PayOptions } from "@/lib/store/pay";
import { StoreApiError } from "@/lib/store/api";
import { nextContactCode } from "./contact-code";
import { chargesTaxedFor, computeLine, computeTotals, findByClientKey, insertDocument, taxContextFor } from "./documents";
import { autoAcceptOnline } from "./order-flow";
import { arrangedMenu } from "./qr-menu";
import { agentOrNull } from "./commissions";
import { endUnpaidJobTx, refundOrderOnlineTx, sendOrderRefunds, unpaidJobKey } from "./online-pay";
import { keepGuestDeviceTx } from "./push";
import { closedNow, modeOf, open, placeOf, waysToPay } from "./qr-menu-public";
import type { Tx } from "./stock";

/**
 * docs/41 §6, §9 — a guest's order from a table's code: placing it, reading it back, cancelling it. It is the same kind
 * of order as the online store's (a draft sales order, `source = 'web'`) with `meta.online.channel = 'qr'` and the
 * table, so the alarm, Accept and billing are the usual ones. Paying online is the store's own (lib/store/pay.ts) with the
 * shop's Razorpay account; the order rings when the money is in, and is dropped after 30 minutes without it. Nothing about a customer is ever read back to the phone.
 */

/** `reload`: the menu the guest sees is out of date. */
export type Refused = { ok: false; message: string; field?: "name" | "phone"; reload?: boolean };
/** `pay`: open Razorpay's window with this. `payError`: the order is there, paying isn't possible just now. */
export type Placed = { ok: true; order: GuestOrder; pay?: PayOptions; payError?: string } | Refused;
const no = (message: string, more: Partial<Refused> = {}): Refused => ({ ok: false, message, ...more });
const REFUSED = "The shop can't take this order here. Please ask the staff.";
type OnlineMeta = { online?: { channel?: string; payment?: QrPayment; paymentStatus?: string; payAt?: string; test?: boolean; name?: string; phone?: string; cancelledBy?: "customer" | "unpaid" } };
const OPEN = ["draft", "confirmed", "ready"];
/** To be paid online, and not paid yet. */
const owes = (o: OnlineMeta["online"]) => o?.payment === "online" && o.paymentStatus !== "paid";
class Stop extends Error { constructor(readonly refused: Refused) { super(refused.message); } }

/** `ua`: what the browser calls itself, for the Guests screen. */
export async function placeTableOrder(token: string, body: unknown, ua = ""): Promise<Placed> {
  const input = placeSchema.safeParse(body);
  if (!input.success) return no(input.error.issues[0]?.message ?? "Check your order and try again.");
  const v = input.data;
  const r = await open(token, async (bid): Promise<Placed> => {
    const p = await placeOf(bid, token);
    if (!p || p === "off" || (p.table && !p.table.enabled)) return no(p !== "off" && p?.table?.link ? "This link doesn't take orders now. Please ask the shop." : "This table's code doesn't take orders now. Please ask the staff.");
    if (!p.table) return no("Scan the code on your table to order.");
    const table = p.table;
    // nobody sits at a link: the shop has to know who will collect the order
    const o = table.link ? { ...p.settings.order, name: "must" as const, phone: "must" as const } : p.settings.order;
    if (!o.on) return no("The shop isn't taking orders from the menu now. Please ask the staff.", { reload: true });
    if (closedNow(p)) return no("The shop is closed now.", { reload: true });
    if (!(await waysToPay(p)).includes(v.payment)) return no("The shop changed how you can pay. Check it, then place the order again.", { reload: true });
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
        if (n!.device >= ORDER_LIMITS.waitingPerDevice || n!.at_table >= (table.link ? ORDER_LIMITS.waitingPerLink : ORDER_LIMITS.waitingPerTable)) throw new Stop(no("Your earlier orders are still waiting for the shop. Please wait a moment, or ask the staff."));
        if (n!.day >= ORDER_LIMITS.perDay) throw new Stop(no(REFUSED));

        // the menu as it is now decides what can be ordered, and at which price
        const a = await arrangedMenu(bid, null, table.group), group = v.prices === "group" ? table.group : null;
        const m = matchLines(pricedMenu(guestMenu({ ...a, design: null }), !!group), v.lines);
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
            locationId: table.locationId, tableId: table.id, contactId, priceGroupId: group?.id ?? null, commissionAgentId: await agentOrNull(tx, b!, table.agentId), orderType: table.link ? "takeaway" : "dine_in", docDate: new Date(), notes: null, source: "web", isKitchenOrder: lines.some((l) => l.isKitchenItem),
            meta: { clientKey, online: { channel: "qr", guest: true, name, ...(phone ? { phone } : {}), payment: v.payment, ...(v.payment === "online" ? { paymentStatus: "pending" } : {}), deviceId: v.device, test: v.payment === "online" && modeOf(o) === "test" } },
          },
          lines, totals,
        });
        await keepGuestDeviceTx(tx, bid, { key: v.device, contactId: phone ? contactId : null, name, phone: phone ?? "", ua });
        await logEvent(tx, { businessId: bid, userId: null, entity: "sales_order", entityId: d.id, action: "placed_online", changes: { channel: "qr", table: table.name } });
        if (v.payment === "online") await tx.insert(s.jobs).values({ kind: "qr_unpaid", class: "light", payload: { documentId: d.id }, businessId: bid, runAfter: new Date(Date.now() + UNPAID_MS), maxAttempts: 10, priority: 9, idempotencyKey: unpaidJobKey(bid, d.id) }).onConflictDoNothing();
        return { id: d.id, again: false };
      });
    } catch (e) {
      if (e instanceof Stop) return e.refused;
      if (e instanceof AppError) return no(e.message);
      throw e;
    }
    if (!out.again) { await autoAcceptOnline(bid, out.id); await notifyOutsideOrder(bid, table.locationId); }
    const order = (await orderView(bid, eq(s.documents.id, out.id)))!;
    if (order.online?.state !== "due") return { ok: true, order };
    try { return { ok: true, order, pay: await payFor(bid, out.id) }; } catch (e) { return { ok: true, order, payError: said(e) }; }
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
  const [r] = await db.select({ d: s.documents, table: sql<string | null>`case when ${s.tables_.kind} <> 'link' then ${s.tables_.name} end`, shop: s.businesses.name, sym: s.businesses.currencySymbol, settings: s.businesses.settings }).from(s.documents)
    .innerJoin(s.businesses, eq(s.businesses.id, s.documents.businessId)).leftJoin(s.tables_, eq(s.tables_.id, s.documents.tableId)).where(and(eq(s.documents.businessId, bid), which));
  if (!r) return null;
  const { d } = r, all = (r.settings ?? {}) as Record<string, unknown>, online = ((d.meta ?? {}) as OnlineMeta).online;
  const lines = await db.execute<{ name: string; variation: string; quantity: string; note: string | null; total: string }>(sql`
    select coalesce(nullif(m.title, ''), p.name) as name, v.name as variation, dl.quantity::text, dl.kitchen_note as note, dl.line_total::text as total
    from document_lines dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id left join qr_menu_items m on m.product_id = p.id and m.business_id = ${bid}
    where dl.document_id = ${d.id} order by dl.line_no`);
  // billed: the money is on the bill
  const [bill] = d.parentId ? await db.select({ paid: s.documents.paidTotal, total: s.documents.grandTotal }).from(s.documents).where(and(eq(s.documents.id, d.parentId), eq(s.documents.businessId, bid), eq(s.documents.type, "sale"), eq(s.documents.status, "final"))) : [];
  const { shopName, order } = guestSettings(all);
  const ops = online?.payment === "online" ? await db.select({ amount: s.ecomOnlinePayments.amount, refunds: s.ecomOnlinePayments.refunds }).from(s.ecomOnlinePayments).where(and(eq(s.ecomOnlinePayments.businessId, bid), eq(s.ecomOnlinePayments.documentId, d.id), eq(s.ecomOnlinePayments.status, "paid"))) : [];
  const sum = (l: Array<{ amount: string }>) => l.reduce((a, x) => a.plus(x.amount), new Decimal(0)), back = sum(ops.flatMap((o) => o.refunds).filter((x) => x.status !== "failed"));
  const pays = online?.payment !== "online" ? null : ops.length ? (back.gte(sum(ops).minus(0.004)) ? "returning" as const : "paid" as const) : owes(online) && OPEN.includes(d.status) ? "due" as const : null;
  const stage = pays === "due" && d.status === "draft" ? "paying" : guestStage(d);
  return {
    id: d.publicId, number: d.docNo, token: d.tokenNo, table: r.table, shop: shopName || r.shop, sym: r.sym, stage,
    // the staff's own words are written for the shop: only a reason from the shop's list is shown
    ended: stage !== "cancelled" ? null : online?.cancelledBy === "customer" ? { by: "guest", reason: null } : online?.cancelledBy === "unpaid" ? { by: "unpaid", reason: null }
      : { by: d.tokenNo ? "shop" : "refused", reason: d.cancelledReason && orderAcceptOf(all).reasons.includes(d.cancelledReason) ? d.cancelledReason : null },
    readyAt: d.promisedAt?.toISOString() ?? null, now: new Date().toISOString(), placedAt: d.createdAt.toISOString(), payment: online?.payment ?? null,
    paid: bill ? new Decimal(bill.paid).gte(bill.total) : new Decimal(d.paidTotal).gt(0) && new Decimal(d.paidTotal).gte(d.grandTotal), canCancel: stage === "paying" || (stage === "waiting" && order.cancel),
    online: pays && { state: pays, test: online?.test === true, instead: pays === "due" ? [...(order.payLater ? ["later" as const] : []), ...(order.cash ? ["cash" as const] : [])] : [] },
    items: lines.map((l) => ({ name: l.variation === "DEFAULT" ? l.name : `${l.name} - ${l.variation}`, qty: new Decimal(l.quantity).toString(), note: l.note, total: l.total })), total: d.grandTotal,
  };
}

/** Reading an order needs only its own token; the address's token just names the shop (a table's code may be new by now). */
export async function guestOrder(token: string, id: string): Promise<GuestOrder | null> {
  if (!PUBLIC_TOKEN_RE.test(id)) return null;
  const r = await open(token, (bid) => orderView(bid, byToken(bid, id)));
  return r === "off" ? null : r;
}

type Doc = typeof s.documents.$inferSelect;
const findOrder = async (bid: number, id: string): Promise<Doc | null> => (await (await getDb()).select().from(s.documents).where(byToken(bid, id)))[0] ?? null;
/** What to tell the guest when paying didn't work; a fault of ours stays in the log. */
function said(e: unknown): string {
  if (e instanceof StoreApiError || e instanceof AppError) return e.message;
  console.error("qr pay", e instanceof Error ? e.message : e);
  return "Paying online isn't working just now. Try again in a minute, or ask the staff.";
}

async function payCtx(bid: number, test: boolean): Promise<PayCtx> {
  const [b] = await (await getDb()).select({ name: s.businesses.name, currencyCode: s.businesses.currencyCode, settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bid));
  return { businessId: bid, mode: test ? "test" : "live", business: { name: b!.name, currencyCode: b!.currencyCode }, settings: { name: guestSettings((b!.settings ?? {}) as Record<string, unknown>).shopName } };
}

/** Razorpay's order for what this one still owes. The window is filled in with what this guest typed, nothing we know. */
async function payFor(bid: number, documentId: number): Promise<PayOptions> {
  const db = await getDb();
  const [d] = await db.select().from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, bid)));
  const online = ((d?.meta ?? {}) as OnlineMeta).online;
  if (!d || !OPEN.includes(d.status) || !owes(online)) throw new AppError("This order can't be paid now. Please ask the staff.");
  const ctx = await payCtx(bid, online?.test === true), acc = await storePayAccount(ctx);
  if (!acc) throw new AppError("The shop doesn't take payment online now. Please ask the staff.");
  const pay = await startPayment(ctx, acc, {
    purpose: "order", documentId: d.id, contactId: d.contactId!, amount: new Decimal(d.grandTotal).minus(d.paidTotal), receipt: `order-${d.docNo ?? d.id}`, description: d.docNo ? `Order ${d.docNo}` : "Order",
    prefill: { name: online?.name || null, contact: online?.phone || null, email: null },
  });
  // the window is open: the order isn't dropped while the guest is paying
  await db.execute(sql`update documents set meta = jsonb_set(meta, '{online,payAt}', to_jsonb(${new Date().toISOString()}::text)) where id = ${d.id} and business_id = ${bid}`);
  return pay;
}

/** Everything a guest does with an order they placed. */
export async function guestStep(token: string, id: string, body: unknown): Promise<Placed> {
  const input = orderStepSchema.safeParse(body);
  if (!input.success || !PUBLIC_TOKEN_RE.test(id)) return no("Try again.");
  const step: OrderStep = input.data;
  if (step.do === "cancel") return cancelTableOrder(token, id);
  const r = await open(token, async (bid): Promise<Placed> => {
    const d = await findOrder(bid, id);
    if (!d) return no("No such order.");
    const online = ((d.meta ?? {}) as OnlineMeta).online, view = async () => (await orderView(bid, byToken(bid, id)))!;
    if (online?.payment !== "online" || online.paymentStatus === "paid") return { ok: true, order: await view() };
    try {
      if (step.do === "verify") {
        const c = await confirmPayment(await payCtx(bid, online.test === true), step, d.id);
        return c.status === "paid" ? { ok: true, order: await view() } : { ok: true, order: await view(), payError: c.status === "failed" ? "The payment didn't go through. You can try again." : "Your bank is still confirming the payment. This page changes by itself." };
      }
      // paid already, and this phone never heard: record it rather than take the money twice
      const seen = await recheckOrderPayment(bid, d.id);
      if (seen === "paid") return { ok: true, order: await view() };
      if (step.do === "check") return { ok: true, order: await view() };
      if (seen === "unknown") return { ok: true, order: await view(), payError: "We can't reach the payment service to check your last try. Wait a minute, then try again." };
      if (step.do === "pay") { const pay = await payFor(bid, d.id); return { ok: true, order: await view(), pay }; }
      const refused = await payStaffInstead(bid, id, step.payment);
      return refused ? no(refused) : { ok: true, order: await view() };
    } catch (e) { return { ok: true, order: await view(), payError: said(e) }; }
  });
  return !r || r === "off" ? no("The menu isn't available right now. Please ask the staff.") : r;
}

/** The guest gives up paying online and pays the staff: the order goes to the shop now. Returns why not. */
async function payStaffInstead(bid: number, id: string, payment: "later" | "cash"): Promise<string | null> {
  const got = await (await getDb()).transaction(async (tx) => {
    const [d] = await tx.select().from(s.documents).where(byToken(bid, id)).for("update");
    const meta = (d?.meta ?? {}) as Record<string, unknown> & OnlineMeta;
    if (!d || !OPEN.includes(d.status)) return "This order can't be changed now. Please ask the staff.";
    if (!owes(meta.online)) return d;
    const [b] = await tx.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bid));
    const { order } = guestSettings((b?.settings ?? {}) as Record<string, unknown>);
    if (!(payment === "cash" ? order.cash : order.payLater)) return "The shop doesn't take that now. Please ask the staff.";
    const online = { ...meta.online, payment, test: false }; delete online.paymentStatus; delete online.payAt;
    await endUnpaidJobTx(tx, bid, d.id);
    await tx.update(s.documents).set({ meta: { ...meta, online }, updatedAt: new Date() }).where(eq(s.documents.id, d.id));
    await logEvent(tx, { businessId: bid, userId: null, entity: "sales_order", entityId: d.id, action: "pay_in_person_online", changes: { channel: "qr", payment } });
    return d;
  });
  if (typeof got === "string") return got;
  await autoAcceptOnline(bid, got.id); await notifyOutsideOrder(bid, got.locationId);
  return null;
}

/**
 * The `qr_unpaid` job, 30 minutes after an order to be paid online: ask Razorpay once more (the phone may have died after
 * paying), then drop it. One the shop accepted, or whose guest is paying right now, stays. Money that still comes in
 * after this is sent back by itself (recordOnlinePaymentTx).
 */
export async function dropUnpaidJob(job: typeof s.jobs.$inferSelect): Promise<{ done: true; result?: unknown } | { done: false; progress: Record<string, unknown> }> {
  const raw = job as unknown as Record<string, unknown>, bid = Number(raw.businessId ?? raw.business_id), documentId = Number((job.payload as { documentId?: number } | null)?.documentId);
  if (!bid || !documentId) return { done: true, result: { skipped: "bad payload" } };
  const seen = await recheckOrderPayment(bid, documentId);
  if (seen === "paid") return { done: true, result: { paid: true } };
  const db = await getDb();
  const [cur] = await db.select().from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, bid)));
  const online = ((cur?.meta ?? {}) as OnlineMeta).online;
  if (!cur || cur.status !== "draft" || !owes(online)) return { done: true, result: { kept: true } };
  if (online?.payAt && Date.now() - new Date(online.payAt).getTime() < PAYING_MS) return { done: false, progress: { paying: online.payAt } };
  if (seen === "unknown") throw new Error("Razorpay didn't say whether this order was paid");
  const loc = await db.transaction(async (tx) => {
    const [d] = await tx.select().from(s.documents).where(eq(s.documents.id, documentId)).for("update");
    const meta = (d?.meta ?? {}) as Record<string, unknown> & OnlineMeta;
    if (!d || d.status !== "draft" || !owes(meta.online)) return null;
    await tx.update(s.documents).set({ status: "cancelled", cancelledAt: new Date(), cancelledReason: "Not paid online in time", meta: { ...meta, online: { ...meta.online, cancelledBy: "unpaid" } }, updatedAt: new Date() }).where(eq(s.documents.id, d.id));
    await logEvent(tx, { businessId: bid, userId: null, entity: "sales_order", entityId: d.id, action: "dropped_unpaid", changes: { channel: "qr" } });
    return d.locationId;
  });
  if (loc) await notifyOutsideOrder(bid, loc);
  return { done: true, result: { dropped: !!loc } };
}

/** The guest changed their mind, before the shop accepted. What was paid online goes back. */
export async function cancelTableOrder(token: string, id: string): Promise<Placed> {
  if (!PUBLIC_TOKEN_RE.test(id)) return no("No such order.");
  const r = await open(token, async (bid): Promise<Placed> => {
    let documentId = 0, refunds: Array<{ refundPaymentId: number }> = [];
    const loc = await (await getDb()).transaction(async (tx) => {
      const [d] = await tx.select().from(s.documents).where(byToken(bid, id)).for("update");
      if (!d) return "none";
      if (d.status === "cancelled") return null;
      const [b] = await tx.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bid));
      const meta = (d.meta ?? {}) as Record<string, unknown> & OnlineMeta;
      if (d.status !== "draft" || !(owes(meta.online) || guestSettings((b?.settings ?? {}) as Record<string, unknown>).order.cancel)) return "late";
      documentId = d.id; await endUnpaidJobTx(tx, bid, d.id);
      if (meta.online?.payment === "online") refunds = await refundOrderOnlineTx(tx, bid, await onlineActor(tx, bid), d.id, "Cancelled by the customer");
      await tx.update(s.documents).set({ status: "cancelled", cancelledAt: new Date(), cancelledReason: "Cancelled by the customer", meta: { ...meta, online: { ...meta.online, cancelledBy: "customer" } }, updatedAt: new Date() }).where(eq(s.documents.id, d.id));
      await logEvent(tx, { businessId: bid, userId: null, entity: "sales_order", entityId: d.id, action: "cancelled_online", changes: { channel: "qr" } });
      return d.locationId;
    });
    if (loc === "none") return no("No such order.");
    if (loc === "late") return no("The shop has already accepted this order. Please ask the staff.");
    if (loc) await notifyOutsideOrder(bid, loc);
    await sendOrderRefunds(bid, documentId, refunds);
    return { ok: true, order: (await orderView(bid, byToken(bid, id)))! };
  });
  return !r || r === "off" ? no("The menu isn't available right now. Please ask the staff.") : r;
}

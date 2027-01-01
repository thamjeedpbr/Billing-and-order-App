import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { actorName, can, type Session } from "@/lib/auth/session";
import { logEvent } from "@/lib/db/log";
import { storeSettings } from "@/lib/store/rules";
import { orderAcceptOf, orderAlertsOf, shopOpen, type AlertOrder, type OrderAccept, type OrderAlerts, type OrderPoll } from "@/lib/order-alerts";
import type { PosSettings } from "@/lib/pos-orders";
import { dayStartOf, shopDay } from "@/lib/dates";
import { confirmLineQuantity, nextToken, sendToKitchen, updateLineStatus } from "./kitchen";
import type { Tx } from "./stock";

/**
 * A sales order from New to Ready (docs/modules/sales-orders.md §Phone board and §Order alerts): accept, start preparing,
 * ready, "somebody has seen it", and what the ringing alert asks for. The actions around it are in order-actions.ts.
 */

const inLocations = (session: Session) => can(session, "location.access_all") ? sql`` : session.locationIds.length ? sql`and d.location_id in ${session.locationIds}` : sql`and false`;
function assertLocation(session: Session, locationId: number | null) {
  if (locationId != null && !can(session, "location.access_all") && !session.locationIds.includes(locationId)) throw new AppError("No access to this location");
}

/** New → accepted: a token (unless it has one), when it will be ready, and the kitchen's tickets. */
export async function acceptOrderTx(tx: Tx, bid: number, id: number, by: { userId: number; session?: Session; auto?: boolean; readyMinutes?: number | null }): Promise<number | null> {
  const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "sales_order"))).for("update");
  if (!d) throw new AppError("Order not found");
  if (by.session) assertLocation(by.session, d.locationId);
  if (d.status !== "draft") throw new AppError(d.status === "cancelled" ? "This order was already cancelled" : "This order was already accepted");
  const [b] = await tx.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bid));
  const cfg = orderAcceptOf(b?.settings as Record<string, unknown>);
  const minutes = by.readyMinutes ?? (cfg.askTime ? cfg.minutes : null);
  const meta = (d.meta ?? {}) as Record<string, unknown>;
  await tx.update(s.documents).set({
    status: "confirmed", tokenNo: d.tokenNo ?? await nextToken(tx, bid, d.locationId!), updatedAt: new Date(),
    // a time the customer or the counter already agreed stays
    ...(minutes && !d.promisedAt ? { promisedAt: new Date(Date.now() + minutes * 60_000) } : {}),
    // accepted by somebody other than its taker = looked at: it stops ringing everywhere
    ...(by.auto ? { meta: { ...meta, autoAccepted: true } } : (d.source === "web" || d.createdBy !== by.userId) && !meta.reviewed ? { meta: { ...meta, reviewed: { at: new Date().toISOString(), by: by.userId } } } : {}),
  }).where(eq(s.documents.id, id));
  if (d.isKitchenOrder) await sendToKitchen(tx, id, bid, d.locationId!, by.userId);
  await logEvent(tx, { businessId: bid, userId: by.auto ? null : by.userId, entity: "sales_order", entityId: id, action: "accepted", changes: { auto: !!by.auto, readyMinutes: minutes } });
  return d.locationId;
}

/**
 * "Accept by itself" for online orders: called once the order (or its online payment) is saved. An order that can't be
 * accepted now simply waits in New for staff; the customer's order never fails over it.
 */
export async function autoAcceptOnline(bid: number, id: number): Promise<void> {
  try {
    const db = await getDb();
    const [d] = await db.select({ status: s.documents.status, meta: s.documents.meta, createdBy: s.documents.createdBy, source: s.documents.source, settings: s.businesses.settings })
      .from(s.documents).innerJoin(s.businesses, eq(s.businesses.id, s.documents.businessId)).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid)));
    if (!d || d.status !== "draft" || d.source !== "web" || orderAcceptOf(d.settings as Record<string, unknown>).online !== "auto") return;
    const online = (d.meta as { online?: { payment?: string; paymentStatus?: string } } | null)?.online;
    if (online?.payment === "online" && online.paymentStatus !== "paid") return; // accepted when the money is in
    await db.transaction((tx) => acceptOrderTx(tx, bid, id, { userId: d.createdBy, auto: true }));
  } catch (e) { console.error("[orders] auto-accept left it in New:", e); }
}

type OpenOrder = { type: string; status: string; locationId: number | null; meta: unknown; lines: Array<{ id: number; status: string; quantity: string }> };
/** The order locked, with its kitchen items still to finish. Checks the person may move it on. */
async function openOrderTx(tx: Tx, session: Session, id: number): Promise<OpenOrder> {
  const bid = session.business!.id;
  const [d] = await tx.select({ type: s.documents.type, status: s.documents.status, locationId: s.documents.locationId, meta: s.documents.meta }).from(s.documents)
    .where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), sql`${s.documents.type} in ('sales_order', 'sale')`)).for("update");
  if (!d) throw new AppError("Order not found");
  assertLocation(session, d.locationId);
  if (d.status === "cancelled") throw new AppError("This order was cancelled");
  if (d.status === "draft") throw new AppError("Accept the order first");
  const lines = await tx.execute<{ id: number; status: string; quantity: string }>(sql`
    select tl.id, tl.status, dl.quantity::text as quantity from kitchen_ticket_lines tl
    join kitchen_tickets kt on kt.id = tl.ticket_id join document_lines dl on dl.id = tl.document_line_id
    where kt.document_id = ${id} and kt.business_id = ${bid} and tl.status in ('sent', 'preparing') order by tl.id`);
  // kitchen items keep the kitchen's own permissions; an order with none (or a shop without the Kitchen module) is the counter's
  const kitchen = lines.length > 0 && !!session.business!.enabledModules?.kitchen;
  if (kitchen ? !can(session, "kitchen.kds.access") && !can(session, "kitchen.confirm_from_counter") : !can(session, "sales_order.confirm"))
    throw new AppError(`You need permission: ${kitchen ? "kitchen.confirm_from_counter" : "sales_order.confirm"}`);
  return { ...d, lines: lines.map((l) => ({ ...l, id: Number(l.id) })) };
}

export async function startPreparingTx(tx: Tx, session: Session, id: number): Promise<number | null> {
  const o = await openOrderTx(tx, session, id);
  const sent = o.lines.filter((l) => l.status === "sent").map((l) => l.id);
  if (sent.length) await updateLineStatus(tx, sent, "preparing", actorName(session));
  // nothing for a kitchen station: the order itself remembers when somebody started
  else if (!o.lines.length && o.type === "sales_order" && o.status === "confirmed")
    await tx.execute(sql`update documents set meta = jsonb_set(coalesce(meta, '{}'::jsonb), '{preparingAt}', to_jsonb(now())), updated_at = now() where id = ${id}`);
  return o.locationId;
}

/** Ready: every open kitchen item at its real weight (`weights`, by ticket line), or the order itself when it has none. */
export async function markReadyTx(tx: Tx, session: Session, id: number, weights: Record<string, string>): Promise<number | null> {
  const o = await openOrderTx(tx, session, id);
  // paid before it was ready, with nothing at a station: only the mark comes off (docs/43 §3.3)
  if (!o.lines.length && o.status === "invoiced" && (o.meta as { counterPreparing?: boolean } | null)?.counterPreparing) {
    await tx.execute(sql`update documents set meta = meta - 'counterPreparing', updated_at = now() where id = ${id}`);
    await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "sales_order", entityId: id, action: "ready" });
    return o.locationId;
  }
  if (!o.lines.length) {
    if (o.type !== "sales_order" || o.status !== "confirmed") throw new AppError("This order is already finished");
    await tx.update(s.documents).set({ status: "ready", updatedAt: new Date() }).where(eq(s.documents.id, id));
    await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "sales_order", entityId: id, action: "ready" });
    return o.locationId;
  }
  for (const l of o.lines) await confirmLineQuantity(tx, {
    ticketLineId: l.id, actualQty: weights[String(l.id)] ?? l.quantity, actor: actorName(session), reason: "Ready from the orders board",
    confirmedFrom: "counter", thenStatus: "ready", businessId: session.business!.id, allowOutsideTolerance: can(session, "kitchen.confirm_outside_tolerance"),
  });
  return o.locationId;
}

/** Somebody looked at these orders: they stop ringing on every device. The person who took an order lands on it straight away; that is not a review. Returns the locations to tell. */
export async function reviewOrdersTx(tx: Tx, session: Session, ids: number[]): Promise<number[]> {
  const rows = await tx.execute<{ location_id: number | null }>(sql`
    update documents d set meta = jsonb_set(coalesce(d.meta, '{}'::jsonb), '{reviewed}', jsonb_build_object('at', now(), 'by', ${session.user.id}::bigint))
    where d.business_id = ${session.business!.id} and d.id in ${ids} and d.type in ('sales_order', 'sale') and d.meta->'reviewed' is null
      and (d.source = 'web' or d.created_by is distinct from ${session.user.id}) ${inLocations(session)}
    returning d.location_id`);
  return [...new Set(rows.map((r) => Number(r.location_id)).filter(Boolean))];
}

/**
 * What the alert shows (api/poll/new-orders): orders nobody has looked at, oldest first. Online ones wait to be accepted
 * (or were accepted by themselves just now); staff orders from others count for 30 minutes, until the kitchen starts.
 * Orders older than a day stay in New without ringing, so switching the alert on never rings for last week's.
 */
export async function orderPoll(session: Session): Promise<OrderPoll> {
  const db = await getDb(); const b = session.business!; const bid = b.id;
  const cfg = orderAlertsOf(b.settings as Record<string, unknown>);
  const store = !!b.enabledModules?.ecommerce;
  const open = !cfg.shopHours || !store || shopOpen(storeSettings(b.settings as Record<string, unknown>).hours, new Date(), b.timeZone ?? "Asia/Kolkata");
  // a table's order to be paid online rings when the money is in (docs/41 §5)
  const online = sql`(d.type = 'sales_order' and d.source = 'web' and not (coalesce(d.meta->'online'->>'channel', '') = 'qr' and coalesce(d.meta->'online'->>'payment', '') = 'online' and coalesce(d.meta->'online'->>'paymentStatus', '') <> 'paid') and (d.status = 'draft' and d.created_at > now() - interval '24 hours'
    or d.status in ('confirmed', 'ready') and d.meta->>'autoAccepted' = 'true' and d.created_at > now() - interval '30 minutes'))`;
  const staff = sql`(d.source is distinct from 'web' and d.created_by is distinct from ${session.user.id} and d.created_at > now() - interval '30 minutes'
    and (d.type = 'sales_order' and (d.status = 'draft' or d.status = 'confirmed' and coalesce(d.kitchen_status, 'sent') = 'sent' and d.meta->'preparingAt' is null)
      or d.type = 'sale' and d.status = 'final' and d.is_kitchen_order and d.parent_id is null and d.kitchen_status = 'sent'))`;
  // a guest at a table is in the shop: their order rings outside the online store's hours too
  const which = [cfg.online ? (open ? online : sql`(${online} and d.meta->'online'->>'channel' = 'qr')`) : null, cfg.staff && open ? staff : null].filter((x) => x !== null);
  const [counts, rows, ready] = await Promise.all([
    db.execute<{ n: number }>(sql`select count(*)::int as n from documents d where d.business_id = ${bid} and d.type = 'sales_order' and d.status = 'draft' ${inLocations(session)}`),
    cfg.enabled && which.length ? db.execute<{
      id: number; doc_no: string | null; type: string; status: string; source: string | null; order_type: string | null; customer: string | null; total: string; notes: string | null;
      address: Record<string, string> | null; online: { channel?: string; guest?: boolean; name?: string; payment?: string; paymentStatus?: string; test?: boolean } | null; auto: boolean; created_at: string; items: string[] | null; table_name: string | null;
    }>(sql`
      select d.id, d.doc_no, d.type, d.status, d.source, d.order_type, c.display_name as customer, d.grand_total::text as total, d.notes, d.delivery_address as address, d.meta->'online' as online,
        coalesce(d.meta->>'autoAccepted' = 'true', false) as auto, d.created_at, (select t.name from tables_ t where t.id = d.table_id) as table_name,
        (select json_agg(concat(coalesce(nullif(dl.description, ''), p.name || case when v.name <> 'DEFAULT' then ' - ' || v.name else '' end), ' ', trim_scale(dl.quantity::numeric), coalesce(' ' || u.short_name, ''), ' (' || nullif(dl.kitchen_note, '') || ')') order by dl.line_no)
          from document_lines dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id left join units u on u.id = coalesce(dl.unit_id, p.unit_id) where dl.document_id = d.id) as items
      from documents d left join contacts c on c.id = d.contact_id
      where d.business_id = ${bid} and d.created_at > now() - interval '24 hours' and d.meta->'reviewed' is null and (${sql.join(which, sql` or `)}) ${inLocations(session)}
      order by d.created_at, d.id limit 30`) : [],
    db.execute<{ id: number; token: string }>(sql`select d.id, coalesce(d.token_no, d.doc_no, d.id::text) as token from documents d
      where d.business_id = ${bid} and d.type = 'sales_order' and d.status = 'ready' and d.updated_at > now() - interval '2 hours' ${inLocations(session)} order by d.updated_at desc limit 50`),
  ]);
  const orders: AlertOrder[] = [...rows].map((r) => ({
    id: Number(r.id), docNo: r.doc_no, sale: r.type === "sale", online: r.source === "web", toAccept: r.status === "draft", auto: r.auto, orderType: r.order_type,
    customer: r.online?.guest && r.online.name ? r.online.name : r.customer, guest: !!r.online?.guest && r.online.channel !== "qr", table: r.table_name, total: String(r.total), payment: r.online?.payment ?? null, paidOnline: r.online?.paymentStatus === "paid", test: r.online?.payment === "online" && r.online.test === true,
    place: r.address ? [r.address.line1, r.address.landmark, r.address.city].filter(Boolean).join(", ") || null : null, notes: r.notes, items: r.items ?? [], createdAt: new Date(r.created_at).toISOString(),
  }));
  return { now: Date.now(), waiting: Number(counts[0]?.n ?? 0), orders, ready: ready.map((r) => ({ id: Number(r.id), token: String(r.token) })) };
}

/**
 * Settings › POS settings: `settings.pos.orders`, `settings.pos.require_register`, `settings.day_start`. The hour the day
 * starts can't move while the Daily money report has a day counted and not finished: its money would change sides.
 */
export async function savePosSettings(tx: Tx, session: Session, v: PosSettings) {
  const bid = session.business!.id;
  const [b] = await tx.select({ settings: s.businesses.settings, tz: s.businesses.timeZone }).from(s.businesses).where(eq(s.businesses.id, bid)).for("update");
  if (dayStartOf(b) !== v.dayStart) {
    const today = shopDay(new Date(), b!.tz, dayStartOf(b));
    const [open] = await tx.execute<{ day: string }>(sql`select day::text as day from money_days where business_id = ${bid} and (status <> 'verified' or day >= ${today}::date) order by day desc limit 1`);
    if (open) throw new AppError("A day in the Daily money report is counted but not finished, or today is already counted. Finish it and change this tomorrow before counting.", "dayStart", "CONFLICT");
  }
  await tx.execute(sql`update businesses set settings = coalesce(settings, '{}'::jsonb)
    || jsonb_build_object('day_start', ${v.dayStart}::int, 'pos', coalesce(settings->'pos', '{}'::jsonb) || jsonb_build_object('orders', ${JSON.stringify(v.orders)}::jsonb, 'require_register', ${v.requireRegister}::boolean)), updated_at = now() where id = ${bid}`);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "pos_settings", entityId: bid, action: "updated", changes: { ...v.orders, requireRegister: v.requireRegister, dayStart: v.dayStart } });
}

/** Settings › Order alerts and › Accepting orders. */
export async function saveOrderSettings(tx: Tx, session: Session, key: "orderAlerts" | "orderAccept", value: OrderAlerts | OrderAccept) {
  const bid = session.business!.id;
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), ${`{${key}}`}::text[], ${JSON.stringify(value)}::jsonb), updated_at = now() where id = ${bid}`);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: key === "orderAlerts" ? "order_alerts" : "order_accepting", entityId: bid, action: "updated", changes: { ...value } });
}

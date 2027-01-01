import "server-only";
import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { getControlDb, getDb, schema as s } from "@/lib/db/client";
import { open as unseal, seal } from "@/lib/db/secret-box";
import { withBusiness } from "@/lib/db/tenant";
import { logEvent } from "@/lib/db/log";
import { AppError } from "@/lib/errors";
import { isDesktop } from "@/lib/runtime";
import type { Session } from "@/lib/auth/session";
import { alertAfter, orderAlertsOf, shopOpen } from "@/lib/order-alerts";
import { storeSettings } from "@/lib/store/rules";
import { guestStage } from "@/lib/qr-menu/order";
import { OFFERS_TEXT } from "@/lib/qr-menu/offers";
import { deviceOf, guestNews, guestPushSchema, guestWords, type PushMessage, type Subscription } from "@/lib/qr-menu/push";
import { qrMenuSettings } from "@/lib/qr-menu/rules";
import { appAddress, firebaseApp, isApp, sendToApp, serviceAccount, type FirebaseApp, type FirebaseKey } from "@/lib/fcm";
import { platformSettings } from "@/lib/platform-settings";
import { newPushKeys, pushKeysOk, pushService, sendPush, type PushKeys } from "@/lib/web-push";
import { open, placeOf } from "./qr-menu-public";
import { REPAIR_OPEN } from "./repair-settings";
import { repairWords, type RepairNews } from "@/lib/repair-push";
import type { Tx } from "./stock";

/**
 * docs/41 §7, §8 — messages to phones that aren't looking: a guest hears that their order is accepted, ready or not
 * accepted; staff hear of a new order with the app closed. Sent by the website only. `tellOrders` looks at a business's
 * recent orders and tells what hasn't been told, so it can be called after any change, by anyone, any number of times:
 * `order_pushes` keeps each message to one. It runs after every order change (lib/live.ts), when a shop PC's changes
 * arrive (services/sync.ts) and every 5 minutes for what was missed (/api/cron).
 */

// ── The platform's key ─────────────────────────────────────────────────────────────────────────────────────────────

const KEYS_ROW = "web_push.keys";
let keys: PushKeys | null = null;
/** Made once, by itself, and kept sealed in the control database. null = messages aren't possible here (no DB_CRED_KEY). */
export async function pushKeys(): Promise<PushKeys | null> {
  if (keys || isDesktop() || !process.env.DB_CRED_KEY) return keys;
  try {
    return await withBusiness(null, async () => {
      const db = await getControlDb(), read = async () => (await db.select({ value: s.platformSettings.value }).from(s.platformSettings).where(eq(s.platformSettings.key, KEYS_ROW)))[0]?.value;
      let row = await read();
      if (!row) {
        await db.insert(s.platformSettings).values({ key: KEYS_ROW, value: await seal(JSON.stringify(newPushKeys())), isSecret: true }).onConflictDoNothing();
        row = await read(); // two at once: the first one's
      }
      return (keys = JSON.parse(await unseal(row!)) as PushKeys);
    });
  } catch (e) { console.error("push keys", e instanceof Error ? e.message : e); return null; }
}

/** What the Android app needs to get messages; null = Firebase isn't set up (both files: one alone can't send). */
export async function androidPush(): Promise<FirebaseApp | null> {
  if (isDesktop()) return null;
  const p = await platformSettings(["firebase.app", "firebase.service_account"]);
  return p["firebase.service_account"] ? firebaseApp(p["firebase.app"] ?? "") : null;
}
const firebaseKey = async (): Promise<FirebaseKey | null> => serviceAccount((await platformSettings(["firebase.service_account"]))["firebase.service_account"] ?? "");

// ── Who gets messages ──────────────────────────────────────────────────────────────────────────────────────────────

/** A guest's phone, kept with its order. What they leave empty this time stays as it was. */
export async function keepGuestDeviceTx(tx: Tx, bid: number, d: { key: string; contactId: number | null; name: string; phone: string; ua: string }) {
  const row = { ...(d.contactId ? { contactId: d.contactId } : {}), ...(d.name ? { name: d.name } : {}), ...(d.phone ? { phone: d.phone } : {}), ...deviceOf(d.ua), lastOrderAt: new Date() };
  await tx.insert(s.guestDevices).values({ businessId: bid, deviceKey: d.key, ...row })
    .onConflictDoUpdate({ target: [s.guestDevices.businessId, s.guestDevices.deviceKey], set: { ...row, updatedAt: new Date() } });
}

/** What a staff member can hear of on a device: new orders, or their repair jobs. */
export type StaffPushKind = "orders" | "repairs";
/** One address per phone (or per staff browser); a browser that changed hands goes to the new one. */
async function keepTx(tx: Tx, bid: number, who: { guestDeviceId: number } | { userId: number }, v: Subscription, kind: StaffPushKind = "orders"): Promise<number> {
  const own = { guestDeviceId: null, userId: null, ...who }, hears = { orders: kind === "orders", repairs: kind === "repairs" };
  // the same person adds to what this device hears; another person starts afresh
  const add = (col: "orders" | "repairs") => sql`(${s.pushSubscriptions[col]} and ${s.pushSubscriptions.userId} is not distinct from excluded.user_id) or ${hears[col]}`;
  const [r] = await tx.insert(s.pushSubscriptions).values({ businessId: bid, ...own, ...hears, ...v })
    .onConflictDoUpdate({ target: [s.pushSubscriptions.businessId, s.pushSubscriptions.endpoint], set: { ...own, orders: add("orders"), repairs: add("repairs"), p256dh: v.p256dh, auth: v.auth, updatedAt: new Date() } }).returning({ id: s.pushSubscriptions.id });
  if ("guestDeviceId" in who) await tx.delete(s.pushSubscriptions).where(and(eq(s.pushSubscriptions.businessId, bid), eq(s.pushSubscriptions.guestDeviceId, who.guestDeviceId), ne(s.pushSubscriptions.id, r!.id)));
  return r!.id;
}
/** No more offers to this phone; when they agreed, and to what, stays on record. */
export const stopOffersTx = (tx: Pick<Tx, "update">, guestDeviceId: number) => tx.update(s.guestDevices).set({ offersStoppedAt: new Date(), updatedAt: new Date() }).where(and(eq(s.guestDevices.id, guestDeviceId), isNull(s.guestDevices.offersStoppedAt)));
const usable = (v: Subscription) => pushService(v.endpoint) && pushKeysOk(v);

/**
 * The guest tapped Notify me, switched messages off, or said yes or no to offers. Only a phone that has ordered here can.
 * `offers` in the answer: this phone gets offers now.
 */
export async function guestPush(token: string, body: unknown): Promise<{ ok: boolean; offers?: true }> {
  const input = guestPushSchema.safeParse(body);
  if (!input.success || (input.data.sub && !usable(input.data.sub))) return { ok: false };
  const { device, sub, offers } = input.data;
  const r = await open(token, async (bid) => {
    const p = await placeOf(bid, token);
    if (!p || p === "off" || (sub && !p.settings.order.notify)) return "no";
    const db = await getDb();
    const [g] = await db.select({ id: s.guestDevices.id, at: s.guestDevices.offersAt, stopped: s.guestDevices.offersStoppedAt }).from(s.guestDevices).where(and(eq(s.guestDevices.businessId, bid), eq(s.guestDevices.deviceKey, device)));
    if (!g) return "no";
    const getsOffers = !!g.at && !g.stopped, ofGuest = and(eq(s.pushSubscriptions.businessId, bid), eq(s.pushSubscriptions.guestDeviceId, g.id));
    if (sub === null) {
      await db.transaction(async (tx) => { await tx.delete(s.pushSubscriptions).where(ofGuest); if (getsOffers) await stopOffersTx(tx, g.id); });
      return "ok";
    }
    if (sub) await db.transaction(async (tx) => {
      const had = await tx.select({ id: s.pushSubscriptions.id }).from(s.pushSubscriptions).where(and(eq(s.pushSubscriptions.businessId, bid), eq(s.pushSubscriptions.guestDeviceId, g.id))).limit(1);
      // what is on their screen right now is no news
      if (!had.length) for (const o of await recentOrders(tx, bid, device)) { const n = guestNews(o, o.told); if (n) await claim(tx, bid, o.id, `guest:${n}`); }
      await keepTx(tx, bid, { guestDeviceId: g.id }, sub);
    });
    if (offers === undefined || offers === getsOffers) return getsOffers ? "offers" : "ok";
    if (!offers) { await stopOffersTx(db, g.id); return "ok"; }
    // a yes counts only where it was asked, on a phone that can get them
    if (!p.settings.order.notify || !p.settings.order.offers || !(await db.select({ id: s.pushSubscriptions.id }).from(s.pushSubscriptions).where(ofGuest).limit(1)).length) return "ok";
    await db.update(s.guestDevices).set({ offersAt: new Date(), offersText: OFFERS_TEXT, offersStoppedAt: null, updatedAt: new Date() }).where(eq(s.guestDevices.id, g.id));
    return "offers";
  });
  return r === "offers" ? { ok: true, offers: true } : { ok: r === "ok" };
}

const mine = (session: Session) => and(eq(s.pushSubscriptions.businessId, session.business!.id), eq(s.pushSubscriptions.userId, session.user.id))!;
/** This staff member's browser gets new orders (or their repair jobs) with the app closed. Returns the row, kept in a cookie so signing out ends it. */
export async function staffPushTx(tx: Tx, session: Session, sub: Subscription, kind: StaffPushKind = "orders"): Promise<number> {
  if (session.impersonatedBy) throw new AppError("Not while you are logged in as someone else.");
  if (!appAddress.test(sub.endpoint) && !usable(sub)) throw new AppError("This browser can't get messages. Use Chrome or Edge.");
  const id = await keepTx(tx, session.business!.id, { userId: session.user.id }, sub, kind);
  await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "user", entityId: session.user.id, action: "push_on", changes: { kind } });
  return id;
}
/** Firebase gave the tablet a new address: the same person keeps getting messages there. Only their own old one moves. */
export async function staffPushMoveTx(tx: Tx, session: Session, from: string, to: string): Promise<boolean> {
  const [old] = await tx.select({ id: s.pushSubscriptions.id }).from(s.pushSubscriptions).where(and(mine(session), eq(s.pushSubscriptions.endpoint, from))).for("update");
  if (!old || session.impersonatedBy) return false;
  if (from === to) return true;
  await tx.delete(s.pushSubscriptions).where(and(eq(s.pushSubscriptions.businessId, session.business!.id), eq(s.pushSubscriptions.endpoint, to)));
  await tx.update(s.pushSubscriptions).set({ endpoint: to, updatedAt: new Date() }).where(eq(s.pushSubscriptions.id, old.id));
  return true;
}
export async function staffPushOff(session: Session, which: { endpoint: string } | { id: number }) {
  await (await getDb()).delete(s.pushSubscriptions).where(and(mine(session), "id" in which ? eq(s.pushSubscriptions.id, which.id) : eq(s.pushSubscriptions.endpoint, which.endpoint)));
}
/** One kind off on this device; the other stays. `left` = this device still hears something. */
export async function staffPushLess(session: Session, endpoint: string, kind: StaffPushKind): Promise<{ left: boolean }> {
  return (await getDb()).transaction(async (tx) => {
    const here = and(mine(session), eq(s.pushSubscriptions.endpoint, endpoint));
    const [r] = await tx.update(s.pushSubscriptions).set(kind === "orders" ? { orders: false } : { repairs: false }).where(here).returning({ orders: s.pushSubscriptions.orders, repairs: s.pushSubscriptions.repairs });
    const left = !!r && (r.orders || r.repairs);
    if (r && !left) await tx.delete(s.pushSubscriptions).where(here);
    return { left };
  });
}
export const staffPushHere = async (session: Session, endpoint: string, kind: StaffPushKind = "orders") => (await (await getDb()).select({ id: s.pushSubscriptions.id }).from(s.pushSubscriptions)
  .where(and(mine(session), eq(s.pushSubscriptions.endpoint, endpoint), eq(s.pushSubscriptions[kind], true)))).length > 0;

// ── Telling ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The database, or a transaction in it. */
type Q = Pick<Tx, "select" | "insert" | "delete" | "execute">;
type Online = { channel?: string; payment?: string; paymentStatus?: string; test?: boolean; cancelledBy?: string; deviceId?: string };
/** QR orders changed in the last half hour: later than that, "accepted" is no longer news. */
async function recentOrders(tx: Q, bid: number, device: string | null) {
  const rows = await tx.execute<{ id: number; doc_no: string | null; token_no: string | null; status: string; kitchen: string | null; delivery: string | null; online: Online; ready_at: string | null; table_token: string | null; back: boolean; told: string[] | null }>(sql`
    select d.id, d.doc_no, d.token_no, d.status, d.kitchen_status as kitchen, d.delivery_status as delivery, d.meta->'online' as online, d.promised_at as ready_at, t.qr_token as table_token,
      exists (select 1 from ecom_online_payments p, jsonb_array_elements(p.refunds) r where p.business_id = d.business_id and p.document_id = d.id and p.status = 'paid' and r->>'status' <> 'failed') as back,
      (select json_agg(substr(o.what, 7)) from order_pushes o where o.document_id = d.id and o.what like 'guest:%') as told
    from documents d left join tables_ t on t.id = d.table_id
    where d.business_id = ${bid} and d.type = 'sales_order' and d.source = 'web' and d.meta->'online'->>'channel' = 'qr' and d.created_at > now() - interval '12 hours'
      and coalesce(d.updated_at, d.created_at) > now() - interval '30 minutes'
      and ${device ? sql`d.meta->'online'->>'deviceId' = ${device}` : sql`exists (select 1 from guest_devices g join push_subscriptions p on p.guest_device_id = g.id where g.business_id = d.business_id and g.device_key = d.meta->'online'->>'deviceId')`}
    order by d.id limit 200`);
  return [...rows].map((r) => {
    const unpaid = r.online.cancelledBy === "unpaid";
    // still to be paid online: the shop hasn't got it, and the guest is looking at it
    const stage = r.status === "draft" && r.online.payment === "online" && r.online.paymentStatus !== "paid" ? "paying" as const : guestStage({ status: r.status, kitchenStatus: r.kitchen, deliveryStatus: r.delivery });
    return { id: Number(r.id), number: r.doc_no, device: r.online.deviceId ?? "", stage, byGuest: r.online.cancelledBy === "customer", unpaid, returning: r.back, accepted: !!r.token_no, readyAt: r.ready_at ? new Date(r.ready_at).toISOString() : null, tableToken: r.table_token, told: r.told ?? [] };
  });
}

/** Take a message to send; false = someone else has it, or it was sent. */
const claim = async (tx: Q, bid: number, documentId: number, what: string) => (await tx.insert(s.orderPushes).values({ businessId: bid, documentId, what }).onConflictDoNothing().returning({ id: s.orderPushes.id })).length > 0;

type Sub = { id: number; endpoint: string; p256dh: string; auth: string };
/** Sends to these browsers and tablets; one that is gone is forgotten. false = it reached none of them, and another try may. */
async function deliver(db: Q, k: PushKeys, subs: Sub[], message: PushMessage, ttl: number): Promise<boolean> {
  const fk = subs.some((x) => isApp(x.endpoint)) ? await firebaseKey() : null;
  const got = await Promise.all(subs.map((x) => (isApp(x.endpoint) ? fk ? sendToApp(fk, x.endpoint, message, ttl) : "failed" as const : sendPush(k, x, message, ttl)))), gone = subs.filter((_, i) => got[i] === "gone").map((x) => x.id);
  if (gone.length) await db.delete(s.pushSubscriptions).where(inArray(s.pushSubscriptions.id, gone));
  return !got.includes("failed") || got.includes("sent");
}
/** A message about an order. Not sent anywhere = given back, for the next look. */
async function send(db: Q, k: PushKeys, documentId: number, what: string, subs: Sub[], message: PushMessage, ttl: number) {
  if (!(await deliver(db, k, subs, message, ttl))) await db.delete(s.orderPushes).where(and(eq(s.orderPushes.documentId, documentId), eq(s.orderPushes.what, what)));
}
/** SQL: user `u` holds this permission. */
const has = (key: string) => sql`((u.is_super_admin or exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id and r.is_system) or exists (select 1 from user_roles ur join role_permissions rp on rp.role_id = ur.role_id where ur.user_id = u.id and rp.permission_key = ${key})
      or exists (select 1 from user_permission_overrides o where o.user_id = u.id and o.permission_key = ${key} and o.effect <> 'deny')) and not exists (select 1 from user_permission_overrides o where o.user_id = u.id and o.permission_key = ${key} and o.effect = 'deny'))`;
/** SQL: device `p` of user `u`, who still works here and hasn't signed out since it was switched on. */
const reachable = (bid: number) => sql`p.business_id = ${bid} and u.business_id = ${bid} and u.is_active and u.allow_login and u.deleted_at is null and (u.signed_out_at is null or u.signed_out_at < coalesce(p.updated_at, p.created_at))`;
const locsOf = sql`coalesce((select json_agg(ul.location_id) from user_locations ul where ul.user_id = u.id), '[]')`;

/** Tell guests and staff of this business what they haven't heard yet about today's orders. */
export async function tellOrders(bid: number): Promise<void> {
  if (isDesktop()) return;
  await withBusiness(bid, async () => {
    const db = await getDb();
    // most shops have nobody to tell: one quick look
    const [any] = await db.execute<{ guests: boolean; staff: boolean }>(sql`
      select exists (select 1 from push_subscriptions where business_id = ${bid} and guest_device_id is not null) as guests, exists (select 1 from push_subscriptions where business_id = ${bid} and user_id is not null and orders) as staff`);
    if (!any!.guests && !any!.staff) return;
    const k = await pushKeys(), [b] = await db.select().from(s.businesses).where(eq(s.businesses.id, bid));
    if (!k || !b) return;
    await Promise.all([any!.guests && tellGuests(db, k, b), any!.staff && tellStaff(db, k, b)]);
  });
}

type Business = typeof s.businesses.$inferSelect;
async function tellGuests(db: Q, k: PushKeys, b: Business) {
  const menu = qrMenuSettings(b.settings as Record<string, unknown> | null), title = menu.shopName || b.name;
  await Promise.all((await recentOrders(db, b.id, null)).map(async (o) => {
    const news = guestNews(o, o.told);
    if (!news || !(await claim(db, b.id, o.id, `guest:${news}`))) return;
    const subs = await db.select({ id: s.pushSubscriptions.id, endpoint: s.pushSubscriptions.endpoint, p256dh: s.pushSubscriptions.p256dh, auth: s.pushSubscriptions.auth }).from(s.pushSubscriptions)
      .innerJoin(s.guestDevices, eq(s.guestDevices.id, s.pushSubscriptions.guestDeviceId)).where(and(eq(s.guestDevices.businessId, b.id), eq(s.guestDevices.deviceKey, o.device)));
    const token = o.tableToken ?? menu.shopToken;
    await send(db, k, o.id, `guest:${news}`, subs, { title, body: guestWords(news, { ...o, knew: o.told.includes("cancelled") }, Date.now()), url: token ? `/m/${token}` : "/", tag: `order-${o.id}` }, 30 * 60);
  }));
}

/** Looks again when an order has waited long enough for the owner to hear of it. One look per business at a time. */
const later = new Map<number, number>();
function lookAgain(bid: number, ms: number) {
  const at = Date.now() + ms, set = later.get(bid);
  if (set && set > Date.now() && set <= at) return;
  later.set(bid, at);
  setTimeout(() => { if (later.get(bid) === at) later.delete(bid); void tellOrders(bid).catch((e) => console.error("push", e instanceof Error ? e.message : e)); }, ms + 500).unref?.();
}

async function tellStaff(db: Q, k: PushKeys, b: Business) {
  const all = (b.settings ?? {}) as Record<string, unknown>, cfg = orderAlertsOf(all);
  if (!cfg.enabled || !cfg.online) return;
  const open = !cfg.shopHours || !b.enabledModules?.ecommerce || shopOpen(storeSettings(all).hours, new Date(), b.timeZone ?? "Asia/Kolkata");
  // the same orders that ring (services/order-flow.ts orderPoll), for an hour
  const orders = [...await db.execute<{ id: number; location_id: number | null; table_name: string | null; auto: boolean; test: boolean; age: number; told: string[] | null }>(sql`
    select d.id, d.location_id, (select t.name from tables_ t where t.id = d.table_id) as table_name, d.status <> 'draft' as auto, coalesce(d.meta->'online'->>'payment' = 'online' and d.meta->'online'->>'test' = 'true', false) as test,
      extract(epoch from now() - d.created_at)::int as age, (select json_agg(o.what) from order_pushes o where o.document_id = d.id and o.what like 'staff:%') as told
    from documents d where d.business_id = ${b.id} and d.type = 'sales_order' and d.source = 'web' and d.created_at > now() - interval '1 hour' and d.meta->'reviewed' is null
      and not (coalesce(d.meta->'online'->>'channel', '') = 'qr' and coalesce(d.meta->'online'->>'payment', '') = 'online' and coalesce(d.meta->'online'->>'paymentStatus', '') <> 'paid')
      and (d.status = 'draft' or d.status in ('confirmed', 'ready') and d.meta->>'autoAccepted' = 'true' and d.created_at > now() - interval '30 minutes')
      ${open ? sql`` : sql`and d.meta->'online'->>'channel' = 'qr'`}
    order by d.id limit 30`)];
  if (!orders.length) return;
  const people = [...await db.execute<Sub & { admin: boolean; accepts: boolean; everywhere: boolean; roles: number[]; locs: number[] }>(sql`
    select p.id, p.endpoint, p.p256dh, p.auth, (u.is_super_admin or exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id and r.is_system)) as admin,
      ${has("sales_order.confirm")} as accepts, ${has("location.access_all")} as everywhere,
      coalesce((select json_agg(ur.role_id) from user_roles ur where ur.user_id = u.id), '[]') as roles, ${locsOf} as locs
    from push_subscriptions p join users u on u.id = p.user_id
    where ${reachable(b.id)} and p.orders and ${has("sales_order.view_all")}`)];
  let next = Infinity;
  await Promise.all(people.flatMap((p) => {
    const wait = alertAfter(cfg, { roleIds: p.roles.map(Number), admin: p.admin, accepts: p.accepts });
    return wait === null ? [] : orders.map(async (o) => {
      const what = `staff:${p.id}`;
      if (o.told?.includes(what) || !(p.everywhere || (o.location_id != null && p.locs.map(Number).includes(Number(o.location_id))))) return;
      // the owner only hears of an order nobody answered
      if (o.age < wait * 60) { next = Math.min(next, wait * 60 - o.age); return; }
      if ((wait > 0 && o.auto) || !(await claim(db, b.id, Number(o.id), what))) return;
      const body = [o.table_name, o.auto ? "Accepted by itself" : wait > 0 ? `Waiting for ${Math.max(1, Math.floor(o.age / 60))} minutes` : "Waiting for you to accept", o.test ? "Test payment" : null].filter(Boolean).join(" · ");
      await send(db, k, Number(o.id), what, [p], { title: "New order", body, url: `/sales/orders/${o.id}`, tag: `order-${o.id}` }, 15 * 60);
    });
  }));
  if (next < Infinity) lookAgain(b.id, next * 1000);
}

/**
 * modules/repair.md §Phone alerts — a technician hears of a job given to them; whoever took it in, and its technician, that
 * it is ready. Never the one who did it. Like `tellOrders`, it looks at what hasn't been told, so anything may call it.
 */
export async function tellRepairs(bid: number): Promise<void> {
  if (isDesktop()) return;
  await withBusiness(bid, async () => {
    const db = await getDb();
    const [any] = await db.execute<{ on: boolean }>(sql`select exists (select 1 from push_subscriptions where business_id = ${bid} and user_id is not null and repairs) as on`);
    if (!any!.on) return;
    const k = await pushKeys(), [b] = await db.select().from(s.businesses).where(eq(s.businesses.id, bid));
    if (!k || !b?.enabledModules?.repair) return;
    // the last time each job was given out (when it was made, or its technician changed) and the last time it became ready
    const news = [...await db.execute<RepairNews & { event: number; at: number; by: number | null; technician: number | null; created_by: number | null; location_id: number }>(sql`
      select e.id as event, extract(epoch from e.at)::float8 as at, e.user_id as by, x.kind, j.id, j.job_no as "jobNo", j.brand, j.model, j.problems, j.priority, j.is_warranty as warranty, j.is_resolved as resolved,
        j.technician_id as technician, j.created_by, j.location_id
      from repair_jobs j cross join (values ('given'), ('ready')) x(kind)
        cross join lateral (select * from repair_status_events v where v.job_id = j.id
          and case x.kind when 'given' then v.from_status is null or (v.note like 'Technician: %' and v.to_status = v.from_status) else v.to_status = 'ready' and v.from_status <> 'ready' end order by v.at desc, v.id desc limit 1) e
      where j.business_id = ${bid} and j.deleted_at is null and coalesce(j.updated_at, j.created_at) > now() - interval '12 hours' and e.at > now() - interval '12 hours'
        and case x.kind when 'given' then j.technician_id is not null and j.status in ${REPAIR_OPEN.filter((x) => x !== "ready")} else j.status = 'ready' end
      order by e.id desc limit 200`)];
    if (!news.length) return;
    const people = [...await db.execute<Sub & { user: number; since: number; all: boolean; assigned: boolean; own: boolean; everywhere: boolean; locs: number[] }>(sql`
      select p.id, p.endpoint, p.p256dh, p.auth, u.id as "user", extract(epoch from coalesce(p.updated_at, p.created_at))::float8 as since, ${has("repair.view_all")} as all, ${has("repair.view_assigned_only")} as assigned, ${has("repair.view_own")} as own,
        ${has("location.access_all")} as everywhere, ${locsOf} as locs
      from push_subscriptions p join users u on u.id = p.user_id where ${reachable(bid)} and p.repairs`)];
    await Promise.all(people.flatMap((p) => (["given", "ready"] as const).map(async (kind) => {
      const me = Number(p.user), is = (v: number | null) => v != null && Number(v) === me;
      const mine = news.filter((n) => n.kind === kind && !is(n.by) && Number(n.at) > Number(p.since)
        && (is(n.technician) || (kind === "ready" && is(n.created_by)))
        && (p.everywhere || p.locs.map(Number).includes(Number(n.location_id)))
        && (p.all || (p.assigned ? is(n.technician) : p.own))); // the jobs they can open (repair.ts canSeeJob)
      if (!mine.length) return;
      const got = new Set((await db.insert(s.repairPushes).values(mine.map((n) => ({ businessId: bid, eventId: Number(n.event), subscriptionId: Number(p.id) }))).onConflictDoNothing().returning({ e: s.repairPushes.eventId })).map((x) => Number(x.e)));
      const fresh = mine.filter((n) => got.has(Number(n.event)));
      if (fresh.length && !(await deliver(db, k, [p], repairWords(kind, fresh), 6 * 3600)))
        await db.delete(s.repairPushes).where(and(eq(s.repairPushes.subscriptionId, Number(p.id)), inArray(s.repairPushes.eventId, [...got])));
    })));
  });
}

/** After an order (or a repair job) changed at this location. Never waited for, never fails the work it follows. */
export async function tellLocation(locationId: number, kind: StaffPushKind = "orders"): Promise<void> {
  if (isDesktop()) return;
  try {
    const [l] = await (await getDb()).select({ bid: s.locations.businessId }).from(s.locations).where(eq(s.locations.id, locationId));
    if (l) await (kind === "repairs" ? tellRepairs : tellOrders)(l.bid);
  } catch (e) { console.error("push", e instanceof Error ? e.message : e); }
}
/** Every 5 minutes, in each database: what no change told (a PC on the shared database, a restart, a failed send). */
export async function tellMissed(): Promise<void> {
  if (isDesktop()) return;
  const rows = await (await getDb()).execute<{ bid: number }>(sql`
    select distinct p.business_id as bid from push_subscriptions p where exists (select 1 from documents d where d.business_id = p.business_id and d.type = 'sales_order' and d.source = 'web' and d.created_at > now() - interval '12 hours')`);
  for (const r of rows) await tellOrders(Number(r.bid)).catch((e) => console.error("push", e instanceof Error ? e.message : e));
  const repairs = await (await getDb()).execute<{ bid: number }>(sql`select distinct business_id as bid from push_subscriptions where user_id is not null and repairs`);
  for (const r of repairs) await tellRepairs(Number(r.bid)).catch((e) => console.error("push", e instanceof Error ? e.message : e));
}

// ── Guests screen ──────────────────────────────────────────────────────────────────────────────────────────────────

export async function listGuests(session: Session, q: { q?: string; messages?: string; page: number; pageSize: number }) {
  const bid = session.business!.id, db = await getDb(), find = (q.q ?? "").trim().slice(0, 60), digits = find.replace(/\D/g, "");
  const on = sql<boolean>`exists (select 1 from push_subscriptions p where p.guest_device_id = guest_devices.id)`;
  const offers = sql<boolean>`(guest_devices.offers_at is not null and guest_devices.offers_stopped_at is null and ${on})`;
  const like = `%${find.replace(/[\\%_]/g, "\\$&")}%`;
  const where = and(eq(s.guestDevices.businessId, bid), q.messages === "on" ? on : q.messages === "offers" ? offers : undefined,
    find ? or(sql`${s.guestDevices.name} ilike ${like}`, digits.length > 2 ? sql`regexp_replace(${s.guestDevices.phone}, '\\D', '', 'g') like ${`%${digits}%`}` : undefined) : undefined);
  const [rows, [n]] = await Promise.all([
    db.select({ id: s.guestDevices.id, key: s.guestDevices.deviceKey, contactId: s.guestDevices.contactId, name: s.guestDevices.name, phone: s.guestDevices.phone, platform: s.guestDevices.platform, browser: s.guestDevices.browser, lastOrderAt: s.guestDevices.lastOrderAt, messages: on, offers })
      .from(s.guestDevices).where(where).orderBy(sql`${s.guestDevices.lastOrderAt} desc`, sql`${s.guestDevices.id} desc`).limit(q.pageSize).offset((q.page - 1) * q.pageSize),
    db.select({ n: sql<number>`count(*)::int` }).from(s.guestDevices).where(where),
  ]);
  const sums = rows.length ? await db.execute<{ key: string; orders: number; spent: string }>(sql`
    select meta->'online'->>'deviceId' as key, count(*)::int as orders, coalesce(sum(grand_total) filter (where status = 'invoiced'), 0)::text as spent
    from documents where business_id = ${bid} and type = 'sales_order' and source = 'web' and status <> 'cancelled' and meta->'online'->>'channel' = 'qr' and coalesce(meta->'online'->>'test', '') <> 'true'
      and meta->'online'->>'deviceId' in ${rows.map((r) => r.key)} group by 1`) : [];
  const by = new Map([...sums].map((x) => [x.key, x]));
  // the phone's own key stays here: whoever has it can order as that phone
  return { rows: rows.map(({ key, ...r }) => ({ ...r, orders: by.get(key)?.orders ?? 0, spent: by.get(key)?.spent ?? "0" })), total: Number(n?.n ?? 0), page: q.page, pageSize: q.pageSize };
}

/** Forget a guest's phone and stop its messages. Their orders, and the customer, stay. */
export async function deleteGuestTx(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const [g] = await tx.delete(s.guestDevices).where(and(eq(s.guestDevices.id, id), eq(s.guestDevices.businessId, bid))).returning({ id: s.guestDevices.id });
  if (!g) throw new AppError("This guest is already deleted.");
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "guest_device", entityId: id, action: "deleted", changes: {} });
}

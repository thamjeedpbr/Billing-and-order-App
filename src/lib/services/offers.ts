import "server-only";
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { getDb, schema as s } from "@/lib/db/client";
import { withBusiness } from "@/lib/db/tenant";
import { logEvent } from "@/lib/db/log";
import { atLocalDate } from "@/lib/dates";
import { AppError } from "@/lib/errors";
import { isDesktop } from "@/lib/runtime";
import type { Session } from "@/lib/auth/session";
import { localNow } from "@/lib/store/rules";
import { storeImageUrl, uploadStoreImage } from "@/lib/store/images";
import { OFFER_LIMITS, offerSeenSchema, type Audience, type OfferStatus } from "@/lib/qr-menu/offers";
import type { PushMessage } from "@/lib/qr-menu/push";
import { qrMenuSettings } from "@/lib/qr-menu/rules";
import { sendPush, type PushKeys } from "@/lib/web-push";
import { pushKeys, stopOffersTx } from "./push";
import { open } from "./qr-menu-public";
import type { Tx } from "./stock";

/**
 * docs/41 §8 — offers: a message to the guests who ticked "Also send me offers" and haven't stopped them. Nobody else is
 * ever chosen (`agreed`), nobody gets one offer twice (`offer_sends`, written before sending), and nobody gets two in a day.
 */
const bidOf = (session: Session) => session.business!.id;

/** The phones an offer may go to. `g` = guest_devices. */
const agreed = (bid: number, a: Audience) => sql`g.business_id = ${bid} and g.offers_at is not null and g.offers_stopped_at is null and exists (select 1 from push_subscriptions p where p.guest_device_id = g.id)
  ${a.who === "recent" ? sql`and g.last_order_at >= now() - ${a.days}::int * interval '1 day'` : a.who === "away" ? sql`and g.last_order_at < now() - ${a.days}::int * interval '1 day'` : sql``}`;
export const countAudience = async (session: Session, a: Audience, db?: Pick<Tx, "execute">) =>
  Number([...await (db ?? await getDb()).execute<{ n: number }>(sql`select count(*)::int as n from guest_devices g where ${agreed(bidOf(session), a)}`)][0]!.n);

export type OfferInput = { title: string; body: string; audience: Audience; /** "2027-01-02T12:00" on the shop's clock; null = now */ sendAt: string | null; file: File | null };
/** Kept, with the job that sends it; "now" is also started by the action at once (`sendOffer`). */
export async function newOfferTx(tx: Tx, session: Session, input: OfferInput): Promise<{ id: number; now: boolean }> {
  const b = session.business!, now = new Date(), at = input.sendAt ? atLocalDate(input.sendAt, b.timeZone) : now;
  if (!(await pushKeys())) throw new AppError("Messages to phones aren't set up on this server yet.");
  if (Number.isNaN(at.getTime())) throw new AppError("Pick a date and time", "sendAt");
  if (at.getTime() < now.getTime() - 60_000) throw new AppError("This time has passed", "sendAt");
  if (at.getTime() > now.getTime() + OFFER_LIMITS.ahead * 86_400_000) throw new AppError(`${OFFER_LIMITS.ahead} days ahead at most`, "sendAt");
  const [cur] = await tx.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, b.id));
  if (!qrMenuSettings(cur?.settings as Record<string, unknown> | null).shopToken) throw new AppError("Add products to the menu first: the offer opens it.");
  if (!input.sendAt && !(await countAudience(session, input.audience, tx))) throw new AppError("No guest who agreed to offers fits this choice", "audience");
  const imageKey = input.file ? await uploadStoreImage(b.id, "qrmenu", input.file) : null;
  const [c] = await tx.insert(s.pushCampaigns).values({ businessId: b.id, title: input.title, body: input.body, imageKey, audience: input.audience, sendAt: at, createdBy: session.user.id }).returning({ id: s.pushCampaigns.id });
  await tx.insert(s.jobs).values({ kind: "offer_send", class: "light", payload: { campaignId: c!.id }, businessId: b.id, priority: 6, runAfter: at, idempotencyKey: `offer_send:${c!.id}`, createdBy: session.user.id });
  await logEvent(tx, { businessId: b.id, userId: session.user.id, entity: "push_campaign", entityId: c!.id, action: "created", changes: { title: input.title, audience: input.audience, sendAt: at.toISOString() } });
  return { id: c!.id, now: !input.sendAt };
}

/** Before it starts; its job then finds nothing to do. */
export async function cancelOfferTx(tx: Tx, session: Session, id: number) {
  const [c] = await tx.update(s.pushCampaigns).set({ status: "cancelled", updatedAt: new Date() }).where(and(eq(s.pushCampaigns.id, id), eq(s.pushCampaigns.businessId, bidOf(session)), eq(s.pushCampaigns.status, "waiting"))).returning({ id: s.pushCampaigns.id });
  if (!c) throw new AppError("This offer has already started, or was cancelled.");
  await logEvent(tx, { businessId: bidOf(session), userId: session.user.id, entity: "push_campaign", entityId: id, action: "cancelled", changes: {} });
}

export async function listOffers(session: Session, q: { page: number; pageSize: number }) {
  const db = await getDb(), where = eq(s.pushCampaigns.businessId, bidOf(session)), c = s.pushCampaigns;
  const [rows, [n]] = await Promise.all([
    db.select({ id: c.id, title: c.title, body: c.body, imageKey: c.imageKey, audience: c.audience, sendAt: c.sendAt, status: c.status, sent: c.sent, failed: c.failed, held: c.held, opened: c.opened }).from(c).where(where).orderBy(desc(c.sendAt), desc(c.id)).limit(q.pageSize).offset((q.page - 1) * q.pageSize),
    db.select({ n: sql<number>`count(*)::int` }).from(c).where(where),
  ]);
  return { rows: rows.map(({ imageKey, status, ...r }) => ({ ...r, image: storeImageUrl(imageKey), status: status as OfferStatus,
    /** its counts are changing now */ going: status === "sending" || (status === "waiting" && r.sendAt.getTime() <= Date.now() && r.sendAt.getTime() > Date.now() - 600_000) })), total: Number(n?.n ?? 0), page: q.page, pageSize: q.pageSize };
}

// ── Sending ────────────────────────────────────────────────────────────────────────────────────────────────────────

const AT_ONCE = 10, PER_LOOK = 100;
/** Sends an offer that is due. true = finished (or nothing to do), false = time is up and some are left. Two at once share the work. */
export async function sendOffer(bid: number, id: number, budgetMs = 40_000): Promise<boolean> {
  if (isDesktop()) return true;
  return withBusiness(bid, async () => {
    const db = await getDb(), c = s.pushCampaigns, mine = and(eq(c.id, id), eq(c.businessId, bid));
    const [o] = await db.select().from(c).where(mine), [b] = await db.select().from(s.businesses).where(eq(s.businesses.id, bid));
    if (!o || !b || !["waiting", "sending"].includes(o.status) || o.sendAt.getTime() > Date.now() + 5000) return true;
    const end = async (status: OfferStatus) => { await db.update(c).set({ status, finishedAt: new Date(), updatedAt: new Date() }).where(and(mine, inArray(c.status, ["waiting", "sending"]))); return true; };
    if (!b.isActive || !b.enabledModules?.qr_menu) return end("cancelled");
    if (o.status === "waiting" && o.sendAt.getTime() < Date.now() - OFFER_LIMITS.lateMs) return end("missed");
    const k = await pushKeys(), menu = qrMenuSettings(b.settings as Record<string, unknown> | null);
    if (!k || !menu.shopToken) throw new Error("no push key, or no menu address");
    // cancelled in this very moment: nothing is sent
    if (!(await db.update(c).set({ status: "sending", updatedAt: new Date() }).where(and(mine, inArray(c.status, ["waiting", "sending"]))).returning({ id: c.id })).length) return true;
    const image = storeImageUrl(o.imageKey), message: PushMessage = { title: `${menu.shopName || b.name}: ${o.title}`, body: o.body, url: `/m/${menu.shopToken}`, tag: `offer-${id}`, ...(image ? { image } : {}) };
    const today = atLocalDate(`${localNow(b.timeZone).date}T00:00`, b.timeZone), stop = Date.now() + budgetMs;
    for (;;) {
      const next = [...await db.execute<{ id: number }>(sql`select g.id from guest_devices g where ${agreed(bid, o.audience)} and not exists (select 1 from offer_sends x where x.campaign_id = ${id} and x.guest_device_id = g.id) order by g.id limit ${PER_LOOK}`)];
      if (!next.length) return end("sent");
      for (let i = 0; i < next.length; i += AT_ONCE) {
        await Promise.all(next.slice(i, i + AT_ONCE).map((g) => sendOne(k, bid, id, Number(g.id), message, today)));
        await db.execute(sql`update push_campaigns c set sent = x.sent, failed = x.failed, held = x.held from (select count(*) filter (where result = 'sent')::int as sent, count(*) filter (where result in ('failed', 'gone'))::int as failed, count(*) filter (where result = 'held')::int as held from offer_sends where campaign_id = ${id}) x where c.id = ${id}`);
        if (Date.now() > stop) return false;
      }
    }
  });
}

async function sendOne(k: PushKeys, bid: number, campaignId: number, guest: number, message: PushMessage, today: Date) {
  const db = await getDb(), key = randomUUID(), g = s.guestDevices, x = s.offerSends;
  const took = await db.transaction(async (tx) => {
    const [row] = await tx.insert(x).values({ businessId: bid, campaignId, guestDeviceId: guest, key }).onConflictDoNothing().returning({ id: x.id });
    if (!row) return null;
    // asked again here: they may have stopped offers, or got another one, since the list was read
    const [free] = await tx.update(g).set({ lastOfferAt: new Date() }).where(and(eq(g.id, guest), sql`${g.offersAt} is not null`, isNull(g.offersStoppedAt), or(isNull(g.lastOfferAt), lt(g.lastOfferAt, today)))).returning({ id: g.id });
    if (free) return row.id;
    await tx.update(x).set({ result: "held" }).where(eq(x.id, row.id));
    return null;
  });
  if (!took) return;
  const subs = await db.select({ id: s.pushSubscriptions.id, endpoint: s.pushSubscriptions.endpoint, p256dh: s.pushSubscriptions.p256dh, auth: s.pushSubscriptions.auth }).from(s.pushSubscriptions).where(eq(s.pushSubscriptions.guestDeviceId, guest));
  const got = await Promise.all(subs.map((t) => sendPush(k, t, { ...message, offer: key }, 6 * 60 * 60, 1500, "normal"))), gone = subs.filter((_, i) => got[i] === "gone").map((t) => t.id);
  if (gone.length) await db.delete(s.pushSubscriptions).where(inArray(s.pushSubscriptions.id, gone));
  const result = got.includes("sent") ? "sent" : got.includes("failed") ? "failed" : "gone";
  await db.update(x).set({ result }).where(eq(x.id, took));
  if (result !== "sent") await db.update(g).set({ lastOfferAt: null }).where(eq(g.id, guest)); // it didn't arrive: today is still free
}

/** The job behind every offer (docs/12): sends one that was set for later, and finishes what a restart cut off. */
export async function offerSendJob(job: typeof s.jobs.$inferSelect): Promise<{ done: true; result?: unknown } | { done: false; progress: Record<string, unknown> }> {
  const raw = job as unknown as Record<string, unknown>, bid = Number(raw.businessId ?? raw.business_id), id = Number((job.payload as { campaignId?: number } | null)?.campaignId);
  if (!bid || !id) return { done: true, result: { skipped: "bad payload" } };
  return (await sendOffer(bid, id)) ? { done: true } : { done: false, progress: { at: new Date().toISOString() } };
}

/** From the message on the phone: opened, or "Stop offers". The key was sent to that phone only. */
export async function offerSeen(token: string, body: unknown): Promise<{ ok: boolean }> {
  const input = offerSeenSchema.safeParse(body);
  if (!input.success) return { ok: false };
  const r = await open(token, async (bid) => (await getDb()).transaction(async (tx) => {
    const x = s.offerSends, [row] = await tx.select({ id: x.id, guest: x.guestDeviceId, campaign: x.campaignId }).from(x).where(and(eq(x.key, input.data.key), eq(x.businessId, bid)));
    if (!row) return false;
    if (input.data.do === "stop") { if (row.guest) await stopOffersTx(tx, row.guest); return true; }
    const first = await tx.update(x).set({ openedAt: new Date() }).where(and(eq(x.id, row.id), isNull(x.openedAt))).returning({ id: x.id });
    if (first.length) await tx.update(s.pushCampaigns).set({ opened: sql`${s.pushCampaigns.opened} + 1` }).where(eq(s.pushCampaigns.id, row.campaign));
    return true;
  }));
  return { ok: r === true };
}

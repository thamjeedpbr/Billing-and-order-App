import { createECDH, randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { and, eq } from "drizzle-orm";
import { audienceSchema, audienceWords, OFFERS_TEXT, type Audience } from "../src/lib/qr-menu/offers";
import { DEFAULT_ORDER, qrOrderSettings } from "../src/lib/qr-menu/order";
import { pushService } from "../src/lib/web-push";

/** docs/41 §8 — offers: only to guests who agreed, once, one a day; stopping works; now or at a time. On a database of its own. */
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }), headers: async () => new Headers({ host: "erp.example.com" }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const browser = () => { const e = createECDH("prime256v1"); e.generateKeys(); return { endpoint: `https://fcm.googleapis.com/send/${b64u(randomBytes(12))}`, p256dh: b64u(e.getPublicKey()), auth: b64u(randomBytes(16)) }; };

describe("What staff fill in", () => {
  it("who it goes to", () => {
    expect([{ who: "all", days: 1 }, { who: "recent", days: 30 }, { who: "away", days: 1 }].map((a) => audienceWords(a as Audience))).toEqual(["Everyone who agreed", "Ordered in the last 30 days", "No order for 1 day"]);
    for (const days of ["0", "366", "", "1.5", "x"]) expect(audienceSchema.safeParse({ who: "recent", days }).success, days).toBe(false);
  });
  it("a shop that saved its settings before offers keeps them", () => {
    const old: Record<string, unknown> = { ...DEFAULT_ORDER, cash: false }; delete old.offers;
    expect(qrOrderSettings(old)).toEqual({ ...DEFAULT_ORDER, cash: false });
  });
});

const testUrl = process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL || "";
const dbUrl = (name: string) => { const u = new URL(testUrl); u.pathname = `/${name}`; return u.toString(); };

(testUrl ? describe : describe.skip)("Offers", () => {
  const name = `bo_qr_offers_${Date.now()}`;
  let admin: postgres.Sql, sql: postgres.Sql, s: typeof import("../src/lib/db/schema"), offers: typeof import("../src/lib/services/offers"), push: typeof import("../src/lib/services/push"), svc: typeof import("../src/lib/services/qr-menu"), queue: typeof import("../src/lib/jobs/queue");
  let db: Awaited<ReturnType<typeof import("../src/lib/db/client").getControlDb>>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the services read only these fields of a Session
  let me: any, other: any, token = "", theirs = "", n = 0;
  /** What the push service was given, by address. The messages are encrypted; tests/qr-menu-push.test.ts reads those. */
  let sent: string[] = [], answer: (to: string) => number = () => 201;
  const all: Audience = { who: "all", days: 1 };
  const guest = async (o: { agrees?: boolean; shop?: number; code?: string; ago?: number } = {}) => {
    const key = `device-0000-${String(++n).padStart(6, "0")}`, sub = browser(), bid = o.shop ?? me.business.id;
    const [g] = await db.insert(s.guestDevices).values({ businessId: bid, deviceKey: key, lastOrderAt: new Date(Date.now() - (o.ago ?? 0) * 86_400_000) }).returning();
    const r = await push.guestPush(o.code ?? token, { device: key, sub, ...(o.agrees === undefined ? {} : { offers: o.agrees }) });
    return { id: g!.id, key, to: sub.endpoint, sub, r, say: (v: object) => push.guestPush(o.code ?? token, { device: key, ...v }), row: async () => (await db.select().from(s.guestDevices).where(eq(s.guestDevices.id, g!.id)))[0]! };
  };
  const make = (over: object = {}, session = me) => db.transaction((t) => offers.newOfferTx(t, session, { title: "Biryani Friday", body: "20% off, 12 to 4", audience: all, sendAt: null, file: null, ...over }));
  const go = async (over: object = {}) => { const { id } = await make(over); expect(await offers.sendOffer(me.business.id, id)).toBe(true); return row(id); };
  const row = async (id: number) => (await db.select().from(s.pushCampaigns).where(eq(s.pushCampaigns.id, id)))[0]!;
  const nextDay = () => db.update(s.guestDevices).set({ lastOfferAt: new Date(Date.now() - 30 * 3_600_000) });
  const clock = (ms: number) => new Date(Date.now() + ms + 5.5 * 3_600_000).toISOString().slice(0, 16); // Kolkata

  beforeAll(async () => {
    process.env.DB_CRED_KEY = Buffer.from(randomBytes(32)).toString("base64");
    admin = postgres(testUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = process.env.DATABASE_DIRECT_URL = dbUrl(name);
    sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    await (await import("../src/lib/db/migrate")).migrateDatabase(sql);
    db = await (await import("../src/lib/db/client")).getControlDb();
    s = await import("../src/lib/db/schema"); svc = await import("../src/lib/services/qr-menu"); push = await import("../src/lib/services/push"); offers = await import("../src/lib/services/offers"); queue = await import("../src/lib/jobs/queue");
    const business = async (nm: string) => {
      const [b] = await db.insert(s.businesses).values({ name: nm, enabledModules: { qr_menu: true }, timeZone: "Asia/Kolkata" }).returning();
      const [u] = await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: b!.id, username: nm, firstName: nm }).returning();
      const [loc] = await db.insert(s.locations).values({ businessId: b!.id, name: "Main" } as typeof s.locations.$inferInsert).returning();
      const session = { user: { id: u!.id }, business: { ...b! }, permissions: new Set(["location.access_all"]), denied: new Set(), locationIds: [] };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
      await db.transaction((t) => svc.addTablesTx(t, session as any, { kind: "table", locationId: loc!.id, name: "Table", from: 1, to: 1 }));
      return { session, token: (await db.select({ token: s.tables_.qrToken }).from(s.tables_).where(eq(s.tables_.businessId, b!.id)))[0]!.token! };
    };
    const a = await business("Spice"), b = await business("Other");
    me = a.session; other = b.session; token = a.token; theirs = b.token;
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (u: string | URL, init?: RequestInit) => {
      if (!pushService(String(u))) return real(u, init);
      const status = answer(String(u)); if (status < 300) sent.push(String(u));
      return new Response(null, { status });
    });
  }, 180_000);
  afterEach(async () => { sent = []; answer = () => 201; await db.delete(s.pushCampaigns); await db.delete(s.guestDevices); await db.delete(s.jobs); });
  afterAll(async () => { vi.unstubAllGlobals(); await sql?.end(); await (db as unknown as { $client: postgres.Sql })?.$client.end(); await admin?.unsafe(`drop database if exists ${name} with (force)`); await admin?.end(); });

  it("goes only to guests of this shop who agreed, once each", async () => {
    const yes = await guest({ agrees: true }), quiet = await guest(), no = await guest({ agrees: false }), far = await guest({ agrees: true, shop: other.business.id, code: theirs });
    expect(yes.r).toEqual({ ok: true, offers: true }); expect(quiet.r).toEqual({ ok: true }); expect(no.r).toEqual({ ok: true }); expect(far.r.offers).toBe(true);
    expect(await yes.row()).toMatchObject({ offersText: OFFERS_TEXT, offersAt: expect.any(Date), offersStoppedAt: null }); expect((await quiet.row()).offersAt).toBeNull();
    const { id } = await make();
    await Promise.all([offers.sendOffer(me.business.id, id), offers.sendOffer(me.business.id, id), offers.sendOffer(me.business.id, id)]); await offers.sendOffer(me.business.id, id);
    expect(sent).toEqual([yes.to]); expect(await row(id)).toMatchObject({ status: "sent", sent: 1, failed: 0, held: 0, finishedAt: expect.any(Date) });
  });
  it("never again after Stop offers, Stop messages, or a tap on the message", async () => {
    const page = await guest({ agrees: true }), messages = await guest({ agrees: true }), tapped = await guest({ agrees: true }), stays = await guest({ agrees: true });
    await go(); expect(sent).toHaveLength(4); sent = []; await nextDay();
    expect(await page.say({ offers: false })).toEqual({ ok: true }); expect(await messages.say({ sub: null })).toEqual({ ok: true });
    const [x] = await db.select().from(s.offerSends).where(eq(s.offerSends.guestDeviceId, tapped.id));
    expect(await offers.offerSeen(theirs, { key: x!.key, do: "stop" })).toEqual({ ok: false }); expect((await tapped.row()).offersStoppedAt).toBeNull();
    expect(await offers.offerSeen(token, { key: x!.key, do: "stop" })).toEqual({ ok: true });
    await messages.say({ sub: messages.sub }); // messages on again is not a yes to offers
    await go(); expect(sent).toEqual([stays.to]);
    expect(await tapped.say({})).toEqual({ ok: true }); expect(await stays.say({})).toEqual({ ok: true, offers: true });
    // when they agreed stays on record, and a new yes counts
    expect((await page.row()).offersAt).toBeInstanceOf(Date); expect(await page.say({ offers: true })).toEqual({ ok: true, offers: true });
  });
  it("takes a yes only where offers are asked for, from a phone that gets messages", async () => {
    const g = await guest({ agrees: true }); await g.say({ sub: null }); expect(await g.say({ offers: true })).toEqual({ ok: true });
    const save = (over: object) => db.transaction((t) => svc.saveMenuSettingsTx(t, me, { shopName: "", tagline: "", install: true, order: { ...DEFAULT_ORDER, ...over } }));
    await save({ offers: false }); expect((await guest({ agrees: true })).r).toEqual({ ok: true }); await save({});
    expect(await push.guestPush(token, { device: "device-0000-nobody", offers: true })).toEqual({ ok: false });
  });
  it("one a day: the second waits for another day", async () => {
    const a = await guest({ agrees: true }); await go();
    expect(await go()).toMatchObject({ sent: 0, held: 1, status: "sent" }); expect(sent).toEqual([a.to]);
    await nextDay(); expect(await go()).toMatchObject({ sent: 1, held: 0 });
  });
  it("chooses by the last order", async () => {
    const now = await guest({ agrees: true, ago: 1 }), old = await guest({ agrees: true, ago: 40 });
    expect(await offers.countAudience(me, all)).toBe(2); expect(await offers.countAudience(me, { who: "recent", days: 30 })).toBe(1); expect(await offers.countAudience(other, all)).toBe(0);
    await go({ audience: { who: "away", days: 30 } }); expect(sent).toEqual([old.to]); sent = [];
    await go({ audience: { who: "recent", days: 30 } }); expect(sent).toEqual([now.to]);
    await expect(make({ audience: { who: "away", days: 90 } })).rejects.toThrow("No guest who agreed");
  });
  it("counts what couldn't be sent, and forgets a browser that is gone", async () => {
    const ok = await guest({ agrees: true }), gone = await guest({ agrees: true }), down = await guest({ agrees: true });
    answer = (to) => (to === gone.to ? 410 : to === down.to ? 400 + 13 : 201);
    expect(await go()).toMatchObject({ sent: 1, failed: 2, status: "sent" }); expect(sent).toEqual([ok.to]);
    expect(await db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.endpoint, gone.to))).toEqual([]);
    answer = () => 201; sent = []; await go(); expect(sent).toEqual([down.to]); // it had none today
  });
  it("sends at its time, from the job, unless cancelled or far too late", async () => {
    const g = await guest({ agrees: true });
    for (const [sendAt, why] of [[clock(-3_600_000), "passed"], [clock(61 * 86_400_000), "60 days"]] as const) await expect(make({ sendAt })).rejects.toThrow(why);
    const { id, now } = await make({ sendAt: clock(3_600_000) }); expect(now).toBe(false);
    const [job] = await db.select().from(s.jobs).where(eq(s.jobs.kind, "offer_send")); expect(Math.abs(job!.runAfter.getTime() - Date.now() - 3_600_000)).toBeLessThan(61_000);
    await queue.runLightJobs(); expect(await offers.sendOffer(me.business.id, id)).toBe(true); expect(sent).toEqual([]);
    const due = async (x: number, ago: number) => { await db.update(s.pushCampaigns).set({ sendAt: new Date(Date.now() - ago) }).where(eq(s.pushCampaigns.id, x)); await db.update(s.jobs).set({ runAfter: new Date(Date.now() - ago) }); await queue.runLightJobs(); };
    await due(id, 60_000); expect(sent).toEqual([g.to]); expect((await row(id)).status).toBe("sent"); await nextDay(); sent = [];
    const off = (await make({ sendAt: clock(3_600_000) })).id;
    await expect(db.transaction((t) => offers.cancelOfferTx(t, other, off))).rejects.toThrow("already started"); await db.transaction((t) => offers.cancelOfferTx(t, me, off));
    await due(off, 60_000); expect((await row(off)).status).toBe("cancelled"); await expect(db.transaction((t) => offers.cancelOfferTx(t, me, off))).rejects.toThrow("already started");
    const late = (await make({ sendAt: clock(3_600_000) })).id; await due(late, 7 * 3_600_000); expect((await row(late)).status).toBe("missed"); expect(sent).toEqual([]);
  });
  it("goes on where it stopped when time runs out", async () => {
    for (let i = 0; i < 12; i++) await guest({ agrees: true });
    const { id } = await make(); expect(await offers.sendOffer(me.business.id, id, -1)).toBe(false); expect(await row(id)).toMatchObject({ status: "sending", sent: 10 });
    expect(await offers.sendOffer(me.business.id, id)).toBe(true); expect(await row(id)).toMatchObject({ status: "sent", sent: 12 }); expect(new Set(sent).size).toBe(12);
  });
  it("counts an opened offer once, keeps the counts when a guest is deleted, and shows each shop its own", async () => {
    const g = await guest({ agrees: true }), { id } = await go(), [x] = await db.select().from(s.offerSends).where(eq(s.offerSends.campaignId, id));
    await offers.offerSeen(token, { key: x!.key, do: "open" }); await offers.offerSeen(token, { key: x!.key, do: "open" }); expect(await offers.offerSeen(token, { key: crypto.randomUUID(), do: "open" })).toEqual({ ok: false });
    expect((await push.listGuests(me, { messages: "offers", page: 1, pageSize: 30 })).rows.map((r) => [r.id, r.offers])).toEqual([[g.id, true]]);
    await db.transaction((t) => push.deleteGuestTx(t, me, g.id)); expect(await db.select().from(s.offerSends).where(and(eq(s.offerSends.campaignId, id)))).toMatchObject([{ guestDeviceId: null }]);
    expect((await offers.listOffers(me, { page: 1, pageSize: 30 })).rows).toMatchObject([{ title: "Biryani Friday", status: "sent", sent: 1, opened: 1, going: false }]); expect((await offers.listOffers(other, { page: 1, pageSize: 30 })).total).toBe(0);
  });
});

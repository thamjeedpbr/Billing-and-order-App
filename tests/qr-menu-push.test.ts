import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify, generateKeyPairSync } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { and, eq } from "drizzle-orm";
import { deviceOf, guestNews, guestWords, subscriptionSchema } from "../src/lib/qr-menu/push";
import { encryptPush, newPushKeys, pushAuth, pushKeysOk, pushService, sendPush } from "../src/lib/web-push";
import { DEFAULT_ORDER, type GuestOrder } from "../src/lib/qr-menu/order";

/** docs/41 §7, §8 — messages to phones: the encryption, the words, then who is told what on a database of its own. */
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }), headers: async () => new Headers({ host: "erp.example.com" }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

const raw = (s: string) => Buffer.from(s, "base64url");
const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
/** A browser: its address and keys, and reading what it is sent. */
function browser(host = "fcm.googleapis.com") {
  const e = createECDH("prime256v1"); e.generateKeys();
  const auth = randomBytes(16), sub = { endpoint: `https://${host}/send/${b64u(randomBytes(12))}`, p256dh: b64u(e.getPublicKey()), auth: b64u(auth) };
  const read = (b: Buffer) => {
    const salt = b.subarray(0, 16), theirs = b.subarray(21, 86), body = b.subarray(86);
    const hk = (ikm: Buffer, s: Buffer, info: Buffer, n: number) => Buffer.from(hkdfSync("sha256", ikm, s, info, n));
    const ikm = hk(e.computeSecret(theirs), auth, Buffer.concat([Buffer.from("WebPush: info\0"), e.getPublicKey(), theirs]), 32);
    const d = createDecipheriv("aes-128-gcm", hk(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16), hk(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
    d.setAuthTag(body.subarray(-16));
    return JSON.parse(Buffer.concat([d.update(body.subarray(0, -16)), d.final()]).subarray(0, -1).toString()) as { title: string; body: string; url: string; tag: string };
  };
  return { sub, read };
}

describe("Web Push", () => {
  it("encrypts as the standard's own example (RFC 8291 §5)", () => {
    const out = encryptPush({ p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" }, "When I grow up, I want to be a watermelon",
      { salt: raw("DGv6ra1nlYgDCS1FRnbzlw"), privateKey: raw("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw") });
    expect(b64u(out)).toBe("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
  });
  it("signs for the push service with the platform's key", () => {
    const k = newPushKeys(), [, t, pub] = /^vapid t=([^,]+), k=(.+)$/.exec(pushAuth(k, "https://fcm.googleapis.com/send/x", 1_000_000_000_000))!, [h, p, sig] = t!.split("."), pt = raw(k.publicKey);
    expect(pub).toBe(k.publicKey); expect(pt.length).toBe(65);
    expect(JSON.parse(raw(p!).toString())).toMatchObject({ aud: "https://fcm.googleapis.com", exp: 1_000_043_200 });
    const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: pt.subarray(1, 33).toString("base64url"), y: pt.subarray(33).toString("base64url") } });
    expect(verify("sha256", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" }, raw(sig!))).toBe(true);
  });
  it("calls only the browsers' own push services", async () => {
    for (const ok of ["https://fcm.googleapis.com/fcm/send/a", "https://updates.push.services.mozilla.com/wpush/v2/a", "https://web.push.apple.com/a", "https://wns2-pn1p.notify.windows.com/w/?token=a"]) expect(pushService(ok), ok).toBe(true);
    for (const bad of ["http://fcm.googleapis.com/a", "https://fcm.googleapis.com.evil.com/a", "https://evilpush.apple.com.co/a", "https://notpush.apple.com/a", "https://localhost/a", "https://169.254.169.254/a", "https://fcm.googleapis.com:8443/a", "https://u:p@fcm.googleapis.com/a", "nonsense"]) expect(pushService(bad), bad).toBe(false);
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    expect(await sendPush(newPushKeys(), { ...browser().sub, endpoint: "https://127.0.0.1/a" }, {}, 60)).toBe("gone"); expect(f).not.toHaveBeenCalled(); vi.unstubAllGlobals();
    expect(pushKeysOk(browser().sub)).toBe(true); expect(pushKeysOk({ ...browser().sub, p256dh: raw("ff".repeat(65)).toString("base64url") })).toBe(false);
    expect(subscriptionSchema.safeParse(browser().sub).success).toBe(true);
  });
  it("tries once more, and knows a browser that is gone", async () => {
    const answers = (...st: number[]) => { const f = vi.fn(); for (const x of st) f.mockResolvedValueOnce(new Response(null, { status: x })); vi.stubGlobal("fetch", f); return f; };
    const k = newPushKeys(), t = browser().sub, go = () => sendPush(k, t, { title: "x" }, 60, 1);
    answers(201); expect(await go()).toBe("sent");
    answers(500, 201); expect(await go()).toBe("sent");
    const twice = answers(500, 503, 201); expect(await go()).toBe("failed"); expect(twice).toHaveBeenCalledTimes(2);
    answers(410); expect(await go()).toBe("gone");
    vi.unstubAllGlobals();
  });
});

describe("What a guest is told", () => {
  const o = (stage: Parameters<typeof guestNews>[0]["stage"], over = {}) => ({ stage, byGuest: false, unpaid: false, returning: false, ...over });
  it("each thing once, in order, and only news", () => {
    expect(["paying", "waiting", "accepted", "ready", "done", "cancelled"].map((x) => guestNews(o(x as "ready"), []))).toEqual([null, null, "accepted", "ready", null, "cancelled"]);
    expect(guestNews(o("accepted"), ["accepted"])).toBeNull(); expect(guestNews(o("accepted"), ["ready"])).toBeNull(); expect(guestNews(o("ready"), ["accepted"])).toBe("ready");
    expect(guestNews(o("cancelled", { byGuest: true, returning: true }), [])).toBeNull();
    expect(guestNews(o("cancelled", { returning: true }), ["cancelled"])).toBe("refunded"); expect(guestNews(o("cancelled", { returning: true }), ["refunded"])).toBeNull();
  });
  it("in plain words", () => {
    const t = new Date("2026-12-31T12:20:00Z").getTime(), w = (n: Parameters<typeof guestWords>[0], over = {}) => guestWords(n, { number: "SO-7", unpaid: false, accepted: false, knew: false, readyAt: null, ...over }, t);
    expect(w("accepted", { readyAt: "2026-12-31T12:40:00Z" })).toBe("Order SO-7 is accepted. Ready in about 20 minutes."); expect(w("ready")).toBe("Order SO-7 is ready.");
    expect(w("cancelled")).toBe("Order SO-7 was not accepted. Please ask the staff."); expect(w("cancelled", { accepted: true })).toBe("Order SO-7 was cancelled by the shop. Please ask the staff.");
    expect(w("refunded")).toBe("Order SO-7 was not accepted. Your money is on its way back to you."); expect(w("refunded", { knew: true })).toBe("Order SO-7: your money is on its way back to you.");
    expect(w("cancelled", { unpaid: true })).toBe("Order SO-7 wasn't paid in time, so the shop didn't get it.");
  });
  it("names the device", () => {
    expect(deviceOf("Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36")).toEqual({ platform: "Android", browser: "Chrome" });
    expect(deviceOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1")).toEqual({ platform: "iPhone", browser: "Safari" });
    expect(deviceOf("Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36").browser).toBe("Samsung Internet");
    expect(deviceOf("")).toEqual({ platform: null, browser: null });
  });
});

const testUrl = process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL || "";
const dbUrl = (name: string) => { const u = new URL(testUrl); u.pathname = `/${name}`; return u.toString(); };

(testUrl ? describe : describe.skip)("Messages about orders", () => {
  const name = `bo_qr_push_${Date.now()}`;
  let admin: postgres.Sql, sql: postgres.Sql, s: typeof import("../src/lib/db/schema"), qr: typeof import("../src/lib/services/qr-order"), svc: typeof import("../src/lib/services/qr-menu"), flow: typeof import("../src/lib/services/order-flow"), push: typeof import("../src/lib/services/push");
  let db: Awaited<ReturnType<typeof import("../src/lib/db/client").getControlDb>>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the services read only these fields of a Session
  let me: any, other: any, roleId = 0;
  const id = { tea: 0, loc: 0, loc2: 0 }; let table = "", theirs = "", n = 0;
  const device = () => `device-0000-${String(++n).padStart(6, "0")}`;
  const place = async (d: string, over = {}): Promise<GuestOrder> => { const r = await qr.placeTableOrder(table, { lines: [{ id: id.tea, qty: 1, note: "", price: "180" }], name: "Asha", phone: "", payment: "later", key: `key-0000-0000-${String(++n).padStart(6, "0")}`, device: d, ...over }, "Mozilla/5.0 (Linux; Android 14) Chrome/140.0 Mobile Safari/537.36"); if (!r.ok) throw new Error(r.message); return r.order; };
  const doc = async (o: GuestOrder) => (await db.select().from(s.documents).where(eq(s.documents.publicId, o.id)))[0]!;
  const accept = async (o: GuestOrder) => { const d = await doc(o); await db.transaction((t) => flow.acceptOrderTx(t, me.business.id, d.id, { userId: me.user.id, readyMinutes: 20 })); };
  const set = async (o: GuestOrder, v: object) => { await db.update(s.documents).set({ ...v, updatedAt: new Date() }).where(eq(s.documents.publicId, o.id)); };
  const tell = () => push.tellOrders(me.business.id);
  const alerts = (v: object) => db.update(s.businesses).set({ settings: { ...settings, orderAlerts: v } }).where(eq(s.businesses.id, me.business.id));
  let settings: Record<string, unknown> = {};
  /** What each browser was sent, by address. */
  let sent: Array<{ to: string; body: Buffer }> = [], answer = 201;
  /** What Firebase was asked to send to the Android app. */
  type AppMessage = { token: string; data: Record<string, string>; android: object };
  let app: AppMessage[] = [], unregistered = false;
  const GOOGLE = { project_info: { project_id: "shop-app", project_number: "123" }, client: [{ client_info: { mobilesdk_app_id: "1:123:android:fff", android_client_info: { package_name: "com.other.app" } } }, { client_info: { mobilesdk_app_id: "1:123:android:abc", android_client_info: { package_name: "com.quikpair.billing" } }, api_key: [{ current_key: "k".repeat(39) }] }] };
  const got = (b: ReturnType<typeof browser>) => sent.filter((x) => x.to === b.sub.endpoint).map((x) => b.read(x.body));
  const staff = async (roles: { admin?: boolean; perms?: string[]; loc?: number; everywhere?: boolean }) => {
    const nm = `u${++n}`, [u] = await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: me.business.id, username: nm, firstName: nm }).returning();
    const [r] = await db.insert(s.roles).values({ businessId: me.business.id, name: nm, isSystem: !!roles.admin }).returning();
    await db.insert(s.userRoles).values({ userId: u!.id, roleId: r!.id });
    const perms = [...(roles.perms ?? []), ...(roles.everywhere ? ["location.access_all"] : [])];
    if (perms.length) await db.insert(s.rolePermissions).values(perms.map((permissionKey) => ({ roleId: r!.id, permissionKey })));
    if (roles.loc) await db.insert(s.userLocations).values({ userId: u!.id, locationId: roles.loc });
    const b = browser(), session = { ...me, user: { id: u!.id } };
    await db.transaction((t) => push.staffPushTx(t, session, b.sub));
    return { b, session, userId: u!.id, roleId: r!.id };
  };
  const noStaff = () => db.delete(s.pushSubscriptions).where(eq(s.pushSubscriptions.businessId, me.business.id));

  beforeAll(async () => {
    process.env.DB_CRED_KEY = Buffer.from(randomBytes(32)).toString("base64");
    admin = postgres(testUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = process.env.DATABASE_DIRECT_URL = dbUrl(name);
    sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    await (await import("../src/lib/db/migrate")).migrateDatabase(sql);
    db = await (await import("../src/lib/db/client")).getControlDb();
    // the sends of `notifyLocation` run by themselves; the tests call tellOrders and wait for it
    vi.doMock("@/lib/live", () => ({ notifyLocation: async () => {}, notifyOutsideOrder: async () => {} }));
    s = await import("../src/lib/db/schema"); svc = await import("../src/lib/services/qr-menu"); qr = await import("../src/lib/services/qr-order"); flow = await import("../src/lib/services/order-flow"); push = await import("../src/lib/services/push");
    for (const key of ["sales_order.confirm", "sales_order.view_all", "location.access_all"]) await db.insert(s.permissions).values({ key, module: key.split(".")[0]!, action: key.split(".").slice(1).join("."), label: key } as typeof s.permissions.$inferInsert).onConflictDoNothing();
    const business = async (nm: string) => {
      const [b] = await db.insert(s.businesses).values({ name: nm, enabledModules: { qr_menu: true }, timeZone: "Asia/Kolkata" }).returning();
      const [u] = await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: b!.id, username: nm, firstName: nm }).returning();
      const [unit] = await db.insert(s.units).values({ businessId: b!.id, name: "Plate", shortName: "pl" }).returning();
      const [loc, loc2] = await db.insert(s.locations).values([{ businessId: b!.id, name: "Main" }, { businessId: b!.id, name: "Second" }] as Array<typeof s.locations.$inferInsert>).returning();
      const session = { user: { id: u!.id }, business: { ...b! }, permissions: new Set(["location.access_all"]), denied: new Set(), locationIds: [] };
      const [p] = await db.insert(s.products).values({ businessId: b!.id, name: "Tea", sku: "Tea", unitId: unit!.id }).returning();
      const [v] = await db.insert(s.variations).values({ businessId: b!.id, productId: p!.id, name: "DEFAULT", sku: "Tea-0", sellPriceInc: "180" }).returning();
      await db.insert(s.qrMenuItems).values({ businessId: b!.id, productId: p!.id, isVisible: true });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
      await db.transaction((t) => svc.addTablesTx(t, session as any, { kind: "table", locationId: loc!.id, name: "Table", from: 1, to: 1 }));
      const [t] = await db.select({ token: s.tables_.qrToken }).from(s.tables_).where(eq(s.tables_.businessId, b!.id));
      return { session, tea: v!.id, loc: loc!.id, loc2: loc2!.id, token: t!.token! };
    };
    const a = await business("Spice"), b = await business("Other");
    me = a.session; other = b.session; table = a.token; theirs = b.token; Object.assign(id, { tea: a.tea, loc: a.loc, loc2: a.loc2 });
    settings = ((await db.select({ x: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, me.business.id)))[0]!.x ?? {}) as Record<string, unknown>;
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (u: string | URL, init?: RequestInit) => {
      if (String(u) === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "pass", expires_in: 3600 });
      if (String(u) === "https://fcm.googleapis.com/v1/projects/shop-app/messages:send") {
        if (unregistered) return Response.json({ error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }, { status: 404 });
        app.push((JSON.parse(String(init!.body)) as { message: AppMessage }).message); return Response.json({ name: "x" });
      }
      if (!pushService(String(u))) return real(u, init);
      if (answer < 300) sent.push({ to: String(u), body: Buffer.from(init!.body as Uint8Array) });
      return new Response(null, { status: answer });
    });
  }, 180_000);
  afterEach(async () => { sent = []; answer = 201; app = []; unregistered = false; await db.update(s.documents).set({ status: "cancelled", updatedAt: new Date(0) }).where(eq(s.documents.type, "sales_order")); await noStaff(); await alerts({}); });
  afterAll(async () => { vi.unstubAllGlobals(); await sql?.end(); await (db as unknown as { $client: postgres.Sql })?.$client.end(); await admin?.unsafe(`drop database if exists ${name} with (force)`); await admin?.end(); });

  it("makes one key for the platform and keeps it sealed", async () => {
    const [a, b] = await Promise.all([push.pushKeys(), push.pushKeys()]);
    expect(a!.publicKey).toBe(b!.publicKey);
    const rows = await db.select().from(s.platformSettings).where(eq(s.platformSettings.key, "web_push.keys"));
    expect(rows).toHaveLength(1); expect(rows[0]!.isSecret).toBe(true); expect(rows[0]!.value).not.toContain(a!.privateKey);
  });
  it("tells the guest accepted and ready, once each, without names or prices", async () => {
    const d = device(), b = browser(), o = await place(d);
    expect(await push.guestPush(table, { device: d, sub: b.sub })).toEqual({ ok: true });
    await tell(); expect(got(b)).toEqual([]);
    await accept(o); await Promise.all([tell(), tell(), tell()]);
    expect(got(b)).toEqual([{ title: "Spice", body: expect.stringMatching(/^Order \S+ is accepted\. Ready in about (20|19) minutes\.$/), url: `/m/${table}`, tag: expect.stringMatching(/^order-\d+$/) }]);
    await set(o, { status: "ready" }); await tell(); await tell();
    expect(got(b).map((x) => x.body)).toEqual([expect.any(String), expect.stringMatching(/ is ready\.$/)]);
    expect(JSON.stringify(got(b))).not.toMatch(/Asha|180/);
  });
  it("tells of a refusal, but not of the guest's own cancelling or of what they already see", async () => {
    const d = device(), b = browser(), no = await place(d), mine = await place(d);
    await push.guestPush(table, { device: d, sub: b.sub });
    await set(no, { status: "cancelled" }); await qr.cancelTableOrder(table, mine.id); await tell();
    expect(got(b).map((x) => x.body)).toEqual([expect.stringMatching(/ was not accepted\. Please ask the staff\.$/)]);
    // accepted before they switched messages on: it is on their screen
    const e = device(), b2 = browser(), seen = await place(e); await accept(seen);
    await push.guestPush(table, { device: e, sub: b2.sub }); await tell(); expect(got(b2)).toEqual([]);
    await set(seen, { status: "ready" }); await tell(); expect(got(b2)).toHaveLength(1);
  });
  it("doesn't bring old news", async () => {
    const d = device(), b = browser(), o = await place(d); await push.guestPush(table, { device: d, sub: b.sub });
    await accept(o); await db.update(s.documents).set({ updatedAt: new Date(Date.now() - 40 * 60_000), createdAt: new Date(Date.now() - 3 * 3_600_000) }).where(eq(s.documents.publicId, o.id));
    await tell(); expect(got(b)).toEqual([]);
  });
  it("tries again at the next look when it couldn't be sent, and forgets a browser that is gone", async () => {
    const d = device(), b = browser(), o = await place(d); await push.guestPush(table, { device: d, sub: b.sub }); await accept(o);
    answer = 503; await tell(); answer = 201; expect(got(b)).toEqual([]); await push.tellMissed(); expect(got(b)).toHaveLength(1);
    await set(o, { status: "ready" }); answer = 410; await tell(); expect(await db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.endpoint, b.sub.endpoint))).toEqual([]);
  }, 20_000);
  it("takes only phones that ordered here, and only real push services", async () => {
    const d = device(), b = browser(); await place(d);
    expect(await push.guestPush(table, { device: device(), sub: b.sub })).toEqual({ ok: false });
    expect(await push.guestPush(theirs, { device: d, sub: b.sub })).toEqual({ ok: false });
    expect(await push.guestPush(table, { device: d, sub: { ...b.sub, endpoint: "https://10.0.0.1/x" } })).toEqual({ ok: false });
    expect(await push.guestPush("nonsense", { device: d, sub: b.sub })).toEqual({ ok: false });
    // a new address replaces the old one; off removes it
    const c = browser(); await push.guestPush(table, { device: d, sub: b.sub }); await push.guestPush(table, { device: d, sub: c.sub });
    expect((await db.select().from(s.pushSubscriptions)).map((x) => x.endpoint)).toEqual([c.sub.endpoint]);
    await push.guestPush(table, { device: d, sub: null }); expect(await db.select().from(s.pushSubscriptions)).toEqual([]);
    await db.transaction((t) => svc.saveMenuSettingsTx(t, me, { shopName: "", tagline: "", install: true, order: { ...DEFAULT_ORDER, notify: false } }));
    expect(await push.guestPush(table, { device: d, sub: b.sub })).toEqual({ ok: false });
    await db.transaction((t) => svc.saveMenuSettingsTx(t, me, { shopName: "", tagline: "", install: true, order: DEFAULT_ORDER }));
  });
  it("tells staff who may accept, at their own locations, once", async () => {
    const see = "sales_order.view_all", yes = "sales_order.confirm";
    const cashier = await staff({ perms: [see, yes], loc: id.loc }), far = await staff({ perms: [see, yes], loc: id.loc2 }), looks = await staff({ perms: [see], loc: id.loc }), left = await staff({ perms: [see, yes], everywhere: true }), denied = await staff({ perms: [see, yes], everywhere: true });
    await db.update(s.users).set({ isActive: false }).where(eq(s.users.id, left.userId));
    await db.insert(s.userPermissionOverrides).values({ userId: denied.userId, permissionKey: yes, effect: "deny" });
    const o = await place(device()); await Promise.all([tell(), tell()]);
    expect(got(cashier.b)).toEqual([{ title: "New order", body: "Table 1 · Waiting for you to accept", url: `/sales/orders/${(await doc(o)).id}`, tag: expect.any(String) }]);
    for (const x of [far, looks, left, denied]) expect(got(x.b)).toEqual([]);
    // switched off for the shop, signed out everywhere, or off on this device
    await alerts({ enabled: false }); await place(device()); await tell(); expect(got(cashier.b)).toHaveLength(1); await alerts({});
    await db.update(s.users).set({ signedOutAt: new Date(Date.now() + 1000) }).where(eq(s.users.id, cashier.userId)); await tell(); expect(got(cashier.b)).toHaveLength(1);
    expect(await push.staffPushHere(cashier.session, cashier.b.sub.endpoint)).toBe(true); expect(await push.staffPushHere(far.session, cashier.b.sub.endpoint)).toBe(false);
    await push.staffPushOff(far.session, { endpoint: cashier.b.sub.endpoint }); expect(await push.staffPushHere(cashier.session, cashier.b.sub.endpoint)).toBe(true);
    await push.staffPushOff(cashier.session, { endpoint: cashier.b.sub.endpoint }); expect(await push.staffPushHere(cashier.session, cashier.b.sub.endpoint)).toBe(false);
  });
  it("waits for the money, and tells the owner only when nobody answers", async () => {
    const boss = await staff({ admin: true }), cook = await staff({ perms: ["sales_order.view_all"], loc: id.loc }); roleId = cook.roleId;
    await alerts({ roleIds: [roleId], ownerMinutes: 5 });
    const o = await place(device()), d = await doc(o);
    await set(o, { meta: { ...(d.meta as object), online: { ...(d.meta as { online: object }).online, payment: "online", paymentStatus: "pending" } } }); await tell(); expect(sent).toEqual([]);
    await set(o, { meta: { ...(d.meta as object), online: { ...(d.meta as { online: object }).online, payment: "online", paymentStatus: "paid" } } }); await tell(); expect(got(cook.b)).toHaveLength(1); expect(got(boss.b)).toEqual([]);
    await db.update(s.documents).set({ createdAt: new Date(Date.now() - 6 * 60_000) }).where(eq(s.documents.id, d.id)); await push.tellMissed();
    expect(got(boss.b).map((x) => x.body)).toEqual(["Table 1 · Waiting for 6 minutes"]); expect(got(cook.b)).toHaveLength(1);
  });
  it("rings the Android app through Firebase: the same order, once, and follows or forgets the tablet", async () => {
    const see = ["sales_order.view_all", "sales_order.confirm"], who = await staff({ perms: see, loc: id.loc }), other2 = await staff({ perms: see, loc: id.loc2 });
    await noStaff();
    const fcm = (x: string) => ({ endpoint: `fcm:${x.repeat(30)}`, p256dh: "", auth: "" }), a = fcm("a"), b = fcm("b");
    const keep = (session: typeof who.session, v: typeof a) => db.transaction((t) => push.staffPushTx(t, session, v));
    await keep(who.session, a);
    await expect(db.transaction((t) => push.staffPushTx(t, who.session, { ...a, endpoint: "https://10.0.0.1/x" }))).rejects.toThrow("can't get messages");
    expect(await push.guestPush(table, { device: device(), sub: a })).toEqual({ ok: false }); // staff only
    // not set up yet: nothing is sent, and the message isn't lost
    const o = await place(device()); await tell(); expect(app).toEqual([]); expect(await push.androidPush()).toBeNull();
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ type: "service_account", project_id: "shop-app", client_email: "a@shop-app.iam.gserviceaccount.com", private_key: privateKey });
    process.env.FIREBASE_APP = JSON.stringify(GOOGLE);
    try {
      expect(await push.androidPush()).toEqual({ projectId: "shop-app", senderId: "123", appId: "1:123:android:abc", apiKey: "k".repeat(39) });
      await Promise.all([tell(), tell()]); await tell();
      const url = `/sales/orders/${(await doc(o)).id}`;
      expect(app).toEqual([{ token: "a".repeat(30), data: { title: "New order", body: "Table 1 \u00b7 Waiting for you to accept", url, tag: expect.any(String) }, android: { priority: "HIGH", ttl: "900s" } }]);
      // a new address from Firebase: only the person's own moves
      const move = (session: typeof who.session, from: string, to: string) => db.transaction((t) => push.staffPushMoveTx(t, session, from, to));
      expect(await move(other2.session, a.endpoint, b.endpoint)).toBe(false); expect(await move(who.session, a.endpoint, b.endpoint)).toBe(true);
      await tell(); expect(app).toHaveLength(1); // the same tablet: not told twice
      await place(device()); await tell(); expect(app.at(-1)!.token).toBe("b".repeat(30));
      // the app was removed
      unregistered = true; await place(device()); await tell(); expect(await db.select().from(s.pushSubscriptions)).toEqual([]);
    } finally { delete process.env.FIREBASE_SERVICE_ACCOUNT; delete process.env.FIREBASE_APP; }
  });
  it("lists the guests of this shop, and forgets one", async () => {
    const d = device(), b = browser(), first = await place(d, { name: "Ravi", phone: "9876543210" }); await push.guestPush(table, { device: d, sub: b.sub });
    await set(first, { status: "invoiced" }); await place(d, { name: "", phone: "" });
    const find = async (q: object) => (await push.listGuests(me, { page: 1, pageSize: 30, ...q })).rows;
    const [g] = await find({ q: "ravi" });
    expect(g).toMatchObject({ name: "Ravi", phone: "+919876543210", platform: "Android", browser: "Chrome", orders: 2, messages: true, contactId: expect.any(Number) }); expect(Number(g!.spent)).toBe(180);
    expect(JSON.stringify(g)).not.toContain(d);
    expect((await find({ q: "98765 43210" })).map((x) => x.id)).toEqual([g!.id]); expect((await find({ messages: "on" })).map((x) => x.id)).toEqual([g!.id]); expect(await find({ q: "%" })).toEqual([]);
    expect((await push.listGuests(other, { page: 1, pageSize: 30 })).total).toBe(0);
    await expect(db.transaction((t) => push.deleteGuestTx(t, other, g!.id))).rejects.toThrow("already deleted");
    await db.transaction((t) => push.deleteGuestTx(t, me, g!.id));
    expect(await find({ q: "ravi" })).toEqual([]); expect(await db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.endpoint, b.sub.endpoint))).toEqual([]);
    expect((await db.select().from(s.documents).where(and(eq(s.documents.publicId, first.id))))).toHaveLength(1);
  });
});

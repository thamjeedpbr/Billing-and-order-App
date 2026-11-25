import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import postgres from "postgres";

/**
 * docs/27 §6 / §6a — the Store API's customers end to end through its route: the WhatsApp code (sent by a live key,
 * shown to a test key), limits, linking to the customer with that mobile or making a new one, test sign-ins kept
 * apart from real customers, the token, /me and addresses, and Meta's delivery webhook. A fresh database is made on the
 * test server and migrated; WhatsApp (fetch) is stubbed.
 */
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }),
  headers: async () => new Headers({ host: "erp.example.com" }),
}));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

const testUrl = process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL || "";
const run = testUrl ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(testUrl); u.pathname = `/${name}`; return u.toString(); };

type Handler = (req: Request, ctx: { params: Promise<{ path: string[] }> }) => Promise<Response>;

run("Store API v1 (customers)", () => {
  const name = `bo_storecust_${Date.now()}`;
  let admin: postgres.Sql, sql: postgres.Sql;
  let route: Record<"GET" | "POST" | "PATCH" | "DELETE", Handler>;
  let webhook: { GET: (r: Request) => Promise<Response>; POST: (r: Request) => Promise<Response> };
  let s: typeof import("../src/lib/db/schema");
  let db: Awaited<ReturnType<typeof import("../src/lib/db/client").getControlDb>>;
  let liveKey = "", testKey = "", bizId = 0, otherKey = "";
  let ip = 0;
  const ids = { known: 0, inactive: 0, staffAddr: 0 };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON of several shapes, checked by the assertions
  const call = async (method: "GET" | "POST" | "PATCH" | "DELETE", path: string, o: { key?: string; body?: unknown; token?: string; ip?: string } = {}): Promise<{ res: Response; body: any }> => {
    const headers: Record<string, string> = { "x-store-key": o.key ?? testKey, "x-real-ip": o.ip ?? `10.0.0.${++ip}` };
    if (o.token) headers.authorization = `Bearer ${o.token}`;
    if (o.body !== undefined) headers["content-type"] = "application/json";
    const req = new Request(`https://erp.example.com/api/store/v1${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
    const segs = new URL(req.url).pathname.replace("/api/store/v1/", "").split("/");
    const res = await route[method](req, { params: Promise.resolve({ path: segs }) });
    return { res, body: await res.json() };
  };
  /** sign in with a test key: code shown in the answer */
  const signIn = async (phone: string, nm?: string, key = testKey) => {
    const sent = await call("POST", "/auth/otp", { key, body: { phone } });
    expect(sent.res.status).toBe(200);
    const v = await call("POST", "/auth/verify", { key, body: { phone, code: sent.body.testCode, ...(nm ? { name: nm } : {}) } });
    return v;
  };

  beforeAll(async () => {
    admin = postgres(testUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    process.env.APP_URL = "";
    sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    const { migrateDatabase } = await import("../src/lib/db/migrate");
    await migrateDatabase(sql);
    db = await (await import("../src/lib/db/client")).getControlDb();
    s = await import("../src/lib/db/schema");
    const { newToken, sha256Hex } = await import("../src/lib/mcp/tokens");

    const [biz] = await db.insert(s.businesses).values({
      name: "Corner Bakes", enabledModules: { ecommerce: true }, timeZone: "Asia/Kolkata", currencyCode: "INR", currencySymbol: "₹",
      settings: { ecommerce: { live: true } },
    }).returning();
    bizId = biz!.id;
    const [other] = await db.insert(s.businesses).values({ name: "Other Shop", enabledModules: { ecommerce: true }, timeZone: "Asia/Kolkata", currencyCode: "INR", currencySymbol: "₹", settings: { ecommerce: { live: true } } }).returning();

    // a customer the shop already has (saved before 0037 with a digits-only number), with an address the shop typed
    const [known] = await db.insert(s.contacts).values({ businessId: bizId, kind: "customer", displayName: "Asha Menon", firstName: "Asha", lastName: "Menon", mobile: "9876543210", code: "CU0001" }).returning();
    ids.known = known!.id;
    const [addr] = await db.insert(s.contactAddresses).values({ contactId: known!.id, label: "Billing", line1: "12 MG Road", city: "Kochi", isDefaultBilling: true }).returning();
    ids.staffAddr = addr!.id;
    const [inactive] = await db.insert(s.contacts).values({ businessId: bizId, kind: "customer", displayName: "Gone", mobile: "+919000000001", isActive: false }).returning();
    ids.inactive = inactive!.id;
    // the walk-in shares nobody's number, but must never be linked
    await db.insert(s.contacts).values({ businessId: bizId, kind: "customer", displayName: "Walk-in", mobile: "+919111111111", isDefault: true });

    liveKey = newToken("bo_pk_live_");
    testKey = newToken("bo_pk_test_");
    otherKey = newToken("bo_pk_test_");
    await db.insert(s.storeApiKeys).values([
      { businessId: bizId, name: "App", channel: "android", mode: "live", keyPrefix: "bo_pk_live_x…", keyHash: await sha256Hex(liveKey) },
      { businessId: bizId, name: "Dev", channel: "website", mode: "test", keyPrefix: "bo_pk_test_x…", keyHash: await sha256Hex(testKey) },
      { businessId: other!.id, name: "Dev", channel: "website", mode: "test", keyPrefix: "bo_pk_test_y…", keyHash: await sha256Hex(otherKey) },
    ]);
    route = await import("../src/app/api/store/v1/[...path]/route") as unknown as typeof route;
    webhook = await import("../src/app/api/store/whatsapp/webhook/route");
  }, 120_000);

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of ["WHATSAPP_OTP_PHONE_NUMBER_ID", "WHATSAPP_OTP_TOKEN", "WHATSAPP_APP_SECRET"]) delete process.env[k];
  });

  afterAll(async () => {
    await sql?.end();
    await admin?.unsafe(`drop database if exists ${name} with (force)`);
    await admin?.end();
  });

  it("a test key shows the code instead of sending it; numbers are checked", async () => {
    expect((await call("POST", "/auth/otp", { body: { phone: "12" } })).body.error).toMatchObject({ code: "PHONE_INVALID", field: "phone" });
    expect((await call("POST", "/auth/otp", { body: "x" })).body.error.code).toBe("BAD_BODY");
    const { res, body } = await call("POST", "/auth/otp", { body: { phone: "98470 12345" } });
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ sent: false, channel: "whatsapp", codeLength: 6, expiresIn: 300, resendIn: 30, sentTo: "+91 ••••••2345" });
    expect(body.testCode).toMatch(/^\d{6}$/);
    // again straight away: wait 30 s
    expect((await call("POST", "/auth/otp", { body: { phone: "+91 9847012345" } })).body.error.code).toBe("OTP_TOO_SOON");
  });

  it("a new number: wrong code counts, then the name is asked for with the code still good", async () => {
    const phone = "9847099999";
    const sent = await call("POST", "/auth/otp", { body: { phone } });
    const wrong = sent.body.testCode === "000000" ? "111111" : "000000";
    const w = await call("POST", "/auth/verify", { body: { phone, code: wrong } });
    expect(w.body.error).toMatchObject({ code: "OTP_INVALID", field: "code" });
    expect(w.body.error.message).toContain("4 tries left");
    const n = await call("POST", "/auth/verify", { body: { phone, code: sent.body.testCode } });
    expect(n.res.status).toBe(422);
    expect(n.body.error).toMatchObject({ code: "NAME_REQUIRED", field: "name" });
    const ok = await call("POST", "/auth/verify", { body: { phone, code: sent.body.testCode, name: "  Ravi   Kumar " } });
    expect(ok.res.status).toBe(200);
    expect(ok.body).toMatchObject({ isNew: true, customer: { name: "Ravi Kumar", phone: "+919847099999", email: null } });
    expect(ok.body.token).toMatch(/^bo_ct_/);
    // one use only
    expect((await call("POST", "/auth/verify", { body: { phone, code: sent.body.testCode } })).body.error.code).toBe("OTP_EXPIRED");
    const [c] = await sql`select kind, ecom_test, ecom_linked_at is not null as linked, code from contacts where mobile = '+919847099999'`;
    expect(c).toMatchObject({ kind: "customer", ecom_test: true, linked: true, code: "CU0002" });
  });

  it("five wrong tries end the code", async () => {
    const phone = "9847088888";
    const sent = await call("POST", "/auth/otp", { body: { phone } });
    const wrong = sent.body.testCode === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await call("POST", "/auth/verify", { body: { phone, code: wrong } });
    expect((await call("POST", "/auth/verify", { body: { phone, code: sent.body.testCode, name: "X Y" } })).body.error.code).toBe("OTP_EXPIRED");
  });

  it("a test sign-in never reaches the real customer with that number", async () => {
    const v = await signIn("9876543210", "Dev Tester");
    expect(v.body.isNew).toBe(true);
    expect(v.body.customer.name).toBe("Dev Tester");
    const [k] = await sql`select ecom_linked_at from contacts where id = ${ids.known}`;
    expect(k!.ecom_linked_at).toBeNull();
  });

  it("a live key sends the code on WhatsApp and links the customer the shop already has", async () => {
    // not set up on the server: a clear refusal
    expect((await call("POST", "/auth/otp", { key: liveKey, body: { phone: "9876543210" } })).body.error.code).toBe("OTP_UNAVAILABLE");
    await sql`delete from ecom_otp_requests where mode = 'live'`;

    process.env.WHATSAPP_OTP_PHONE_NUMBER_ID = "PNID";
    process.env.WHATSAPP_OTP_TOKEN = "tok";
    const sentBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      sentBodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ messages: [{ id: "wamid.LIVE1" }] }), { status: 200 });
    }));
    const sent = await call("POST", "/auth/otp", { key: liveKey, body: { phone: "9876543210" } });
    expect(sent.res.status).toBe(200);
    expect(sent.body).toMatchObject({ sent: true });
    expect(sent.body.testCode).toBeUndefined();
    const msg = sentBodies[0] as { to: string; template: { name: string; components: Array<{ type: string; parameters: Array<{ text: string }> }> } };
    expect(msg.to).toBe("919876543210");
    expect(msg.template.name).toBe("verification_code");
    const code = msg.template.components[0]!.parameters[0]!.text;
    expect(msg.template.components[1]).toMatchObject({ type: "button", sub_type: "url", index: "0" });

    // a test key can't use a live code
    expect((await call("POST", "/auth/verify", { body: { phone: "9876543210", code } })).body.error.code).toBe("OTP_EXPIRED");
    const v = await call("POST", "/auth/verify", { key: liveKey, body: { phone: "9876543210", code } });
    expect(v.res.status).toBe(200);
    expect(v.body).toMatchObject({ isNew: false, customer: { name: "Asha Menon" } });
    const [k] = await sql`select ecom_linked_at is not null as linked, ecom_last_login_at is not null as seen from contacts where id = ${ids.known}`;
    expect(k).toMatchObject({ linked: true, seen: true });
    // a live token works only with live keys
    expect((await call("GET", "/me", { key: testKey, token: v.body.token })).body.error.code).toBe("SESSION_INVALID");
    expect((await call("GET", "/me", { key: liveKey, token: v.body.token })).body.name).toBe("Asha Menon");
    // another business's key never accepts it
    expect((await call("GET", "/me", { key: otherKey, token: v.body.token })).body.error.code).toBe("SESSION_INVALID");
  });

  it("a number WhatsApp can't reach is told, and not tried again for a while", async () => {
    process.env.WHATSAPP_OTP_PHONE_NUMBER_ID = "PNID";
    process.env.WHATSAPP_OTP_TOKEN = "tok";
    process.env.WHATSAPP_APP_SECRET = "app-secret";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ messages: [{ id: "wamid.NOWA" }] }), { status: 200 })));
    const phone = "9847077777";
    expect((await call("POST", "/auth/otp", { key: liveKey, body: { phone } })).res.status).toBe(200);

    const payload = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: "wamid.NOWA", status: "failed", errors: [{ code: 131026, title: "Message undeliverable" }] }] } }] }] });
    const sign = async (secret: string) => {
      const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      return "sha256=" + Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload))), (x) => x.toString(16).padStart(2, "0")).join("");
    };
    const hook = (sig: string) => webhook.POST(new Request("https://erp.example.com/api/store/whatsapp/webhook", { method: "POST", headers: { "x-hub-signature-256": sig }, body: payload }));
    expect((await hook(await sign("wrong"))).status).toBe(403);
    expect((await hook(await sign("app-secret"))).status).toBe(200);

    expect((await call("POST", "/auth/verify", { key: liveKey, body: { phone, code: "123456" } })).body.error.code).toBe("NOT_ON_WHATSAPP");
    await sql`update ecom_otp_requests set created_at = now() - interval '1 minute' where wa_message_id = 'wamid.NOWA'`;
    expect((await call("POST", "/auth/otp", { key: liveKey, body: { phone } })).body.error.code).toBe("NOT_ON_WHATSAPP");
  });

  it("Meta's subscription check needs the verify token", async () => {
    process.env.WHATSAPP_VERIFY_TOKEN = "vt";
    const ok = await webhook.GET(new Request("https://erp.example.com/api/store/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=42"));
    expect(await ok.text()).toBe("42");
    expect((await webhook.GET(new Request("https://erp.example.com/api/store/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=no&hub.challenge=42"))).status).toBe(403);
    delete process.env.WHATSAPP_VERIFY_TOKEN;
  });

  it("limits: three codes a number in 15 minutes", async () => {
    const phone = "9847066666";
    for (let i = 0; i < 3; i++) {
      expect((await call("POST", "/auth/otp", { body: { phone } })).res.status).toBe(200);
      await sql`update ecom_otp_requests set created_at = created_at - interval '40 seconds' where business_id = ${bizId}`;
    }
    expect((await call("POST", "/auth/otp", { body: { phone } })).body.error.code).toBe("OTP_LIMIT");
    // and ten from one connection in an hour
    for (let i = 0; i < 10; i++) await call("POST", "/auth/otp", { body: { phone: `98470500${String(i).padStart(2, "0")}` }, ip: "192.0.2.9" });
    expect((await call("POST", "/auth/otp", { body: { phone: "9847050099" }, ip: "192.0.2.9" })).body.error.code).toBe("OTP_LIMIT");
  });

  it("a customer the shop switched off can't sign in; the walk-in is never linked", async () => {
    await sql`update contacts set ecom_test = true where id = ${ids.inactive}`; // a test key reaches only test customers
    const sent = await call("POST", "/auth/otp", { body: { phone: "9000000001" } });
    expect((await call("POST", "/auth/verify", { body: { phone: "9000000001", code: sent.body.testCode } })).body.error.code).toBe("CUSTOMER_BLOCKED");
    await sql`update contacts set ecom_test = true where is_default`;
    const w = await signIn("9111111111", "Someone");
    expect(w.body.isNew).toBe(true);
  });

  it("profile and addresses; the shop's own address is read-only", async () => {
    // so the test key signs in as Asha (her shop address included): mark her test, and drop the earlier test customer on her number
    await sql`delete from contacts where display_name = 'Dev Tester'`;
    await sql`update contacts set ecom_test = true where id = ${ids.known}`;
    const v = await signIn("9876543210");
    const token = v.body.token as string;
    expect(v.body.customer.name).toBe("Asha Menon");

    expect((await call("GET", "/me")).body.error.code).toBe("SIGN_IN_REQUIRED");
    expect((await call("GET", "/me", { token: "bo_ct_nope" })).body.error.code).toBe("SESSION_INVALID");
    expect((await call("PATCH", "/me", { token, body: { email: "not-an-email" } })).body.error).toMatchObject({ code: "BAD_FIELD", field: "email" });
    const p = await call("PATCH", "/me", { token, body: { name: "Asha M", email: "Asha@Example.com" } });
    expect(p.body).toMatchObject({ name: "Asha M", email: "asha@example.com" });

    let list = (await call("GET", "/me/addresses", { token })).body.items;
    // docs/27 §7b: the shop's address is the default (its default shipping address, else its default billing one)
    expect(list).toEqual([expect.objectContaining({ id: ids.staffAddr, fromShop: true, isDefault: true, line1: "12 MG Road" })]);
    expect((await call("PATCH", `/me/addresses/${ids.staffAddr}`, { token, body: { line1: "x" } })).body.error.code).toBe("ADDRESS_LOCKED");

    expect((await call("POST", "/me/addresses", { token, body: { line2: "no line 1" } })).body.error).toMatchObject({ code: "BAD_FIELD", field: "line1" });
    expect((await call("POST", "/me/addresses", { token, body: { line1: "A", latitude: 10 } })).body.error.code).toBe("BAD_FIELD");
    const home = (await call("POST", "/me/addresses", { token, body: { line1: "Flat 4B, Sea View", city: "Kochi", zipCode: "682001", latitude: 9.9312, longitude: 76.2673 } })).body;
    // the shop's default stays the default; the customer's own default is kept for when the shop has none
    expect(home).toMatchObject({ label: "Home", isDefault: false, fromShop: false, latitude: 9.9312, longitude: 76.2673 });
    const work = (await call("POST", "/me/addresses", { token, body: { label: "Work", line1: "Infopark", isDefault: true } })).body;
    expect(work.isDefault).toBe(false);
    list = (await call("GET", "/me/addresses", { token })).body.items;
    expect(list.map((a: { label: string; isDefault: boolean }) => [a.label, a.isDefault])).toEqual([["Billing", true], ["Work", false], ["Home", false]]);
    await sql`update contact_addresses set is_default_billing = false where id = ${ids.staffAddr}`;
    list = (await call("GET", "/me/addresses", { token })).body.items;
    expect(list.map((a: { label: string; isDefault: boolean }) => [a.label, a.isDefault])).toEqual([["Work", true], ["Billing", false], ["Home", false]]);

    const moved = (await call("PATCH", `/me/addresses/${home.id}`, { token, body: { landmark: "Near the church", latitude: null, longitude: null } })).body;
    expect(moved).toMatchObject({ landmark: "Near the church", latitude: null, line1: "Flat 4B, Sea View" });
    expect((await call("DELETE", `/me/addresses/${work.id}`, { token })).body).toEqual({ deleted: true });
    list = (await call("GET", "/me/addresses", { token })).body.items;
    expect(list.find((a: { id: number }) => a.id === home.id).isDefault).toBe(true);
    // someone else's address id is simply not found
    expect((await call("DELETE", `/me/addresses/${ids.staffAddr + 999}`, { token })).res.status).toBe(404);

    expect((await call("POST", "/auth/logout", { token })).body).toEqual({ signedOut: true });
    expect((await call("GET", "/me", { token })).body.error.code).toBe("SESSION_INVALID");
  });

  it("the daily clean-up drops old codes and long signed-out sessions", async () => {
    await sql`update ecom_otp_requests set created_at = now() - interval '8 days'`;
    await sql`update ecom_customer_sessions set revoked_at = now() - interval '31 days' where revoked_at is not null`;
    const { pruneStore } = await import("../src/lib/store/prune");
    const { withBusiness } = await import("../src/lib/db/tenant");
    const r = await withBusiness(null, () => pruneStore());
    expect(r.codes).toBeGreaterThan(0);
    expect(r.sessions).toBeGreaterThan(0);
    const [left] = await sql`select count(*)::int as n from ecom_otp_requests`;
    expect(left!.n).toBe(0);
  });
});

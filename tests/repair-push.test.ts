import { createECDH, randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { and, eq, sql as q } from "drizzle-orm";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import { repairWords, type RepairNews } from "../src/lib/repair-push";

/** modules/repair.md §Phone alerts — who hears that a job is theirs or ready, once each, on a database of its own. */
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }), headers: async () => new Headers({ host: "erp.example.com" }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

describe("the words", () => {
  const j = (v: Partial<RepairNews> = {}): RepairNews => ({ kind: "given", id: 7, jobNo: "RJ-7", brand: "Samsung", model: "A52", problems: ["Display", "Battery"], priority: "urgent", warranty: false, resolved: null, ...v });
  it("one job, many jobs, ready, not fixed", () => {
    expect(repairWords("given", [j()])).toEqual({ title: "Repair job for you", body: "RJ-7 · Samsung A52 · Display, Battery · Urgent", url: "/repairs/7", tag: "repair-7", kind: "repair" });
    expect(repairWords("given", [j({ brand: null, model: null, problems: [], priority: "normal", warranty: true })]).body).toBe("RJ-7 · Warranty");
    expect(repairWords("ready", [j()])).toMatchObject({ title: "Repair is ready", body: "RJ-7 · Samsung A52" });
    expect(repairWords("ready", [j({ resolved: false })]).body).toBe("RJ-7 · Samsung A52 · Not fixed");
    expect(repairWords("given", [1, 2, 3, 4, 5, 6].map((i) => j({ id: i, jobNo: `RJ-${i}` })))).toMatchObject({ title: "6 repair jobs for you", body: "RJ-1, RJ-2, RJ-3, RJ-4, RJ-5 and 1 more", url: "/repairs" });
  });
});

const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const testUrl = process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL || "";
const dbUrl = (name: string) => { const u = new URL(testUrl); u.pathname = `/${name}`; return u.toString(); };

(testUrl ? describe : describe.skip)("Repair messages", () => {
  const name = `bo_repair_push_${Date.now()}`;
  let admin: postgres.Sql, sql: postgres.Sql, s: typeof import("../src/lib/db/schema"), push: typeof import("../src/lib/services/push"), R: typeof import("../src/lib/services/repair");
  let db: Awaited<ReturnType<typeof import("../src/lib/db/client").getControlDb>>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the services read only these fields of a Session
  type S = any;
  let boss: S, tech: S, tech2: S, front: S, bid = 0, loc = 0, loc2 = 0, customer = 0, n = 0;
  let sent: string[] = [], app: Array<{ token: string; data: Record<string, string> }> = [], answer = 200;
  const addr = (u: S) => `fcm:${String(u.user.id).padStart(24, "x")}`;
  /** What this person's device was sent: title and text. */
  const got = (u: S) => app.filter((m) => `fcm:${m.token}` === addr(u)).map((m) => `${m.data.title}: ${m.data.body}`);
  const on = (u: S, kind: "orders" | "repairs" = "repairs") => db.transaction((t) => push.staffPushTx(t, u, { endpoint: addr(u), p256dh: "", auth: "" }, kind));
  const tell = () => push.tellRepairs(bid);
  const jobs = async (by: S, technicianId: number | null, count = 1) => (await db.transaction((t) => R.createJobs(t, by, R.createJobsSchema.parse({
    contactId: customer, locationId: loc, technicianId, devices: Array.from({ length: count }, () => ({ brand: "Samsung", model: `A${++n}`, problems: ["Display"] })) })))).ids;
  const give = (by: S, jobId: number, to: S | null) => db.transaction((t) => R.assignTechnician(t, by, { jobId, technicianId: to?.user.id ?? null }));
  const move = (by: S, jobId: number, to: "ready" | "in_progress" | "received", more = {}) => db.transaction((t) => R.changeStatus(t, by, { jobId, to, ...more }));

  beforeAll(async () => {
    process.env.DB_CRED_KEY = Buffer.from(randomBytes(32)).toString("base64");
    admin = postgres(testUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = process.env.DATABASE_DIRECT_URL = dbUrl(name);
    sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    await (await import("../src/lib/db/migrate")).migrateDatabase(sql);
    db = await (await import("../src/lib/db/client")).getControlDb();
    vi.doMock("@/lib/live", () => ({ notifyLocation: async () => {}, notifyOutsideOrder: async () => {}, notifyScreens: async () => {} }));
    const { generateKeyPairSync } = await import("node:crypto");
    s = await import("../src/lib/db/schema"); push = await import("../src/lib/services/push"); R = await import("../src/lib/services/repair");
    await db.insert(s.permissions).values(PERMISSIONS.map((p) => ({ key: p.key, module: p.key.split(".")[0]!, action: p.key.split(".").slice(1).join("."), label: p.key })) as never).onConflictDoNothing();
    const [b] = await db.insert(s.businesses).values({ name: "Fix It", enabledModules: { repair: true }, timeZone: "Asia/Kolkata" }).returning();
    bid = b!.id;
    const ls = await db.insert(s.locations).values([{ businessId: bid, name: "Main" }, { businessId: bid, name: "Second" }] as never).returning(); loc = ls[0]!.id; loc2 = ls[1]!.id;
    customer = (await db.insert(s.contacts).values({ businessId: bid, kind: "customer", displayName: "Asha Secret", mobile: "9000000001" } as never).returning())[0]!.id;
    const person = async (nm: string, perms: string[]) => {
      const [u] = await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: bid, username: nm, firstName: nm }).returning();
      const [r] = await db.insert(s.roles).values({ businessId: bid, name: nm }).returning();
      await db.insert(s.userRoles).values({ userId: u!.id, roleId: r!.id });
      await db.insert(s.rolePermissions).values(perms.map((permissionKey) => ({ roleId: r!.id, permissionKey })));
      await db.insert(s.userLocations).values({ userId: u!.id, locationId: loc });
      return { user: { ...u!, defaultLocationId: loc }, business: b, permissions: new Set(perms), denied: new Set(), locationIds: [loc] };
    };
    const work = ["repair.view_assigned_only", "repair.change_status"];
    boss = await person("Boss", ["repair.view_all", "repair.create", "repair.assign_technician", "repair.change_status", "repair.update"]);
    tech = await person("Tech", work); tech2 = await person("Tech2", work);
    front = await person("Front", ["repair.view_own", "repair.create", "repair.assign_technician"]);
    const key = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey;
    const { seal } = await import("../src/lib/db/secret-box");
    await db.insert(s.platformSettings).values({ key: "firebase.service_account", value: await seal(JSON.stringify({ type: "service_account", project_id: "shop-app", client_email: "a@b.c", private_key: key })), isSecret: true });
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (u: string | URL, init?: RequestInit) => {
      if (String(u) === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "pass", expires_in: 3600 });
      if (String(u).startsWith("https://fcm.googleapis.com/v1/")) {
        if (answer !== 200) return Response.json({ error: { message: "no" } }, { status: answer });
        app.push((JSON.parse(String(init!.body)) as { message: (typeof app)[number] }).message); return Response.json({ name: "x" });
      }
      if (String(u).startsWith("https://fcm.googleapis.com/send/")) { sent.push(String(u)); return new Response(null, { status: 201 }); }
      return real(u, init);
    });
  }, 180_000);
  afterEach(async () => { sent = []; app = []; answer = 200; await db.delete(s.pushSubscriptions); await db.update(s.repairJobs).set({ status: "cancelled" }); });
  afterAll(async () => { vi.unstubAllGlobals(); await sql?.end(); await (db as unknown as { $client: postgres.Sql })?.$client.end(); await admin?.unsafe(`drop database if exists ${name} with (force)`); await admin?.end(); });

  it("tells the technician of a new job and of one given later, once, without the customer's name", async () => {
    for (const u of [boss, tech, tech2, front]) await on(u);
    const [a] = await jobs(boss, tech.user.id); await Promise.all([tell(), tell(), tell()]);
    expect(got(tech)).toEqual([expect.stringMatching(/^Repair job for you: \S+ · Samsung A\d+ · Display$/)]);
    expect(app[0]!.data).toMatchObject({ url: `/repairs/${a}`, kind: "repair" });
    await give(boss, a!, tech2); await tell(); await tell();
    expect([got(tech).length, got(tech2).length, got(boss).length, got(front).length]).toEqual([1, 1, 0, 0]);
    await give(boss, a!, tech); await tell(); expect(got(tech)).toHaveLength(2); // given back: news again
    expect(JSON.stringify(app)).not.toMatch(/Asha|9000000001/);
  });
  it("tells when the technician is changed on the edit screen, and the history says who", async () => {
    await on(tech); const [a] = await jobs(boss, null); await tell(); expect(got(tech)).toEqual([]);
    await db.transaction((t) => R.updateJob(t, boss, R.updateJobSchema.parse({ jobId: a, technicianId: tech.user.id, notes: "hurry" }))); await tell();
    expect(got(tech)).toHaveLength(1);
    const notes = (await db.select({ n: s.repairStatusEvents.note }).from(s.repairStatusEvents).where(eq(s.repairStatusEvents.jobId, a!))).map((x) => x.n);
    expect(notes).toEqual(expect.arrayContaining(["Details edited: comment", "Technician: Tech"]));
  });
  it("one message for a batch", async () => {
    await on(tech); await jobs(boss, tech.user.id, 3); await tell();
    expect(got(tech)).toEqual([expect.stringMatching(/^3 repair jobs for you: /)]);
  });
  it("says ready to who took it in and its technician, not to who did it", async () => {
    for (const u of [boss, tech, tech2, front]) await on(u);
    const [a] = await jobs(front, tech.user.id); await tell(); app = [];
    await move(tech, a!, "ready", { resolved: false }); await tell(); await tell();
    expect(got(front)).toEqual([expect.stringMatching(/^Repair is ready: .* · Not fixed$/)]);
    expect([got(tech), got(boss), got(tech2)]).toEqual([[], [], []]);
    await move(tech, a!, "in_progress"); await tell(); expect(got(front)).toHaveLength(1);
    await move(boss, a!, "ready"); await tell(); expect([got(front).length, got(tech).length]).toEqual([2, 1]);
  });
  it("keeps quiet about one's own doing, old news, and what was there before switching on", async () => {
    await on(tech); await db.transaction((t) => R.createJobs(t, { ...tech, permissions: new Set([...tech.permissions, "repair.create"]) }, R.createJobsSchema.parse({ contactId: customer, locationId: loc, devices: [{ model: "Own" }] })));
    await tell(); expect(app).toEqual([]);
    const [old] = await jobs(boss, tech.user.id); await db.update(s.repairStatusEvents).set({ at: q`now() - interval '13 hours'` }).where(eq(s.repairStatusEvents.jobId, old!)); await tell(); expect(app).toEqual([]);
    await jobs(boss, tech2.user.id); await on(tech2); await tell(); expect(app).toEqual([]);
  });
  it("only jobs they may open, at their own branch, while they work here", async () => {
    await on(tech); const [a, b] = await jobs(boss, tech.user.id, 2);
    await db.update(s.repairJobs).set({ locationId: loc2 }).where(eq(s.repairJobs.id, a!)); await tell(); expect(got(tech)).toEqual([expect.stringMatching(/^Repair job for you/)]);
    app = []; await db.delete(s.repairPushes); await db.update(s.users).set({ isActive: false }).where(eq(s.users.id, tech.user.id)); await tell(); expect(app).toEqual([]);
    await db.update(s.users).set({ isActive: true }).where(eq(s.users.id, tech.user.id));
    const gone = and(eq(s.userPermissionOverrides.userId, tech.user.id), eq(s.userPermissionOverrides.permissionKey, "repair.view_assigned_only"));
    await db.insert(s.userPermissionOverrides).values({ userId: tech.user.id, permissionKey: "repair.view_assigned_only", effect: "deny" } as never); await tell(); expect(app).toEqual([]);
    await db.delete(s.userPermissionOverrides).where(gone);
    await db.update(s.businesses).set({ enabledModules: { repair: false } }); await tell(); expect(app).toEqual([]);
    await db.update(s.businesses).set({ enabledModules: { repair: true } }); await tell(); expect(got(tech)).toHaveLength(1); expect(b).toBeTruthy();
  });
  it("tries again at the 5-minute look when it couldn't be sent", async () => {
    await on(tech); await jobs(boss, tech.user.id); answer = 400; await tell(); expect(app).toEqual([]);
    answer = 200; await push.tellMissed(); expect(got(tech)).toHaveLength(1);
  });
  it("orders and repair jobs are switched on and off apart on one device", async () => {
    const e = addr(tech), here = async () => [await push.staffPushHere(tech, e, "orders"), await push.staffPushHere(tech, e, "repairs")];
    await on(tech, "orders"); expect(await here()).toEqual([true, false]);
    await jobs(boss, tech.user.id); await tell(); expect(app).toEqual([]);
    await on(tech, "repairs"); expect(await here()).toEqual([true, true]);
    expect(await push.staffPushLess(tech, e, "orders")).toEqual({ left: true }); expect(await here()).toEqual([false, true]);
    await on(tech, "orders"); expect(await push.staffPushLess(tech, e, "repairs")).toEqual({ left: true });
    expect(await push.staffPushLess(tech, e, "orders")).toEqual({ left: false }); expect(await db.select().from(s.pushSubscriptions)).toEqual([]);
    // the tablet goes to somebody else: only what they switch on
    await on(tech, "orders"); await db.transaction((t) => push.staffPushTx(t, tech2, { endpoint: e, p256dh: "", auth: "" }, "repairs"));
    expect(await here()).toEqual([false, false]); expect(await db.select({ u: s.pushSubscriptions.userId, o: s.pushSubscriptions.orders, r: s.pushSubscriptions.repairs }).from(s.pushSubscriptions)).toEqual([{ u: tech2.user.id, o: false, r: true }]);
  });
  it("reaches a browser too", async () => {
    const k = createECDH("prime256v1"); k.generateKeys();
    await db.transaction((t) => push.staffPushTx(t, tech, { endpoint: "https://fcm.googleapis.com/send/abc", p256dh: b64u(k.getPublicKey()), auth: b64u(randomBytes(16)) }, "repairs"));
    await jobs(boss, tech.user.id); await tell(); expect(sent).toEqual(["https://fcm.googleapis.com/send/abc"]);
  });
});

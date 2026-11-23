import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";

/**
 * The separate log database (docs/29, L1): a control database, two businesses with their own main databases, a log
 * database for business A and one for the platform. Checks where a log line lands (log database, outbox, main
 * database), that a failed save or savepoint logs nothing, that an unreachable log database loses nothing (outbox →
 * mover, safe to repeat), that month partitions appear by themselves, and that a log database can't be shared.
 * Every database is created and dropped here.
 */
// the Super admin feed checks for a super admin; here the test is one
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), requireSuperAdmin: async () => ({ user: { id: null } }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<typeof import("next/cache")>()), revalidatePath: () => {} }));
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("log database", () => {
  it("writes after commit to the right database, waits when it can't, and keeps owners apart", async () => {
    const stamp = Date.now();
    const names = { ctl: `lg_ctl_${stamp}`, a: `lg_a_${stamp}`, la: `lg_la_${stamp}`, b: `lg_b_${stamp}`, lp: `lg_lp_${stamp}` };
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    for (const n of Object.values(names)) await admin.unsafe(`create database ${n}`);
    process.env.DATABASE_URL = dbUrl(names.ctl);
    process.env.DB_CRED_KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
    const raw = Object.fromEntries(Object.entries(names).map(([k, n]) => [k, postgres(dbUrl(n), { max: 1, onnotice: () => {} })])) as Record<keyof typeof names, postgres.Sql>;
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { createBusinessInDatabase, recordTenant, markTenant } = await import("../src/lib/services/tenants");
      const { checkLogDatabase, setupLogDatabase, markLogDatabase } = await import("../src/lib/services/log-databases");
      const { logEvent, moveWaitingLogs } = await import("../src/lib/db/log");
      const { seal } = await import("../src/lib/db/secret-box");
      const { withBusiness } = await import("../src/lib/db/tenant");
      const { getDb, getControlDb } = await import("../src/lib/db/client");
      const { eq } = await import("drizzle-orm");
      const s = await import("../src/lib/db/schema");

      await migrateDatabase(raw.ctl);
      const control = await getControlDb();
      const [ba] = await control.insert(s.businesses).values({ name: "Shop A" }).returning();
      const [bb] = await control.insert(s.businesses).values({ name: "Shop B" }).returning();
      const A = ba!.id, B = bb!.id;
      for (const [bid, n] of [[A, names.a], [B, names.b]] as const) {
        await recordTenant(bid, "cloud", dbUrl(n), null);
        const { version } = await createBusinessInDatabase(dbUrl(n), { businessId: bid, name: `Shop ${bid}`, shopName: "Main", state: "Kerala", stateCode: "32", owner: { authUserId: crypto.randomUUID(), name: "Owner", email: `${n}@test.local` } });
        await markTenant(bid, "ready", version, null);
      }

      // a main database is never accepted as a log database; an empty one is
      expect((await checkLogDatabase(dbUrl(names.b), A)).ok).toBe(false);
      expect(await checkLogDatabase(dbUrl(names.la), A)).toMatchObject({ ok: true, fresh: true });
      expect(await setupLogDatabase(A, dbUrl(names.la))).toMatchObject({ ok: true, version: 1 });
      // set up again: fine (it's A's); for B: refused — a log database belongs to one owner
      expect(await checkLogDatabase(dbUrl(names.la), A)).toMatchObject({ ok: true, fresh: false });
      expect((await checkLogDatabase(dbUrl(names.la), B)).ok).toBe(false);
      // this month and the next two have their partitions already
      const [parts] = await raw.la<{ n: number }[]>`select count(*)::int as n from pg_inherits where inhparent = 'audit_logs'::regclass`;
      expect(parts!.n).toBe(3);

      const line = (bid: number, action: string, createdAt?: Date) => ({ businessId: bid, userId: null, entity: "product", entityId: 7, action, changes: { n: 1 }, createdAt });
      const inTx = (bid: number, fn: (tx: Parameters<Parameters<Awaited<ReturnType<typeof getDb>>["transaction"]>[0]>[0]) => Promise<unknown>) =>
        withBusiness(bid, async () => (await getDb()).transaction(fn));
      const count = async (db: postgres.Sql, table: string, action: string) => (await db.unsafe<{ n: number }[]>(`select count(*)::int as n from ${table} where action = $1`, [action]))[0]!.n;

      // A: straight to its log database, not its main one
      await inTx(A, (tx) => logEvent(tx, line(A, "saved")));
      expect(await count(raw.la, "audit_logs", "saved")).toBe(1);
      expect(await count(raw.a, "audit_logs", "saved")).toBe(0);

      // a save that fails logs nothing; a savepoint that rolls back drops only its own lines
      await expect(inTx(A, async (tx) => { await logEvent(tx, line(A, "rolled_back")); throw new Error("boom"); })).rejects.toThrow("boom");
      expect(await count(raw.la, "audit_logs", "rolled_back")).toBe(0);
      await inTx(A, async (tx) => {
        await logEvent(tx, line(A, "outer"));
        await tx.transaction(async (sp) => { await logEvent(sp, line(A, "inner")); throw new Error("savepoint"); }).catch(() => {});
      });
      expect(await count(raw.la, "audit_logs", "outer")).toBe(1);
      expect(await count(raw.la, "audit_logs", "inner")).toBe(0);

      // B has no log database: its main database, as before
      await inTx(B, (tx) => logEvent(tx, line(B, "saved")));
      expect(await count(raw.b, "audit_logs", "saved")).toBe(1);
      expect(await count(raw.la, "audit_logs", "saved")).toBe(1); // still only A's line

      // the platform log: a super admin line for B goes to B's main database and to the platform log database
      expect(await setupLogDatabase(0, dbUrl(names.lp))).toMatchObject({ ok: true });
      await inTx(B, (tx) => logEvent(tx, line(B, "by_super_admin"), { to: "both" }));
      expect(await count(raw.b, "audit_logs", "by_super_admin")).toBe(1);
      expect(await count(raw.lp, "audit_logs", "by_super_admin")).toBe(1);
      expect(await count(raw.ctl, "audit_logs", "by_super_admin")).toBe(0);

      // A's log database can't be reached: the line waits in A's main database, the error is noted
      const good = (await control.select().from(s.logDatabases).where(eq(s.logDatabases.businessId, A)))[0]!.urlSealed;
      const bad = new URL(dbUrl(names.la)); bad.port = "1";
      await control.update(s.logDatabases).set({ urlSealed: await seal(bad.toString()) }).where(eq(s.logDatabases.businessId, A));
      await inTx(A, (tx) => logEvent(tx, line(A, "while_down")));
      expect(await count(raw.a, "log_outbox", "while_down")).toBe(1);
      expect(await count(raw.la, "audit_logs", "while_down")).toBe(0);
      expect((await control.select().from(s.logDatabases).where(eq(s.logDatabases.businessId, A)))[0]!.lastError).toBeTruthy();
      // the mover can't move it yet
      expect(await withBusiness(A, async () => moveWaitingLogs(await getDb()))).toEqual({ moved: 0, waiting: 1 });

      // back up: the mover takes it across; running again (or the same ref again) adds nothing
      await control.update(s.logDatabases).set({ urlSealed: good }).where(eq(s.logDatabases.businessId, A));
      const [waiting] = await raw.a<{ ref: string; created_at: Date }[]>`select ref, created_at from log_outbox`;
      expect(await withBusiness(A, async () => moveWaitingLogs(await getDb()))).toEqual({ moved: 1, waiting: 0 });
      expect(await count(raw.la, "audit_logs", "while_down")).toBe(1);
      await raw.a`insert into log_outbox (target_business_id, ref, business_id, entity, entity_id, action, created_at) values (${A}, ${waiting!.ref}, ${A}, 'product', 7, 'while_down', ${waiting!.created_at})`;
      expect(await withBusiness(A, async () => moveWaitingLogs(await getDb()))).toEqual({ moved: 1, waiting: 0 });
      expect(await count(raw.la, "audit_logs", "while_down")).toBe(1);

      // being updated: lines wait rather than go to an old schema
      await markLogDatabase(A, "needs_attention", null, "test");
      await inTx(A, (tx) => logEvent(tx, line(A, "while_updating")));
      expect(await count(raw.a, "log_outbox", "while_updating")).toBe(1);
      await markLogDatabase(A, "ready", 1, null);
      await withBusiness(A, async () => moveWaitingLogs(await getDb()));
      expect(await count(raw.la, "audit_logs", "while_updating")).toBe(1);

      // a line from a month with no partition yet (a PC syncing old lines, a copied log): the month is made
      await inTx(A, (tx) => logEvent(tx, line(A, "old_month", new Date("2024-02-10T08:00:00Z"))));
      expect(await count(raw.la, "audit_logs", "old_month")).toBe(1);
      expect((await raw.la`select to_regclass('public.audit_logs_2024_02') is not null as ok`)[0]!.ok).toBe(true);

      // not inside a transaction: written at once
      await withBusiness(A, async () => logEvent(await getDb(), line(A, "no_tx")));
      expect(await count(raw.la, "audit_logs", "no_tx")).toBe(1);

      // stopped: new lines go back to the main database, and so do lines still waiting for it
      await raw.a`insert into log_outbox (target_business_id, business_id, entity, entity_id, action) values (${A}, ${A}, 'product', 7, 'left_waiting')`;
      await markLogDatabase(A, "stopped", null, null);
      await inTx(A, (tx) => logEvent(tx, line(A, "after_stop")));
      expect(await count(raw.a, "audit_logs", "after_stop")).toBe(1);
      expect(await withBusiness(A, async () => moveWaitingLogs(await getDb()))).toEqual({ moved: 1, waiting: 0 });
      expect(await count(raw.a, "audit_logs", "left_waiting")).toBe(1);

      // L3 — Reports › Activity reads all three places: the log database (older lines stay readable after "stopped"),
      // the main database, and lines still waiting; never another business's, never a rolled-back save
      await raw.a`insert into log_outbox (target_business_id, business_id, entity, entity_id, action) values (${A}, ${A}, 'product', 7, 'still_waiting')`;
      const { ACTIVITY_REPORTS } = await import("../src/lib/services/reports/activity");
      const filters = { from: "", to: "", range: "custom", locationId: null, params: {}, tz: "Asia/Kolkata", sort: "" } as never;
      const report = () => withBusiness(A, () => ACTIVITY_REPORTS[0]!.run!({ business: { id: A } } as never, filters));
      const res = await report();
      const actions = res.rows.map((r) => r.action);
      expect(actions).toEqual(expect.arrayContaining(["saved", "outer", "while_down", "old_month", "no_tx", "after_stop", "left_waiting", "still_waiting"]));
      expect(actions).not.toContain("rolled_back");
      expect(actions).not.toContain("by_super_admin");
      expect(res.kpis![0]!.value).toBe(String(res.rows.length));
      expect(res.rows.at(-1)!.action).toBe("old_month"); // newest first
      expect(res.rows[0]!.user_name).toBe("System");
      // the log database down: the report still opens, with what the main database has, and says so
      await control.update(s.logDatabases).set({ urlSealed: await seal(bad.toString()) }).where(eq(s.logDatabases.businessId, A));
      const down = await report();
      expect(down.note).toContain("can't be reached");
      expect(down.rows.map((r) => r.action)).toEqual(expect.arrayContaining(["after_stop", "still_waiting"]));
      expect(down.rows.map((r) => r.action)).not.toContain("saved");
      await control.update(s.logDatabases).set({ urlSealed: good }).where(eq(s.logDatabases.businessId, A));

      // the Super admin feed: platform lines (here from the platform log database), with the business's name
      const ov = await import("../src/lib/services/platform-overview");
      const feed = await ov.listActivity({ limit: 50 });
      expect(feed.find((r) => r.action === "by_super_admin")).toMatchObject({ business: "Shop B", from: "platform" });
      expect(feed.some((r) => r.action === "saved")).toBe(false); // a business's day-to-day lines are not platform lines
      // a business's page mixes in its own log, each line once
      const page = await ov.listActivity({ businessId: A, businessLog: true, limit: 200 });
      expect(page.filter((r) => r.from === "business").map((r) => r.action)).toEqual(expect.arrayContaining(["saved", "old_month", "after_stop", "still_waiting"]));
      expect(new Set(page.map((r) => r.key)).size).toBe(page.length);

      // the log database as a CSV
      const { exportLogStream } = await import("../src/lib/services/log-databases");
      const csv = await new Response((await exportLogStream(A)).pipeThrough(new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)).text();
      expect(csv.split("\n")[0]).toBe("id,business_id,user_id,entity,entity_id,action,changes,ip,created_at");
      expect(csv).toContain(",old_month,");
      expect(csv).not.toContain("after_stop");
      const feb = await new Response((await exportLogStream(A, { from: new Date("2024-02-01T00:00:00Z"), to: new Date("2024-03-01T00:00:00Z") })).pipeThrough(new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)).text();
      expect(feb.trim().split("\n")).toHaveLength(2); // the header and the one February line

      // L4 — the Log database box: what it shows, copying the older lines across, stop / start / remove
      const ldb = await import("../src/lib/services/log-databases");
      const before = await ldb.logDatabaseState(A);
      expect(before).toMatchObject({ row: { status: "stopped", schemaVersion: 1 }, unreachable: null, mainError: null });
      expect(before.log!.lines).toBeGreaterThan(5);
      expect(before.inMain).toBe((await raw.a<{ n: number }[]>`select count(*)::int as n from audit_logs`)[0]!.n);
      expect(before.inMain).toBeGreaterThanOrEqual(2); // after_stop, left_waiting (and the set-up lines)
      await expect(ldb.copyMainLogToLogDb(A)).rejects.toThrow("ready first"); // stopped: nothing is copied
      await expect(ldb.removeLogDatabase(0)).rejects.toThrow("Stop"); // in use: can't be removed
      expect(await ldb.migrateLogDb(A)).toMatchObject({ ok: true }); // "Start using it again"
      // copied in small batches; then removed from the main database; running again moves nothing
      expect(await ldb.copyMainLogToLogDb(A, { batch: 1 })).toEqual({ moved: before.inMain, left: 0 });
      expect(await count(raw.a, "audit_logs", "after_stop")).toBe(0);
      expect(await count(raw.la, "audit_logs", "after_stop")).toBe(1);
      expect(await ldb.copyMainLogToLogDb(A)).toEqual({ moved: 0, left: 0 });
      // the report shows each line once, wherever it is
      const after = (await report()).rows.map((r) => r.action);
      expect(after.filter((a) => a === "after_stop")).toHaveLength(1);
      expect(after).toEqual(expect.arrayContaining(["left_waiting", "saved", "old_month"]));
      expect((await ldb.logDatabaseState(A)).inMain).toBe(0);

      // the platform's older lines in the control database: only its own — not a business kept in this database
      const [bc] = await control.insert(s.businesses).values({ name: "Shop C" }).returning();
      await raw.ctl`insert into audit_logs (business_id, entity, entity_id, action) values (0, 'plan', 1, 'old_platform'), (${bc!.id}, 'product', 1, 'c_day_to_day'), (${bc!.id}, 'subscription', 1, 'c_plan_set')`;
      const plat = await ldb.copyMainLogToLogDb(0);
      expect(plat.left).toBe(0);
      expect(await count(raw.lp, "audit_logs", "old_platform")).toBe(1);
      expect(await count(raw.lp, "audit_logs", "c_plan_set")).toBe(1);
      expect(await count(raw.ctl, "audit_logs", "old_platform")).toBe(0);
      expect(await count(raw.ctl, "audit_logs", "c_day_to_day")).toBe(1);
      expect(await count(raw.lp, "audit_logs", "c_day_to_day")).toBe(0);

      // the actions: test an address, stop, remove (each in the platform log)
      const acts = await import("../src/lib/services/log-db-actions");
      expect(await acts.testLogDatabase({ owner: B, databaseUrl: dbUrl(names.la) })).toMatchObject({ ok: false }); // A's
      expect(await acts.stopUsingLogDatabase({ owner: A })).toMatchObject({ ok: true });
      expect(await acts.forgetLogDatabase({ owner: A })).toMatchObject({ ok: true });
      expect((await control.select().from(s.logDatabases).where(eq(s.logDatabases.businessId, A)))).toHaveLength(0);
      expect(await count(raw.lp, "audit_logs", "removed")).toBe(1);
      expect((await ldb.logDatabaseState(A)).row).toBeNull();
    } finally {
      for (const c of Object.values(raw)) await c.end({ timeout: 2 }).catch(() => {});
      await new Promise((r) => setTimeout(r, 300));
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 180_000);
});

import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";

/**
 * Log databases, L5 (docs/29 §8): two companies with a log database each never see each other's lines; a change of
 * address to a new, empty database copies the old log across (in batches, safe to repeat, the old one only read); after
 * Stop the lines move back into the main database; the cron tick notes lines waiting and the last write; Update all.
 * Its own file: the control database's client is per process, and this test has its own control database.
 */
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), requireSuperAdmin: async () => ({ user: { id: null } }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<typeof import("next/cache")>()), revalidatePath: () => {} }));
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("log databases (L5)", () => {
  it("two log databases stay apart; a change of address copies the log; after Stop the lines move back", async () => {
    const stamp = Date.now();
    const names = { ctl: `l5_ctl_${stamp}`, a: `l5_a_${stamp}`, b: `l5_b_${stamp}`, la: `l5_la_${stamp}`, lb: `l5_lb_${stamp}`, la2: `l5_la2_${stamp}` };
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    for (const n of Object.values(names)) await admin.unsafe(`create database ${n}`);
    process.env.DATABASE_URL = dbUrl(names.ctl);
    process.env.DB_CRED_KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
    const raw = Object.fromEntries(Object.entries(names).map(([k, n]) => [k, postgres(dbUrl(n), { max: 1, onnotice: () => {} })])) as Record<keyof typeof names, postgres.Sql>;
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { createBusinessInDatabase, recordTenant, markTenant } = await import("../src/lib/services/tenants");
      const ldb = await import("../src/lib/services/log-databases");
      const acts = await import("../src/lib/services/log-db-actions");
      const { logEvent, noteWaiting, prepareLogDatabases } = await import("../src/lib/db/log");
      const { withBusiness } = await import("../src/lib/db/tenant");
      const { getDb, getControlDb } = await import("../src/lib/db/client");
      const { eq } = await import("drizzle-orm");
      const s = await import("../src/lib/db/schema");
      const { ACTIVITY_REPORTS } = await import("../src/lib/services/reports/activity");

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
      expect(await ldb.setupLogDatabase(A, dbUrl(names.la))).toMatchObject({ ok: true });
      expect(await ldb.setupLogDatabase(B, dbUrl(names.lb))).toMatchObject({ ok: true });

      const line = (bid: number, action: string) => ({ businessId: bid, userId: null, entity: "product", entityId: 7, action, changes: { n: 1 } });
      const say = (bid: number, action: string) => withBusiness(bid, async () => (await getDb()).transaction((tx) => logEvent(tx, line(bid, action))));
      const count = async (db: postgres.Sql, table: string, action?: string) =>
        (await db.unsafe<{ n: number }[]>(`select count(*)::int as n from ${table}${action ? " where action = $1" : ""}`, action ? [action] : []))[0]!.n;
      const filters = { from: "", to: "", range: "custom", locationId: null, params: {}, tz: "Asia/Kolkata", sort: "" } as never;
      const report = async (bid: number) => (await withBusiness(bid, () => ACTIVITY_REPORTS[0]!.run!({ business: { id: bid } } as never, filters))).rows.map((r) => r.action);

      // two companies, two log databases: each line only in its own; neither report shows the other's
      await say(A, "a_line"); await say(B, "b_line");
      expect([await count(raw.la, "audit_logs", "a_line"), await count(raw.la, "audit_logs", "b_line")]).toEqual([1, 0]);
      expect([await count(raw.lb, "audit_logs", "b_line"), await count(raw.lb, "audit_logs", "a_line")]).toEqual([1, 0]);
      expect(await report(A)).toContain("a_line");
      expect(await report(A)).not.toContain("b_line");
      expect(await report(B)).toContain("b_line");
      expect(await report(B)).not.toContain("a_line");
      expect((await ldb.checkLogDatabase(dbUrl(names.lb), A)).ok).toBe(false); // B's log database can't become A's

      // a line written straight into A's log database (no ref), in an old month
      await raw.la`select ensure_log_partition('2024-05-01T00:00:00Z'::timestamptz)`;
      await raw.la`insert into audit_logs (business_id, entity, entity_id, action, created_at) values (${A}, 'product', 1, 'no_ref', '2024-05-03T10:00:00.123456Z')`;
      await say(A, "a_second");
      // the newest line with microseconds (Postgres keeps them, a JS Date doesn't): the copy must still finish
      await raw.la`insert into audit_logs (business_id, entity, entity_id, action, created_at) values (${A}, 'product', 1, 'micro', now() + interval '1 minute')`;
      const oldLines = await count(raw.la, "audit_logs");
      expect(oldLines).toBeGreaterThanOrEqual(3);

      // change of address to a new, empty database: the old one is remembered and copied across in batches
      expect(await ldb.setupLogDatabase(A, dbUrl(names.la2))).toMatchObject({ ok: true });
      const st = await ldb.logDatabaseState(A);
      expect(st.oldCopy).toMatchObject({ copied: 0, left: oldLines, unreachable: null });
      expect(await ldb.copyOldLogDatabase(A, { batch: 1, maxBatches: 2 })).toEqual({ copied: 2, left: oldLines - 2, done: false });
      expect((await ldb.logDatabaseState(A)).oldCopy).toMatchObject({ copied: 2, left: oldLines - 2 });
      expect(await ldb.copyOldLogDatabase(A, { batch: 1, maxBatches: 100 })).toEqual({ copied: oldLines - 2, left: 0, done: true });
      expect(await count(raw.la2, "audit_logs")).toBe(oldLines);
      expect(await count(raw.la2, "audit_logs", "no_ref")).toBe(1);
      expect((await raw.la2<{ t: string }[]>`select created_at::text as t from audit_logs where action = 'no_ref'`)[0]!.t).toContain(".123456"); // microseconds kept
      expect(await count(raw.la, "audit_logs")).toBe(oldLines); // the old one is only read
      expect((await ldb.logDatabaseState(A)).oldCopy).toBeNull();
      expect(await ldb.copyOldLogDatabase(A)).toEqual({ copied: 0, left: 0, done: true });
      // started over from the beginning (a lost place): nothing is copied twice, the ref-less line included
      const old = (await control.select().from(s.logDatabases).where(eq(s.logDatabases.businessId, A)))[0]!;
      const { seal } = await import("../src/lib/db/secret-box");
      await control.update(s.logDatabases).set({ copyFromSealed: await seal(dbUrl(names.la)), copyFromHost: "old", copyCursor: null }).where(eq(s.logDatabases.businessId, A));
      expect((await ldb.copyOldLogDatabase(A)).done).toBe(true);
      expect(await count(raw.la2, "audit_logs")).toBe(oldLines);
      expect(old.copyFromSealed).toBeNull();
      // new lines go to the new database; the report shows every old line once
      await say(A, "after_move");
      expect([await count(raw.la2, "audit_logs", "after_move"), await count(raw.la, "audit_logs", "after_move")]).toEqual([1, 0]);
      const ra = await report(A);
      expect(ra.filter((a) => a === "a_line")).toHaveLength(1);
      expect(ra).toEqual(expect.arrayContaining(["no_ref", "a_second", "after_move"]));
      // the same log at the same address again: no copy is started
      expect(await ldb.setupLogDatabase(A, dbUrl(names.la2))).toMatchObject({ ok: true });
      expect((await ldb.logDatabaseState(A)).oldCopy).toBeNull();
      // B's log database was never touched
      expect(await count(raw.lb, "audit_logs", "a_line")).toBe(0);

      // the set-up action starts the copy itself and says how far it got
      const la3 = `l5_la3_${stamp}`; await admin.unsafe(`create database ${la3}`);
      try {
        const r = await acts.setUpLogDatabase({ owner: A, databaseUrl: dbUrl(la3) });
        expect(r).toMatchObject({ ok: true, data: { copy: { done: true } } });
        const c3 = postgres(dbUrl(la3), { max: 1, onnotice: () => {} });
        expect(await count(c3, "audit_logs", "after_move")).toBe(1);
        await c3.end({ timeout: 2 });
        expect(await acts.setUpLogDatabase({ owner: A, databaseUrl: dbUrl(names.la2) })).toMatchObject({ ok: true }); // back to la2 (not fresh: no copy)
      } finally { await admin.unsafe(`drop database if exists ${la3} with (force)`).catch(() => {}); }

      // moving back is only for a stopped log database
      await expect(ldb.moveLogBackToMain(B)).rejects.toThrow("Stop");
      // after Stop: B's lines move back into its main database in batches, each once; the log database ends empty
      await ldb.stopLogDatabase(B);
      await raw.lb`insert into audit_logs (business_id, entity, entity_id, action, created_at) values (${B}, 'product', 1, 'b_micro', now())`;
      const microAt = (await raw.lb<{ t: string }[]>`select created_at::text as t from audit_logs where action = 'b_micro'`)[0]!.t;
      const inLb = await count(raw.lb, "audit_logs");
      const inB = await count(raw.b, "audit_logs");
      expect(await ldb.moveLogBackToMain(B, { batch: 1, maxBatches: 1 })).toEqual({ moved: 1, left: inLb - 1 });
      expect(await ldb.moveLogBackToMain(B)).toEqual({ moved: inLb - 1, left: 0 });
      expect(await count(raw.b, "audit_logs")).toBe(inB + inLb);
      expect(await count(raw.b, "audit_logs", "b_line")).toBe(1);
      expect((await raw.b<{ t: string }[]>`select created_at::text as t from audit_logs where action = 'b_micro'`)[0]!.t).toBe(microAt); // microseconds kept
      expect(await ldb.moveLogBackToMain(B)).toEqual({ moved: 0, left: 0 });
      expect((await report(B)).filter((a) => a === "b_line")).toHaveLength(1);
      expect(await acts.forgetLogDatabase({ owner: B })).toMatchObject({ ok: true });

      // the cron tick notes lines waiting and the last write, for the Databases list
      await raw.a`insert into log_outbox (target_business_id, business_id, entity, entity_id, action) values (${A}, ${A}, 'product', 7, 'waits')`;
      await withBusiness(A, async () => noteWaiting(await getDb(), A));
      expect((await control.select().from(s.logDatabases).where(eq(s.logDatabases.businessId, A)))[0]!.waiting).toBe(1);
      await raw.a`delete from log_outbox`;
      await withBusiness(A, async () => noteWaiting(await getDb(), A));
      expect((await control.select().from(s.logDatabases).where(eq(s.logDatabases.businessId, A)))[0]!.waiting).toBe(0);
      await prepareLogDatabases();
      expect((await control.select().from(s.logDatabases).where(eq(s.logDatabases.businessId, A)))[0]!.lastWriteAt).toBeInstanceOf(Date);

      // Update all behind: a log database behind is brought up to date
      await control.update(s.logDatabases).set({ status: "needs_attention" }).where(eq(s.logDatabases.businessId, A));
      expect(await acts.updateAllDatabases({})).toMatchObject({ ok: true, data: { log: 1, failed: 0 } });
      expect((await control.select().from(s.logDatabases).where(eq(s.logDatabases.businessId, A)))[0]!.status).toBe("ready");
    } finally {
      for (const c of Object.values(raw)) await c.end({ timeout: 2 }).catch(() => {});
      await new Promise((r) => setTimeout(r, 300));
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 180_000);
});

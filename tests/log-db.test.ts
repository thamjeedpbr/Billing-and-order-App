import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";

/**
 * The separate log database (docs/29, L1): a control database, two businesses with their own main databases, a log
 * database for business A and one for the platform. Checks where a log line lands (log database, outbox, main
 * database), that a failed save or savepoint logs nothing, that an unreachable log database loses nothing (outbox →
 * mover, safe to repeat), that month partitions appear by themselves, and that a log database can't be shared.
 * Every database is created and dropped here.
 */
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
    } finally {
      for (const c of Object.values(raw)) await c.end({ timeout: 2 }).catch(() => {});
      await new Promise((r) => setTimeout(r, 300));
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 180_000);
});

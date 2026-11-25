import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";

/**
 * Size limits and cleanup (docs/29 §5a, L4b): a control database with business C kept in it, business A with its own
 * database and a log database. Checks the nightly measurement, that a log database over its limit loses its oldest
 * months (exported first) but never inside "keep days", "full" when the keep window alone is over, the same for log
 * lines kept in a main database, that Clean up removes only the listed housekeeping rows, and the move of an own
 * database into a new one. Storage uploads are caught here; every database is created and dropped here.
 */
const uploads: string[] = [];
vi.mock("@/lib/files/storage", () => ({ uploadFile: vi.fn(async (_b: string, key: string) => { uploads.push(key); return key; }) }));
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), requireSuperAdmin: async () => ({ user: { id: null } }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<typeof import("next/cache")>()), revalidatePath: () => {} }));
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };
const MB = 1024 * 1024;

run("database size limits", () => {
  it("measures, trims the oldest log months, cleans up housekeeping and moves to a bigger database", async () => {
    const stamp = Date.now();
    const names = { ctl: `sz_ctl_${stamp}`, a: `sz_a_${stamp}`, la: `sz_la_${stamp}`, a2: `sz_a2_${stamp}` };
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    for (const n of Object.values(names)) await admin.unsafe(`create database ${n}`);
    process.env.DATABASE_URL = dbUrl(names.ctl);
    process.env.DB_CRED_KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
    const raw = Object.fromEntries(Object.entries(names).map(([k, n]) => [k, postgres(dbUrl(n), { max: 1, onnotice: () => {} })])) as Record<keyof typeof names, postgres.Sql>;
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { createBusinessInDatabase, recordTenant, markTenant } = await import("../src/lib/services/tenants");
      const { setupLogDatabase } = await import("../src/lib/services/log-databases");
      const sz = await import("../src/lib/services/db-size");
      const cl = await import("../src/lib/services/db-cleanup");
      const { getControlDb, getDb } = await import("../src/lib/db/client");
      const { withBusiness } = await import("../src/lib/db/tenant");
      const { eq } = await import("drizzle-orm");
      const s = await import("../src/lib/db/schema");

      await migrateDatabase(raw.ctl);
      const control = await getControlDb();
      const [ba] = await control.insert(s.businesses).values({ name: "Shop A" }).returning();
      const [bc] = await control.insert(s.businesses).values({ name: "Shop C" }).returning();
      const A = ba!.id, C = bc!.id;
      await recordTenant(A, "cloud", dbUrl(names.a), null);
      const { version } = await createBusinessInDatabase(dbUrl(names.a), { businessId: A, name: "Shop A", shopName: "Main", state: "Kerala", stateCode: "32", owner: { authUserId: crypto.randomUUID(), name: "Owner", email: `${names.a}@test.local` } });
      await markTenant(A, "ready", version, null);
      expect(await setupLogDatabase(A, dbUrl(names.la))).toMatchObject({ ok: true });

      // defaults: built in until saved; "off" = no limit
      expect(await sz.limitDefaults()).toEqual(sz.BUILT_IN);
      await sz.saveLimitDefaults({ logLimitMb: 450, logKeepDays: 90, mainLimitMb: 300 }, null);
      expect(await sz.limitDefaults()).toEqual({ logLimitMb: 450, logKeepDays: 90, mainLimitMb: 300 });
      expect(sz.fullness(250 * MB, 300)).toMatchObject({ label: "getting_full" });
      expect(sz.fullness(290 * MB, 300)).toMatchObject({ label: "full" });
      expect(sz.fullness(10 * MB, null)).toBeNull();

      // measuring: an own database whole; a business kept in the control database estimated
      const ma = await sz.measureMain(A);
      expect(ma.estimated).toBe(false);
      expect(ma.mainBytes).toBeGreaterThan(MB);
      await raw.ctl`insert into audit_logs (business_id, entity, entity_id, action, changes, created_at)
        select ${C}, 'product', g, 'c_old', jsonb_build_object('pad', (select string_agg(md5(random()::text || k), '') from generate_series(1, 30) k where g > 0)), timestamptz '2024-05-01' + make_interval(mins => g) from generate_series(1, 3000) g`;
      await raw.ctl`insert into audit_logs (business_id, entity, entity_id, action, created_at) select ${C}, 'product', g, 'c_new', now() from generate_series(1, 50) g`;
      await raw.ctl`insert into audit_logs (business_id, entity, entity_id, action, created_at) values (0, 'plan', 1, 'platform_old', '2024-05-02')`;
      await raw.ctl`analyze`;
      const mc = await sz.measureMain(C);
      expect(mc.estimated).toBe(true);
      expect(mc.logBytes).toBeGreaterThan(MB);

      // a log database over its limit: the oldest months go, each exported first; this month stays
      for (const m of ['2024-01-01', '2024-02-01', '2024-03-01']) await raw.la`select ensure_log_partition(${m}::timestamptz)`;
      await raw.la`insert into audit_logs (business_id, entity, entity_id, action, changes, created_at)
        select ${A}, 'product', g, 'old', jsonb_build_object('pad', (select string_agg(md5(random()::text || k), '') from generate_series(1, 40) k where g > 0)), m + make_interval(secs => g)
        from (values (timestamptz '2024-01-05'), (timestamptz '2024-02-05'), (timestamptz '2024-03-05')) v(m), generate_series(1, 2000) g`;
      await raw.la`insert into audit_logs (business_id, entity, entity_id, action, created_at) select ${A}, 'product', g, 'recent', now() from generate_series(1, 20) g`;
      const base = Number((await raw.la<{ b: string }[]>`select pg_database_size(current_database())::text as b`)[0]!.b);
      // a limit the three old months push it well over; 80% of it is reached by dropping some of them
      const limitMb = Math.ceil((base - 4 * MB) / MB);
      await control.update(s.logDatabases).set({ limitMb, keepDays: 90 }).where(eq(s.logDatabases.businessId, A));
      uploads.length = 0;
      const t1 = await sz.trimLogDatabase(A);
      expect(t1.error).toBeUndefined();
      expect(t1.removed[0]).toBe("2024-01");
      expect(t1.removed.every((m) => m <= "2024-03")).toBe(true);
      expect(uploads).toEqual(t1.removed.map((m) => `log-trim/${A}/${m}.csv.gz`));
      expect(t1.sizeBytes).toBeLessThan(base);
      expect(Number((await raw.la<{ n: string }[]>`select count(*)::text as n from audit_logs where action = 'recent'`)[0]!.n)).toBe(20);
      expect((await raw.la`select to_regclass('public.audit_logs_2024_01') is null as gone`)[0]!.gone).toBe(true);
      const [lrow] = await control.select().from(s.logDatabases).where(eq(s.logDatabases.businessId, A));
      expect(lrow!.sizeBytes).toBe(t1.sizeBytes);
      // the trim is in the business's log and the platform's
      expect(Number((await raw.la<{ n: string }[]>`select count(*)::text as n from audit_logs where action = 'trimmed'`)[0]!.n)).toBe(1);
      expect(Number((await raw.ctl<{ n: string }[]>`select count(*)::text as n from audit_logs where action = 'trimmed' and business_id = ${A}`)[0]!.n)).toBe(1);

      // keep window: with 10 years kept nothing may go, and a limit under its size marks it full
      await control.update(s.logDatabases).set({ limitMb: 1, keepDays: 3650 }).where(eq(s.logDatabases.businessId, A));
      const t2 = await sz.trimLogDatabase(A);
      expect(t2).toMatchObject({ removed: [], full: true });
      expect((await control.select().from(s.logDatabases).where(eq(s.logDatabases.businessId, A)))[0]!.full).toBe(true);

      // log lines in a main database (C has no log database): the oldest go, exported; recent and other owners' stay
      await control.insert(s.databaseSizes).values({ businessId: C, logLimitMb: 1 });
      uploads.length = 0;
      const t3 = await sz.trimMainLog(C);
      expect(t3.where).toBe("main");
      expect(t3.lines).toBeGreaterThan(0);
      expect(uploads).toHaveLength(1);
      expect(uploads[0]).toMatch(new RegExp(`^log-trim/${C}/main-`));
      const left = await raw.ctl<{ action: string; n: number }[]>`select action, count(*)::int as n from audit_logs where action in ('c_old', 'c_new', 'platform_old') group by 1`;
      expect(left.find((r) => r.action === "c_new")!.n).toBe(50);
      expect(left.find((r) => r.action === "platform_old")!.n).toBe(1);
      expect(left.find((r) => r.action === "c_old")?.n ?? 0).toBeLessThan(3000);
      expect((await control.select().from(s.databaseSizes).where(eq(s.databaseSizes.businessId, C)))[0]!.lastTrim).toMatchObject({ lines: t3.lines });

      // the nightly check: everyone measured and stored
      const night = await sz.checkDatabaseSizes();
      expect(Object.keys(night).map(Number).sort()).toEqual([0, A, C].sort((x, y) => x - y));
      const sizes = await control.select().from(s.databaseSizes);
      expect(sizes.find((r) => r.businessId === A)!.mainBytes).toBeGreaterThan(0);
      expect(sizes.find((r) => r.businessId === C)!.mainEstimated).toBe(true);

      // Clean up: only old housekeeping rows; recent ones and the books stay
      const [owner] = await raw.a<{ id: number }[]>`select id from users order by id limit 1`;
      await raw.a`insert into jobs (business_id, kind, status, created_at, finished_at) values
        (${A}, 't', 'done', now() - interval '60 days', now() - interval '60 days'), (${A}, 't', 'failed', now() - interval '45 days', null),
        (${A}, 't', 'done', now() - interval '2 days', now() - interval '2 days'), (${A}, 't', 'queued', now() - interval '90 days', null)`;
      await raw.a`insert into auth_audit (user_id, event, at) values (${owner!.id}, 'login', now() - interval '2 years'), (${owner!.id}, 'login', now())`;
      await raw.a`insert into store_api_errors (business_id, method, path, status, code, created_at) values (${A}, 'GET', '/x', 500, 'e', now() - interval '40 days'), (${A}, 'GET', '/x', 500, 'e', now())`;
      const [loc] = await raw.a<{ id: number }[]>`select id from locations order by id limit 1`;
      await raw.a`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by, created_at, updated_at) values
        (${`old-${stamp}`}, ${A}, ${loc!.id}, 'sale', 'draft', now() - interval '200 days', ${owner!.id}, now() - interval '200 days', now() - interval '200 days'),
        (${`new-${stamp}`}, ${A}, ${loc!.id}, 'sale', 'draft', now(), ${owner!.id}, now(), now())`;
      const preview = await cl.previewCleanup(A);
      const by = Object.fromEntries(preview.map((p) => [p.key, p.rows]));
      expect(by).toMatchObject({ jobs: 2, auth_audit: 1, store_api_errors: 1, drafts: 1, print_jobs: 0, kitchen: 0 });
      expect(by.old_log).toBeUndefined(); // A's log is in its log database
      const done = await cl.runCleanup(A, ["jobs", "auth_audit", "store_api_errors", "drafts"], null);
      expect(done).toEqual({ jobs: 2, auth_audit: 1, store_api_errors: 1, drafts: 1 });
      expect((await raw.a`select status from jobs order by id`).map((r) => r.status)).toEqual(["done", "queued"]);
      expect((await raw.a`select public_id from documents where type = 'sale'`).map((r) => r.public_id)).toEqual([`new-${stamp}`]);
      expect((await cl.previewCleanup(A)).every((p) => p.rows === 0)).toBe(true);
      // a business with its log in the main database is offered "Old log lines"
      const pc = await cl.previewCleanup(C);
      expect(pc[0]).toMatchObject({ key: "old_log" });

      // move A into a new, empty database: everything copied and checked, then A opens it; the old one is untouched
      const { moveToNewDatabase } = await import("../src/lib/services/tenant-move");
      await expect(moveToNewDatabase(A, dbUrl(names.a), null)).rejects.toThrow(); // not empty
      const before = Number((await raw.a<{ n: string }[]>`select count(*)::text as n from documents`)[0]!.n);
      const mv = await moveToNewDatabase(A, dbUrl(names.a2), null);
      expect(mv.rows).toBeGreaterThan(0);
      expect(Number((await raw.a2<{ n: string }[]>`select count(*)::text as n from documents`)[0]!.n)).toBe(before);
      const [td] = await control.select().from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, A));
      expect(td).toMatchObject({ status: "ready" });
      expect(td!.host).toBe(new URL(dbUrl(names.a2)).host);
      await raw.a2`insert into jobs (business_id, kind, status) values (${A}, 'after_move', 'queued')`; // ids continue after the copied ones
      const seen = await withBusiness(A, async () => (await getDb()).execute<{ n: string }>((await import("drizzle-orm")).sql`select count(*)::text as n from jobs where kind = 'after_move'`));
      expect(Number([...seen][0]!.n)).toBe(1);
      expect(Number((await raw.a<{ n: string }[]>`select count(*)::text as n from jobs where kind = 'after_move'`)[0]!.n)).toBe(0);
    } finally {
      for (const c of Object.values(raw)) await c.end({ timeout: 2 }).catch(() => {});
      await new Promise((r) => setTimeout(r, 300));
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 240_000);
});

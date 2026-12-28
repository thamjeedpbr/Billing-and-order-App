import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";

/**
 * Staff commission between a shop PC and the website: an entry names its bill by a plain id
 * (commission_entries.source_id), which is another bill's id on the other side. It travels with the bill's uid
 * (sync/meta.ts TYPED_REFS), so commission given on the PC is found on the website: it is not given a second time there,
 * and a return made on the website takes it back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  for (let n = 0; ; n++) { const v = await fn(); if (ok(v) || n > 100) return v; await new Promise((r) => setTimeout(r, 100)); }
}
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("commission sync", () => {
  it("a PC's commission lands on the right bill on the website, is not given twice and is taken back on a return", async () => {
    const stamp = Date.now();
    const names = { web: `bo_cweb_${stamp}`, pc: `bo_cpc_${stamp}` };
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    for (const n of Object.values(names)) await admin.unsafe(`create database ${n}`);
    process.env.DATABASE_URL = dbUrl(names.web); process.env.DATABASE_DIRECT_URL = dbUrl(names.web);
    const web = postgres(dbUrl(names.web), { max: 2, onnotice: () => {} }), pc = postgres(dbUrl(names.pc), { max: 2, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { setNode } = await import("../src/lib/sync/node");
      const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
      const { apply, collect, snapshot, SNAP_START, START } = await import("../src/lib/sync/engine");
      const { readMeta } = await import("../src/lib/sync/meta");
      const { syncDocumentCommissions } = await import("../src/lib/services/commissions");
      const { drizzle } = await import("drizzle-orm/postgres-js");
      const s = await import("../src/lib/db/schema");
      const webDb = drizzle(web, { schema: s, casing: "snake_case" }), pcDb = drizzle(pc, { schema: s, casing: "snake_case" });
      await Promise.all([migrateDatabase(web), migrateDatabase(pc)]);
      await pc`update sync_meta set value = 'L' where key = 'node'`;
      await setNode(pc, "S1");
      await seedPermissionRegistry(webDb as never); await seedPermissionRegistry(pcDb as never);

      const enabledModules = { commissions: true };
      const [biz] = await webDb.insert(s.businesses).values({ name: "Commission Shop", enabledModules }).returning();
      await provisionBusiness(webDb as never, biz!.id);
      const [wu] = await webDb.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: biz!.id, username: "owner", firstName: "O" }).returning();
      await webDb.insert(s.commissionRules).values({ businessId: biz!.id, userId: wu!.id, module: "sale", basis: "bill_total", rateType: "percentage", rate: "10", createdAt: new Date(Date.now() - 3600_000) });
      const [un] = await web<{ id: number }[]>`select id::int as id from units where business_id = ${biz!.id} limit 1`;
      const [prod] = await web<{ id: number }[]>`insert into products (business_id, name, sku, unit_id, manage_stock) values (${biz!.id}, 'Case', 'CASE', ${un!.id}, false) returning id::int as id`;
      await web`insert into variations (business_id, product_id, sku, sell_price_inc, sell_price_exc) values (${biz!.id}, ${prod!.id}, 'CASE', 1000, 1000)`;
      // the website already has other bills, so the PC's bill gets a different id there
      for (let i = 0; i < 3; i++) await web`insert into documents (public_id, business_id, type, status, doc_date, created_by, grand_total) values (${`w${i}-${stamp}`}, ${biz!.id}, 'sale', 'final', now() - interval '1 year', ${wu!.id}, 0)`;

      const meta = await readMeta(web);
      expect(meta.order.indexOf("documents")).toBeLessThan(meta.order.indexOf("commission_entries"));
      // the PC's first copy, without the website's bills (so the ids differ)
      let pcBid: number | null = null;
      for (let pos: typeof SNAP_START | null = SNAP_START; pos; ) {
        const page = await snapshot(web, biz!.id, pos, 1000);
        pcBid = (await apply(pc, "W", page.changes.filter((c) => c.t !== "documents"), pcBid)).businessId;
        pos = page.next;
      }

      // on the PC: a bill of 1,000 at 10% gives 100
      const bill = async (sql: typeof pc, bid: number, type: string, publicId: string, parent: number | null) => {
        const [d] = await sql<{ id: number; uid: string }[]>`insert into documents (public_id, business_id, type, status, doc_date, finalised_at, created_by, parent_id, subtotal, grand_total)
          values (${publicId}, ${bid}, ${type}, 'final', now(), now(), (select id from users where username = 'owner'), ${parent}, 1000, 1000) returning id::int as id, uid::text`;
        await sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity, unit_price_exc, unit_price_inc, line_total)
          select ${d!.id}, 1, product_id, id, 1, 1000, 1000, 1000 from variations where sku = 'CASE'`;
        return d!;
      };
      const as = (bid: number) => ({ business: { id: bid, enabledModules, timeZone: "Asia/Kolkata" } }) as never;
      const doc = await bill(pc, pcBid!, "sale", `p-${stamp}`, null);
      expect((await syncDocumentCommissions(pcDb as never, as(pcBid!), doc.id)).changed).toBe(1);

      const out = await until(() => collect(pc, pcBid!, START, (o) => o === null, 10_000), (x) => x.changes.some((c) => c.t === "commission_entries"));
      const entry = out.changes.filter((c) => c.t === "commission_entries");
      expect(entry[0]!.r!.source_uid).toBe(doc.uid);
      // the entry before its bill: it waits, then lands with it
      expect(await apply(web, "S1", entry, biz!.id)).toMatchObject({ applied: 0, waiting: 1 });
      await apply(web, "S1", out.changes.filter((c) => c.t !== "commission_entries"), biz!.id);
      expect(await web`select error from sync_conflicts`).toEqual([]);
      const [wd] = await web<{ id: number }[]>`select id::int as id from documents where uid = ${doc.uid}`;
      expect(wd!.id).not.toBe(doc.id);
      expect(await web`select source_id::int as d, amount::float as a from commission_entries`).toEqual([{ d: wd!.id, a: 100 }]);
      // the website works the bill out again (a payment taken there): nothing more is given
      expect((await syncDocumentCommissions(webDb as never, as(biz!.id), wd!.id)).changed).toBe(0);
      const given = () => web<{ a: number }[]>`select coalesce(sum(amount), 0)::float as a from commission_entries`;
      expect(await given()).toEqual([{ a: 100 }]);

      // the bill is returned on the website: the commission is taken back, and the PC gets that on its own bill
      await bill(web, biz!.id, "sale_return", `r-${stamp}`, wd!.id);
      await syncDocumentCommissions(webDb as never, as(biz!.id), wd!.id);
      expect(await given()).toEqual([{ a: 0 }]);
      const back = await until(() => collect(web, biz!.id, START, (o) => o !== "S1", 10_000), (x) => x.changes.some((c) => c.t === "commission_entries"));
      await apply(pc, "W", back.changes, pcBid!);
      expect(await pc`select source_id::int as d, sum(amount)::float as a from commission_entries group by 1`).toEqual([{ d: doc.id, a: 0 }]);
      expect(await web`select error from sync_conflicts`).toEqual([]);

      // from an older app: no uid. An entry already here keeps its bill; a new one gets no bill rather than a wrong one
      const { source_uid: _u, ...old } = entry[0]!.r!; void _u;
      const uid = crypto.randomUUID();
      await apply(web, "S1", [{ t: "commission_entries", u: entry[0]!.u, r: old }, { t: "commission_entries", u: uid, r: { ...old, uid } }], biz!.id);
      expect(await web`select error from sync_conflicts`).toEqual([]);
      expect((await web`select source_id::int as d from commission_entries where uid = ${entry[0]!.u}`)[0]!.d).toBe(wd!.id);
      expect(await web`select source_id from commission_entries where uid = ${uid}`).toEqual([{ source_id: null }]);
    } finally {
      await Promise.all([web.end(), pc.end()]);
      const { closeDbs } = await import("../src/lib/db/client").then((m) => m as { closeDbs?: () => Promise<void> });
      await closeDbs?.();
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`);
      await admin.end();
    }
  }, 180_000);
});

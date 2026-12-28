import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";

/**
 * Loyalty between a shop PC and the website: a points entry names its bill by a plain id (loyalty_entries.source_id),
 * which is another bill's id on the other side. It travels with the bill's uid (sync/meta.ts TYPED_REFS), so points
 * earned on the PC are found on the website and never given a second time there. The repair rate travels in the settings.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  for (let n = 0; ; n++) { const v = await fn(); if (ok(v) || n > 100) return v; await new Promise((r) => setTimeout(r, 100)); }
}
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("loyalty sync", () => {
  it("a PC's points land on the right bill on the website and are not earned twice", async () => {
    const stamp = Date.now();
    const names = { web: `bo_lweb_${stamp}`, pc: `bo_lpc_${stamp}` };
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
      const { syncDocumentLoyalty } = await import("../src/lib/services/loyalty");
      const { DEFAULT_LOYALTY, loyaltySettings } = await import("../src/lib/loyalty-config");
      const { drizzle } = await import("drizzle-orm/postgres-js");
      const s = await import("../src/lib/db/schema");
      const webDb = drizzle(web, { schema: s, casing: "snake_case" }), pcDb = drizzle(pc, { schema: s, casing: "snake_case" });
      await Promise.all([migrateDatabase(web), migrateDatabase(pc)]);
      await pc`update sync_meta set value = 'L' where key = 'node'`;
      await setNode(pc, "S1");
      await seedPermissionRegistry(webDb as never); await seedPermissionRegistry(pcDb as never);

      const loyalty = { ...DEFAULT_LOYALTY, repairRate: "own" as const, repairEarnPoints: 2, startedAt: new Date(Date.now() - 3600_000).toISOString() };
      const [biz] = await webDb.insert(s.businesses).values({ name: "Points Shop", enabledModules: { loyalty: true, repair: true }, settings: { loyalty } }).returning();
      await provisionBusiness(webDb as never, biz!.id);
      await webDb.insert(s.contacts).values({ businessId: biz!.id, kind: "customer", displayName: "Asha", mobile: "9800000001" });
      const [wu] = await webDb.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: biz!.id, username: "owner", firstName: "O" }).returning();
      const [wc] = await web<{ id: number }[]>`select id::int as id from contacts where display_name = 'Asha'`;
      // the website already has other bills, so the PC's bill gets a different id there
      for (let i = 0; i < 3; i++) await web`insert into documents (public_id, business_id, type, status, doc_date, created_by, contact_id, grand_total) values (${`w${i}-${stamp}`}, ${biz!.id}, 'sale', 'final', now() - interval '1 year', ${wu!.id}, ${wc!.id}, 0)`;

      const meta = await readMeta(web);
      expect(meta.order.indexOf("documents")).toBeLessThan(meta.order.indexOf("loyalty_entries"));
      // the PC's first copy, without the website's bills (so the ids differ)
      let pcBid: number | null = null;
      for (let pos: typeof SNAP_START | null = SNAP_START; pos; ) {
        const page = await snapshot(web, biz!.id, pos, 1000);
        pcBid = (await apply(pc, "W", page.changes.filter((c) => c.t !== "documents"), pcBid)).businessId;
        pos = page.next;
      }
      const [pb] = await pc<{ settings: Record<string, unknown> }[]>`select settings from businesses`;
      expect(loyaltySettings(pb!.settings)).toMatchObject({ repairRate: "own", repairEarnPoints: 2 });

      // on the PC: a repair bill of 1,000 with one free line, earning 20 points
      const [ids] = await pc<{ c: number; u: number; un: number }[]>`select (select id from contacts where display_name = 'Asha')::int as c, (select id from users limit 1)::int as u, (select id from units limit 1)::int as un`;
      const [prod] = await pc<{ id: number }[]>`insert into products (business_id, name, sku, unit_id, manage_stock) values (${pcBid}, 'Labour', 'LAB', ${ids!.un}, false) returning id::int as id`;
      const [v] = await pc<{ id: number }[]>`insert into variations (business_id, product_id, sku, sell_price_inc, sell_price_exc) values (${pcBid}, ${prod!.id}, 'LAB', 1000, 1000) returning id::int as id`;
      const [doc] = await pc<{ id: number; uid: string }[]>`insert into documents (public_id, business_id, type, sub_type, status, doc_date, finalised_at, created_by, contact_id, subtotal, grand_total) values (${`p-${stamp}`}, ${pcBid}, 'sale', 'repair', 'final', now(), now(), ${ids!.u}, ${ids!.c}, 1000, 1000) returning id::int as id, uid::text`;
      await pc`insert into document_lines (document_id, line_no, product_id, variation_id, quantity, unit_price_exc, unit_price_inc, line_total) values (${doc!.id}, 1, ${prod!.id}, ${v!.id}, 1, 1000, 1000, 1000)`;
      expect((await syncDocumentLoyalty(pcDb as never, pcBid!, doc!.id)).changed).toBe(1);

      const out = await until(() => collect(pc, pcBid!, START, (o) => o === null, 10_000), (x) => x.changes.some((c) => c.t === "loyalty_entries"));
      const entry = out.changes.filter((c) => c.t === "loyalty_entries");
      expect(entry[0]!.r!.source_uid).toBe(doc!.uid);
      // the points before their bill: they wait, then land with it
      expect(await apply(web, "S1", entry, biz!.id)).toMatchObject({ applied: 0, waiting: 1 });
      await apply(web, "S1", out.changes.filter((c) => c.t !== "loyalty_entries"), biz!.id);
      expect(await web`select error from sync_conflicts`).toEqual([]);
      const [wd] = await web<{ id: number }[]>`select id::int as id from documents where uid = ${doc!.uid}`;
      expect(wd!.id).not.toBe(doc!.id);
      expect(await web`select source_id::int as d, points::float as p from loyalty_entries`).toEqual([{ d: wd!.id, p: 20 }]);
      // the website works the bill out again (a payment taken there): nothing more is given
      expect((await syncDocumentLoyalty(webDb as never, biz!.id, wd!.id)).changed).toBe(0);

      // from an older app: no uid. The raw id is not another bill's to take
      const { source_uid: _u, ...old } = entry[0]!.r!; void _u;
      const uid = crypto.randomUUID();
      await apply(web, "S1", [{ t: "loyalty_entries", u: uid, r: { ...old, uid } }], biz!.id);
      expect(await web`select source_id from loyalty_entries where uid = ${uid}`).toEqual([{ source_id: null }]);
      // and it leaves the link of an entry already here alone
      await apply(web, "S1", [{ t: "loyalty_entries", u: entry[0]!.u, r: old }], biz!.id);
      expect((await web`select source_id::int as d from loyalty_entries where uid = ${entry[0]!.u}`)[0]!.d).toBe(wd!.id);
      expect(await web`select error from sync_conflicts`).toEqual([]);
    } finally {
      await Promise.all([web.end(), pc.end()]);
      const { closeDbs } = await import("../src/lib/db/client").then((m) => m as { closeDbs?: () => Promise<void> });
      await closeDbs?.();
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`);
      await admin.end();
    }
  }, 180_000);
});

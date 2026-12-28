import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";

/**
 * Conflicts (docs/18 §9, B3d) between "the website" (W) and "a PC" (S1) that worked apart: the same category made on
 * both is taken as one; the same product with the same SKU arrives with a changed SKU and shows as a duplicate; the
 * same customer (same mobile) shows as a duplicate. Merging the products moves the stock (and the PC's sale below
 * zero), merging the customers moves the PC's bill and the balance; the merge then syncs back to the PC cleanly.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  for (let n = 0; ; n++) { const v = await fn(); if (ok(v) || n > 100) return v; await new Promise((r) => setTimeout(r, 100)); }
}
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("sync conflicts", () => {
  it("duplicates from two nodes: taken as one, renamed, merged, synced back", async () => {
    const stamp = Date.now();
    const names = { web: `bo_cweb_${stamp}`, pc: `bo_cpc_${stamp}` };
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    for (const n of Object.values(names)) await admin.unsafe(`create database ${n}`);
    process.env.DATABASE_URL = dbUrl(names.web);
    process.env.DATABASE_DIRECT_URL = dbUrl(names.web);
    const web = postgres(dbUrl(names.web), { max: 2, onnotice: () => {} });
    const pc = postgres(dbUrl(names.pc), { max: 2, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { setNode } = await import("../src/lib/sync/node");
      const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
      const { getControlDb } = await import("../src/lib/db/client");
      const { apply, collect, snapshot, logPosition, SNAP_START, START } = await import("../src/lib/sync/engine");
      const { duplicateGroups, oversold, mergeProductsTx, mergeCustomersTx, syncIssues, dismissDuplicate } = await import("../src/lib/services/duplicates");
      const { customerBalanceSql } = await import("../src/lib/services/customer-balance");
      const { receiveStock, issueStock } = await import("../src/lib/services/stock");
      const { drizzle } = await import("drizzle-orm/postgres-js");
      const { sql } = await import("drizzle-orm");
      const s = await import("../src/lib/db/schema");

      await migrateDatabase(web);
      await migrateDatabase(pc);
      await pc`update sync_meta set value = 'L' where key = 'node'`;
      await setNode(pc, "S1");
      const db = await getControlDb();
      await seedPermissionRegistry(db as never);
      await seedPermissionRegistry(drizzle(pc, { schema: s, casing: "snake_case" }) as never); // the desktop boot does this
      const [biz] = await db.insert(s.businesses).values({ name: "Two Counters" }).returning();
      const bid = biz!.id;
      await provisionBusiness(db as never, bid);
      await db.insert(s.locations).values({ businessId: bid, name: "Shop" });
      await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: bid, username: "owner", firstName: "O" });
      const from = await logPosition(web);
      let pcBid: number | null = null;
      for (let pos: typeof SNAP_START | null = SNAP_START; pos; ) {
        const page = await snapshot(web, bid, pos, 500);
        pcBid = (await apply(pc, "W", page.changes, pcBid)).businessId;
        pos = page.next;
      }

      // apart: the same category, product (same SKU) and customer (same mobile, written differently) on both
      const make = async (q: postgres.Sql, b: number, who: string, mobile: string, opening: string) => {
        const [unit] = await q<{ id: string }[]>`select id::text from units where business_id = ${b} order by id limit 1`;
        const [cat] = await q<{ id: string }[]>`insert into categories (business_id, name) values (${b}, 'Drinks') returning id::text`;
        const [p] = await q<{ id: string; uid: string }[]>`insert into products (business_id, name, sku, unit_id, category_id) values (${b}, 'Lemon Soda', '0001', ${unit!.id}, ${cat!.id}) returning id::text, uid::text`;
        const [v] = await q<{ id: string }[]>`insert into variations (business_id, product_id, sku) values (${b}, ${p!.id}, '0001') returning id::text`;
        const [c] = await q<{ id: string; uid: string }[]>`insert into contacts (business_id, kind, display_name, mobile, opening_balance) values (${b}, 'customer', ${who}, ${mobile}, ${opening}) returning id::text, uid::text`;
        return { cat: cat!.id, product: p!, variation: v!.id, contact: c! };
      };
      const W = await make(web, bid, "Ravi", "9876543210", "20");
      const P = await make(pc, pcBid!, "Ravi K", "+91 98765 43210", "50");

      // the PC uploads
      const up = await until(() => collect(pc, pcBid!, START, (o) => o === null, 10_000), (x) => x.changes.some((c) => c.t === "contacts"));
      const r1 = await apply(web, "S1", up.changes, bid);
      expect(r1.conflicts).toBe(0); // nothing refused
      expect(r1.waiting).toBe(0);
      // the category is taken as the website's own; the PC's product lands in it
      expect((await web`select count(*)::int as n from categories where business_id = ${bid} and name = 'Drinks'`)[0]!.n).toBe(1);
      const [pOnWeb] = await web<{ id: string; sku: string; category_id: string }[]>`select id::text, sku, category_id::text from products where uid = ${P.product.uid}`;
      expect(pOnWeb).toEqual({ id: expect.any(String), sku: "0001-S1", category_id: W.cat });
      expect((await web`select sku from variations where product_id = ${pOnWeb!.id}`)[0]!.sku).toBe("0001-S1");
      const wdb = drizzle(web, { schema: s, casing: "snake_case" });
      const issues = await syncIssues(wdb as never, bid);
      expect(issues.filter((i) => !i.resolved).map((i) => [i.tbl, i.kind]).sort()).toEqual([["products", "renamed"], ["variations", "renamed"]]);
      expect(issues.find((i) => i.tbl === "categories")).toMatchObject({ kind: "merged", resolved: true, name: "Drinks" });
      expect(issues.find((i) => i.tbl === "products")!.error).toMatch(/SKU "0001" of "Lemon Soda" is already used here — saved as "0001-S1"/);

      // both show as possible duplicates
      const groups = await duplicateGroups(wdb as never, bid);
      expect(groups.map((g) => [g.kind, g.items.length]).sort()).toEqual([["customer", 2], ["product", 2]]);
      const cOnWeb = (await web<{ id: string }[]>`select id::text from contacts where uid = ${P.contact.uid}`)[0]!.id;

      // stock: the PC's product has 5 in; the website's sold 2 it didn't have (each counter sold what it saw)
      const [loc] = await web<{ id: string }[]>`select id::text from locations where business_id = ${bid} limit 1`;
      const [user] = await web<{ id: string }[]>`select id::text from users where business_id = ${bid} limit 1`;
      const moveDoc = async (type: string, productId: string, variationId: string, qty: string) => {
        const [d] = await web<{ id: string }[]>`insert into documents (public_id, business_id, type, status, doc_date, location_id, created_by) values (${`${type}-${productId}-${stamp}`}, ${bid}, ${type}, 'final', now(), ${loc!.id}, ${user!.id}) returning id::text`;
        const [l] = await web<{ id: string }[]>`insert into document_lines (document_id, line_no, product_id, variation_id, quantity, unit_price_exc, unit_price_inc, line_total) values (${d!.id}, 1, ${productId}, ${variationId}, ${qty}, '10', '10', '0') returning id::text`;
        return { businessId: bid, locationId: Number(loc!.id), productId: Number(productId), variationId: Number(variationId), documentId: Number(d!.id), documentLineId: Number(l!.id), movedAt: new Date(), createdBy: Number(user!.id) };
      };
      const pVarOnWeb = (await web<{ id: string }[]>`select id::text from variations where product_id = ${pOnWeb!.id}`)[0]!.id;
      // the two documents are made before the transaction opens: moveDoc uses another connection, which a database
      // with one session (the tablet's, docs/24 §3) would keep waiting until this transaction ended
      const openingDoc = await moveDoc("opening_stock", pOnWeb!.id, pVarOnWeb, "5");
      const saleDoc = await moveDoc("sale", W.product.id, W.variation, "2");
      await wdb.transaction(async (tx) => {
        await receiveStock(tx, { ...openingDoc, type: "opening", qty: "5", unitCost: "10" });
        await issueStock(tx, { ...saleDoc, type: "sale", qty: "2", allowNegative: true });
      });
      expect((await oversold(wdb as never, bid)).map((o) => [o.product, o.qty])).toEqual([["Lemon Soda", "-2.0000"]]);
      // a bill the PC made for its customer (it belongs to S1 — only the merge may re-point it)
      const [bill] = await web<{ id: string }[]>`insert into documents (public_id, business_id, type, status, doc_date, created_by, grand_total, contact_id, origin_node)
        values (${`b-${stamp}`}, ${bid}, 'sale', 'final', now(), ${user!.id}, '100', ${cOnWeb}, 'S1') returning id::text`;
      await expect(web`update documents set contact_id = ${W.contact.id} where id = ${bill!.id}`).rejects.toThrow(/SYNC_OWNER:S1/);

      // "not duplicates" hides a group; merging folds the rest
      const ctx = { businessId: bid, userId: Number(user!.id), fyStartMonth: 4 };
      await wdb.transaction((tx) => dismissDuplicate(tx, bid, groups.find((g) => g.kind === "customer")!.key));
      expect((await duplicateGroups(wdb as never, bid)).map((g) => g.kind)).toEqual(["product"]);
      await wdb.transaction((tx) => mergeProductsTx(tx, ctx, Number(W.product.id), Number(pOnWeb!.id)));
      await wdb.transaction((tx) => mergeCustomersTx(tx, ctx, Number(W.contact.id), Number(cOnWeb)));
      const lv = await web<{ v: string; q: string }[]>`select variation_id::text as v, qty_on_hand::text as q from stock_levels where variation_id in (${W.variation}, ${pVarOnWeb}) order by 1`;
      expect(Object.fromEntries(lv.map((l) => [l.v, l.q]))).toEqual({ [W.variation]: "3.0000", [pVarOnWeb]: "0.0000" });
      expect(await oversold(wdb as never, bid)).toEqual([]);
      expect((await web`select deleted_at is not null as gone from products where id = ${pOnWeb!.id}`)[0]!.gone).toBe(true);
      expect((await web`select count(*)::int as n from documents where business_id = ${bid} and type = 'stock_adjustment' and meta->>'kind' = 'merge'`)[0]!.n).toBe(1);
      expect((await web`select contact_id::text as c from documents where id = ${bill!.id}`)[0]!.c).toBe(W.contact.id);
      const [bal] = await wdb.execute<{ b: string }>(sql`select ${customerBalanceSql(Number(W.contact.id))}::text as b`);
      expect(Number(bal!.b)).toBe(170); // 20 + 50 opening + the 100 bill
      expect(await duplicateGroups(wdb as never, bid)).toEqual([]);
      expect((await web`select count(*)::int as n from audit_logs where action = 'merged'`)[0]!.n).toBe(2);

      // back to the PC: the merge lands as plain rows — the website's product keeps its SKU, nothing refused
      const down = await until(() => collect(web, bid, from, (o) => o !== "S1", 10_000), (x) => x.changes.some((c) => c.t === "documents" && c.r?.meta && (c.r.meta as { kind?: string }).kind === "merge")
        && x.changes.some((c) => c.t === "contacts" && c.u === P.contact.uid && c.r?.deleted_at != null));
      const r2 = await apply(pc, "W", down.changes, pcBid);
      expect(await pc`select tbl, error from sync_conflicts where kind = 'rejected'`).toEqual([]);
      expect(r2.waiting).toBe(0);
      expect((await pc`select sku, deleted_at is null as live from products where uid = ${W.product.uid}`)[0]).toEqual({ sku: "0001", live: true });
      expect((await pc`select deleted_at is not null as gone from products where uid = ${P.product.uid}`)[0]!.gone).toBe(true);
      expect((await pc`select count(*)::int as n from categories where name = 'Drinks'`)[0]!.n).toBe(1); // the website's is taken as the PC's own
      const [pcLevel] = await pc<{ q: string }[]>`select sl.qty_on_hand::text as q from stock_levels sl join variations v on v.id = sl.variation_id join products p on p.id = v.product_id where p.uid = ${W.product.uid}`;
      expect(pcLevel!.q).toBe("3.0000");
      expect((await pc`select deleted_at is not null as gone from contacts where uid = ${P.contact.uid}`)[0]!.gone).toBe(true);
    } finally {
      await web.end(); await pc.end();
      await new Promise((r) => setTimeout(r, 300));
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 180_000);
});

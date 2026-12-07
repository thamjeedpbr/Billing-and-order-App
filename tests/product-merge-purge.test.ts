import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";

/**
 * Settings › Conflicts "Merge and delete" (services/duplicates.ts mergeProductsTx purge): the duplicate's stock and
 * its history (bill lines, stock movements, batches) move to the kept product, and the duplicate is deleted for good.
 * Runs on a database of its own (TEST_DATABASE_URL's server).
 */
const url = process.env.TEST_DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("product merge and delete", () => {
  it("moves stock and history to the kept product, then deletes the other", async () => {
    const name = `bo_purge_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    const q = postgres(dbUrl(name), { max: 2, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
      const { getControlDb } = await import("../src/lib/db/client");
      const { duplicateGroups, mergeProductsTx } = await import("../src/lib/services/duplicates");
      const { receiveStock, issueStock } = await import("../src/lib/services/stock");
      const { drizzle } = await import("drizzle-orm/postgres-js");
      const s = await import("../src/lib/db/schema");
      await migrateDatabase(q);
      const db = await getControlDb();
      await seedPermissionRegistry(db as never);
      const [biz] = await db.insert(s.businesses).values({ name: "Shop" }).returning();
      const bid = biz!.id;
      await provisionBusiness(db as never, bid);
      const [loc] = await q<{ id: string }[]>`insert into locations (business_id, name) values (${bid}, 'Shop') returning id::text`;
      const [user] = await q<{ id: string }[]>`insert into users (auth_user_id, business_id, username, first_name) values (${crypto.randomUUID()}, ${bid}, 'owner', 'O') returning id::text`;
      const [unit] = await q<{ id: string }[]>`select id::text from units where business_id = ${bid} order by id limit 1`;
      const make = async (sku: string, barcode: string) => {
        const [p] = await q<{ id: string }[]>`insert into products (business_id, name, sku, unit_id) values (${bid}, 'Cleaner 650ml', ${sku}, ${unit!.id}) returning id::text`;
        const [v] = await q<{ id: string }[]>`insert into variations (business_id, product_id, sku, barcode) values (${bid}, ${p!.id}, ${sku}, ${barcode}) returning id::text`;
        await q`insert into variation_prices (variation_id, price_group_id, price_inc) select ${v!.id}, id, 5 from price_groups where business_id = ${bid} limit 1`.catch(() => {});
        return { p: p!.id, v: v!.id };
      };
      const keep = await make("A1", "111"), dup = await make("A2", "222"), ledger = await make("A3", "333");
      const wdb = drizzle(q, { schema: s, casing: "snake_case" });
      const moveDoc = async (type: string, x: { p: string; v: string }, qty: string) => {
        const [d] = await q<{ id: string }[]>`insert into documents (public_id, business_id, type, status, doc_date, location_id, created_by) values (${`${type}-${x.p}-${name}`}, ${bid}, ${type}, 'final', now(), ${loc!.id}, ${user!.id}) returning id::text`;
        const [l] = await q<{ id: string }[]>`insert into document_lines (document_id, line_no, product_id, variation_id, quantity, unit_price_exc, unit_price_inc, line_total) values (${d!.id}, 1, ${x.p}, ${x.v}, ${qty}, '10', '10', '0') returning id::text`;
        return { businessId: bid, locationId: Number(loc!.id), productId: Number(x.p), variationId: Number(x.v), documentId: Number(d!.id), documentLineId: Number(l!.id), movedAt: new Date(), createdBy: Number(user!.id) };
      };
      // `dup` is only on a quotation (no stock history); `ledger` has 5 received; the kept one 3
      const quote = await moveDoc("quotation", dup, "2");
      const o1 = await moveDoc("opening_stock", ledger, "5"), o2 = await moveDoc("opening_stock", keep, "3");
      await wdb.transaction(async (tx) => {
        await receiveStock(tx, { ...o1, type: "opening", qty: "5", unitCost: "10" });
        await receiveStock(tx, { ...o2, type: "opening", qty: "3", unitCost: "10" });
      });
      expect((await duplicateGroups(wdb as never, bid)).length).toBe(1);
      const ctx = { businessId: bid, userId: Number(user!.id), fyStartMonth: 4 };

      // no stock history: deleted for good, its quotation line now names the kept product
      expect(await wdb.transaction((tx) => mergeProductsTx(tx, ctx, Number(keep.p), Number(dup.p), { purge: true }))).toEqual({ intoId: Number(keep.p), deleted: true });
      expect((await q`select count(*)::int as n from products where id = ${dup.p}`)[0]!.n).toBe(0);
      expect((await q`select count(*)::int as n from variations where product_id = ${dup.p}`)[0]!.n).toBe(0);
      expect((await q`select product_id::text as p, variation_id::text as v from document_lines where document_id = ${quote.documentId}`)[0]).toEqual({ p: keep.p, v: keep.v });
      expect((await q`select barcode from variations where product_id = ${keep.p}`)[0]!.barcode).toBe("111");

      // stock history (append-only ledger): merged and hidden, its stock moved on an adjustment
      expect(await wdb.transaction((tx) => mergeProductsTx(tx, ctx, Number(keep.p), Number(ledger.p), { purge: true }))).toEqual({ intoId: Number(keep.p), deleted: false });
      expect((await q`select deleted_at is not null as gone from products where id = ${ledger.p}`)[0]!.gone).toBe(true);
      const [lv] = await q<{ q: string }[]>`select sum(qty_on_hand)::text as q from stock_levels where variation_id = ${keep.v}`;
      expect(Number(lv!.q)).toBe(8);
      expect(await duplicateGroups(wdb as never, bid)).toEqual([]);
      expect((await q`select action from audit_logs where action like 'merged%' order by id`).map((r) => r.action)).toEqual(["merged_deleted", "merged"]);
    } finally {
      await q.end();
      await new Promise((r) => setTimeout(r, 300));
      await admin.unsafe(`drop database if exists ${name} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 120_000);
});

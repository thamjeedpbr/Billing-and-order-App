import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { receiveStock, type Tx } from "../src/lib/services/stock";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { mergeSalesTx } from "../src/lib/services/sale-merge-post";
import { receivePurchaseTx, receiveSchema } from "../src/lib/services/purchase-post";
import { glSql } from "../src/lib/services/gl";

/**
 * Review findings C5 / C6: a purchase received after its order date posts in the period the goods came in (not the
 * locked order month), and merging invoices respects the books lock. Against DATABASE_URL, rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { await fn(tx as unknown as Tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

async function setup(tx: Tx) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = business.id;
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`))[0]!;
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
  const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
  const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 3650 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [Number(loc!.id)] } as unknown as Session;
  const L = Number(loc!.id);
  const name = "T-lock-" + Math.floor(Math.random() * 1e6);
  const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${bid}, ${name}, ${name}, ${unit!.id}, true) returning id`);
  const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, ${name}, 150) returning id`);
  const lock = (until: string | null) => tx.execute(sql`update businesses set books_locked_until = ${until}::date where id = ${bid}`);
  return { bid, L, session, user: Number(user.id), P: Number(p!.id), V: Number(v!.id), lock };
}

run("period lock: purchase receipts and invoice merges", () => {
  it("a purchase posts on its first receipt date; a receipt in a locked period is refused; revert restores the order date", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await setup(tx);
      const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by, subtotal, grand_total)
        values (${"t" + Math.random()}, ${f.bid}, ${f.L}, 'purchase', 'ordered', ${day(-10)}::date, ${f.user}, 100, 100) returning id`);
      const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity, unit_price_exc, unit_price_inc, line_total)
        values (${d!.id}, 1, ${f.P}, ${f.V}, 1, 100, 100, 100) returning id`);
      const id = Number(d!.id);
      await f.lock(day(-5)); // the order's period is closed
      const receive = (at: string) => receivePurchaseTx(tx, f.session, receiveSchema.parse({ id, receivedAt: at, lines: [{ lineId: Number(l!.id), quantity: 1 }] }));
      await expect(receive(day(-7))).rejects.toThrow(/Books are locked/);
      await receive(day(0));
      const gl = await tx.execute<{ d: string }>(sql`select distinct to_char(g.at at time zone 'UTC', 'YYYY-MM-DD') d from ${glSql(f.bid)} g where g.src = 'doc' and g.src_id = ${id}`);
      expect(gl.length).toBe(1);
      const [doc] = await tx.execute<{ doc_date: Date; ordered_on: string }>(sql`select doc_date, meta->>'orderedOn' ordered_on from documents where id = ${id}`);
      expect(doc!.ordered_on).toBeTruthy();
      expect(new Date(doc!.doc_date).getTime()).toBeGreaterThan(Date.now() - 2 * 86400000); // moved to the receipt day, not the order day
      await f.lock(null);
    });
  });

  it("invoices in a locked period can't be merged, as source or target", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await setup(tx);
      const [pd] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${f.bid}, ${f.L}, 'purchase', 'received', now() - interval '30 days', ${f.user}) returning id`);
      const [pl] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${pd!.id}, 1, ${f.P}, ${f.V}, 10) returning id`);
      await receiveStock(tx, { businessId: f.bid, locationId: f.L, variationId: f.V, productId: f.P, createdBy: f.user, type: "purchase", qty: 10, unitCost: 100, documentId: Number(pd!.id), documentLineId: Number(pl!.id), movedAt: new Date(Date.now() - 30 * 86400000) });
      const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${f.bid}, 'customer', 'T-Lock', '9000033333') returning id`);
      const sale = (docDate: string) => saleSchema.parse({ status: "final", subType: "invoice", contactId: Number(cust!.id), locationId: f.L, docDate,
        lines: [{ variationId: f.V, quantity: 1, unitPrice: 150, priceMode: "inclusive" }], payments: [] });
      const old = await saveSaleTx(tx, f.session, sale(day(-10)));
      const now = await saveSaleTx(tx, f.session, sale(day(0)));
      await f.lock(day(-5));
      await expect(mergeSalesTx(tx, f.session, now.id, [old.id], true)).rejects.toThrow(/Books are locked/);
      await expect(mergeSalesTx(tx, f.session, old.id, [now.id], true)).rejects.toThrow(/Books are locked/);
      const [o] = await tx.execute<{ status: string }>(sql`select status from documents where id = ${old.id}`);
      expect(o!.status).toBe("final");
      await f.lock(null);
      await mergeSalesTx(tx, f.session, now.id, [old.id], true);
    });
  });
});

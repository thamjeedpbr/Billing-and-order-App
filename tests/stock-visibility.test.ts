import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";

/**
 * What the screens say about stock: a purchase of an item that doesn't track stock names it (and the purchase page lists
 * it), a product import that turns Track stock on brings past purchases in once, and stock history shows the batches each
 * sale took from. One transaction, rolled back.
 */
const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<object>()), getDb: async () => h.tx }));
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<object>()), assertServerSession: () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { createPurchaseTx, headerSchema } from "../src/lib/services/purchase-post";
import { getPurchase } from "../src/lib/services/purchases";
import { importOptionsSchema, importProducts } from "../src/lib/services/product-import";
import { stockHistory } from "../src/lib/services/inventory";
import { issueStock, reverseDocumentStock } from "../src/lib/services/stock";

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function setup(fn: (c: Awaited<ReturnType<typeof world>>) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { h.tx = tx; await fn(await world(tx)); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}
async function world(tx: Tx) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const B = business.id;
  const id = async (q: ReturnType<typeof sql>) => Number((await tx.execute<{ id: number }>(q))[0]!.id);
  const L = await id(sql`select id from locations where business_id = ${B} and deleted_at is null order by id limit 1`);
  const U = await id(sql`select id from users where business_id = ${B} order by id limit 1`);
  const unit = await id(sql`select id from units where business_id = ${B} order by id limit 1`);
  const S = await id(sql`insert into contacts (business_id, kind, display_name, mobile) values (${B}, 'supplier', 'SV-Supplier', '9000077123') returning id`);
  const user = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, U) }))!;
  const session = { user: { ...user, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
  const product = async (name: string, manage: boolean) => {
    const p = await id(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${B}, ${name}, ${name}, ${unit}, ${manage}) returning id`);
    return { p, v: await id(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${B}, ${p}, ${name}, 60) returning id`) };
  };
  const buy = (lines: Array<{ v: number; q: number; price: number }>, docDate: string) => createPurchaseTx(tx, session,
    headerSchema.parse({ contactId: S, locationId: L, docDate, receiveNow: true, lines: lines.map((l) => ({ variationId: l.v, quantity: l.q, unitPrice: l.price })) }), { amount: 0, paymentMethodId: null, accountId: null, referenceNo: null });
  let n = 0;
  const sell = async (x: { p: number; v: number }, qty: number, allowNegative = false) => {
    const documentId = await id(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${`sv-${Date.now()}-${++n}`}, ${B}, ${L}, 'sale', 'final', now(), ${U}) returning id`);
    const documentLineId = await id(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${documentId}, 1, ${x.p}, ${x.v}, ${qty}) returning id`);
    await issueStock(tx, { businessId: B, locationId: L, variationId: x.v, productId: x.p, documentId, documentLineId, movedAt: new Date(), createdBy: U, type: "sale", qty, allowNegative });
    return documentId;
  };
  const level = async (v: number) => Number((await tx.execute<{ q: string }>(sql`select coalesce(sum(qty_on_hand), 0) q from stock_levels where variation_id = ${v}`))[0]!.q);
  return { tx, B, L, U, session, product, buy, sell, level };
}

run("stock: what the screens say", () => {
  it("a purchase names the items it could not add to stock", async () => {
    await setup(async ({ session, product, buy, level }) => {
      const off = await product("SV-Off", false), on = await product("SV-On", true);
      const r = await buy([{ v: off.v, q: 36, price: 5 }, { v: on.v, q: 4, price: 5 }], "2026-12-20");
      expect(r).toMatchObject({ received: true, untracked: ["SV-Off"] });
      expect([await level(off.v), await level(on.v)]).toEqual([0, 4]);
      const page = (await getPurchase(session, r.id))!;
      expect(page.lines.map((l) => [l.productName, l.notInStock, l.manageStock])).toEqual([["SV-Off", true, false], ["SV-On", false, true]]);
      expect((await buy([{ v: on.v, q: 1, price: 5 }], "2026-12-20")).untracked).toBeUndefined();
    });
  }, 60000);

  it("import turning Track stock on brings past purchases in, once", async () => {
    await setup(async ({ tx, session, product, buy, level }) => {
      const off = await product("SV-IMP", false);
      await buy([{ v: off.v, q: 10, price: 5 }], "2026-12-20");
      const go = (manage_stock: string) => importProducts(tx, session, [{ sku: "SV-IMP", manage_stock }], importOptionsSchema.parse({ locationId: null, updateExisting: true }));
      expect((await go("")).stockAdded).toBeNull();
      expect(await level(off.v)).toBe(0);
      expect((await go("yes")).stockAdded).toEqual({ products: 1, purchases: 1, qty: "10" });
      expect(await level(off.v)).toBe(10);
      expect((await go("yes")).stockAdded).toBeNull();
      expect(await level(off.v)).toBe(10);
    });
  }, 60000);

  it("stock history shows the batches each sale took from", async () => {
    await setup(async ({ tx, B, U, L, session, product, buy, sell }) => {
      const x = await product("SV-FIFO", true);
      const a = await buy([{ v: x.v, q: 10, price: 5 }], "2026-12-01"), b = await buy([{ v: x.v, q: 10, price: 7 }], "2026-12-10");
      const first = await sell(x, 12);
      const hist = async (v: number) => (await stockHistory(session, { variationId: v, locationId: L })).rows;
      const sale = (await hist(x.v)).find((r) => r.m.documentId === first)!;
      expect(sale.batches.map((t) => [t.docNo, t.qty])).toEqual([[a.docNo, "10"], [b.docNo, "2"]]);
      expect((await hist(x.v)).filter((r) => r.m.type === "purchase").every((r) => r.batches.length === 0)).toBe(true);
      // cancelled: the batches took their units back
      await reverseDocumentStock(tx, first, { businessId: B, createdBy: U });
      expect((await hist(x.v)).flatMap((r) => r.batches)).toEqual([]);

      // sold below zero after an earlier batch: the next purchase covers it, listed once though the cost correction adds rows
      const y = await product("SV-NEG", true);
      await buy([{ v: y.v, q: 2, price: 5 }], "2026-12-01");
      const over = await sell(y, 5, true);
      const c = await buy([{ v: y.v, q: 10, price: 9 }], "2026-12-12");
      const rows = (await hist(y.v)).filter((r) => r.m.documentId === over);
      expect(rows.length).toBeGreaterThan(1);
      expect(rows.filter((r) => r.batches.length).length).toBe(1);
      expect(rows.flatMap((r) => r.batches).map((t) => t.qty)).toEqual(["2", "3"]);
      expect(rows.flatMap((r) => r.batches)[1]!.docNo).toBe(c.docNo);
    });
  }, 60000);
});

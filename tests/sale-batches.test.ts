import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { lineBatchPicks, receiveStock } from "../src/lib/services/stock";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";

/**
 * "Select batch" on a normal sale: a line takes exact quantities from the batches it names instead of oldest first;
 * wrong totals, too much from a batch and a missing permission are refused; editing the bill keeps its batches.
 * Against DATABASE_URL in one transaction that is rolled back; skipped without a DB.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("sale: select batch", () => {
  it("takes picked batches exactly, refuses bad picks, keeps them on edit", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${business.id} and deleted_at is null order by id limit 1`);
        const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${business.id} order by id limit 1`))[0]!;
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
        const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${business.id} limit 1`);
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${business.id} and kind = 'cash' and deleted_at is null limit 1`);
        const all = new Set(PERMISSIONS.map((p) => p.key));
        const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: all, denied: new Set<string>(), locationIds: [Number(loc!.id)] } as unknown as Session;
        const L = Number(loc!.id);

        // Coke: old batch 100 @ 28 (10 Nov), new batch 1000 @ 30 (1 Dec)
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, 'T-coke', 'T-COKE', ${unit!.id}, true) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, 'T-COKE', 40) returning id`);
        const layer = async (qty: number, cost: number, at: string) => {
          const [pd] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${business.id}, ${L}, 'purchase', 'received', ${at}::timestamptz, ${user.id}) returning id`);
          const [pl] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${pd!.id}, 1, ${p!.id}, ${v!.id}, ${qty}) returning id`);
          await receiveStock(tx, { businessId: business.id, locationId: L, variationId: Number(v!.id), productId: Number(p!.id), createdBy: Number(user.id), type: "purchase", qty, unitCost: cost, documentId: Number(pd!.id), documentLineId: Number(pl!.id), movedAt: new Date(at) });
          return Number((await tx.execute<{ id: number }>(sql`select id from stock_layers where source_line_id = ${pl!.id}`))[0]!.id);
        };
        const oldB = await layer(100, 28, "2026-11-10T10:00:00Z");
        const newB = await layer(1000, 30, "2026-12-01T10:00:00Z");
        const left = async (id: number) => Number((await tx.execute<{ q: string }>(sql`select qty_remaining q from stock_layers where id = ${id}`))[0]!.q);
        const took = async (docId: number) => (await tx.execute<{ layer_id: number; q: string }>(sql`select a.layer_id, sum(a.quantity) q from stock_layer_allocations a join document_lines dl on dl.id = a.document_line_id where dl.document_id = ${docId} group by a.layer_id order by a.layer_id`)).map((r) => [Number(r.layer_id), Number(r.q)]);
        const sale = (qty: number, batches?: Array<{ layerId: number; qty: number }>, id: number | null = null) => saleSchema.parse({
          id, status: "final", subType: "invoice", contactId: null, locationId: L, docDate: null,
          lines: [{ variationId: Number(v!.id), quantity: qty, unitPrice: 40, priceMode: "inclusive", batches }],
          payments: id ? [] : [{ paymentMethodId: Number(cash!.id), accountId: null, amount: qty * 40 }],
        });

        // Auto: oldest first — 100 old + 50 new
        const a = await saveSaleTx(tx, session, sale(150));
        expect(await took(a.id)).toEqual([[oldB, 100], [newB, 50]]);

        // Picked: all 150 from the new batch, at its cost
        const b = await saveSaleTx(tx, session, sale(150, [{ layerId: newB, qty: 150 }]));
        expect(await took(b.id)).toEqual([[newB, 150]]);
        expect(await left(newB)).toBe(800);
        const [mv] = await tx.execute<{ c: string }>(sql`select unit_cost c from stock_movements where document_id = ${b.id}`);
        expect(Number(mv!.c)).toBe(30);

        // Refused: picks that do not add up to the line, more than a batch holds, and without sale.choose_batch
        await expect(saveSaleTx(tx, session, sale(10, [{ layerId: newB, qty: 5 }]))).rejects.toThrow(/add up/);
        await expect(saveSaleTx(tx, session, sale(900, [{ layerId: newB, qty: 900 }]))).rejects.toThrow(/only 800 left/);
        const noPick = { ...session, permissions: new Set([...all].filter((k) => k !== "sale.choose_batch")) } as Session;
        await expect(saveSaleTx(tx, noPick, sale(5, [{ layerId: newB, qty: 5 }]))).rejects.toThrow(/sale\.choose_batch/);
        expect(await left(newB)).toBe(800); // the refused saves took nothing

        // Editing bill b with the batches it took keeps them (the edit screen sends lineBatchPicks back)
        const picks = await lineBatchPicks(tx, business.id, b.id);
        const kept = [...picks.values()][0]!.map((x) => ({ layerId: x.layerId, qty: Number(x.qty) }));
        expect(kept).toEqual([{ layerId: newB, qty: 150 }]);
        await saveSaleTx(tx, session, sale(150, kept, b.id));
        expect(await took(b.id)).toEqual([[newB, 150]]);
        expect(await left(oldB)).toBe(0);
        expect(await left(newB)).toBe(800);

        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 60000);
});

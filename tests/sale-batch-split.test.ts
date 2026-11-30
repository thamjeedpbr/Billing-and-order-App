import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { lineBatchPicks, receiveStock } from "../src/lib/services/stock";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { createPurchaseTx, headerSchema } from "../src/lib/services/purchase-post";
import { createInvestorTx, investorSchema, lockSchema, moveLockTx } from "../src/lib/services/investors";
import { dealMoney, dealSchema, payWithInvestorsTx } from "../src/lib/services/investment-deals";

vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));

/**
 * Split a sale line across batches (ported from PR 76 onto the one-batch pick): the line takes exactly what it names
 * from each batch instead of oldest first; wrong totals, too much from a batch and a missing permission are refused;
 * editing the bill keeps the split; the part taken from an investors' batch goes on their deal. Rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("sale: split a line across batches", () => {
  it("takes the split exactly, refuses bad splits, keeps it on edit, credits the deal", async () => {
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
        const L = Number(loc!.id), CASH = Number(cash!.id);
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: business.timeZone ?? "Asia/Kolkata" }).format(new Date());

        const product = async (sku: string) => {
          const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, ${sku}, ${sku}, ${unit!.id}, true) returning id`);
          const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, ${sku}, 40) returning id`);
          return { P: Number(p!.id), V: Number(v!.id) };
        };
        const { P, V } = await product("T-COKE-SPLIT");
        const layer = async (qty: number, cost: number, at: string) => {
          const [pd] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${business.id}, ${L}, 'purchase', 'received', ${at}::timestamptz, ${user.id}) returning id`);
          const [pl] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${pd!.id}, 1, ${P}, ${V}, ${qty}) returning id`);
          await receiveStock(tx, { businessId: business.id, locationId: L, variationId: V, productId: P, createdBy: Number(user.id), type: "purchase", qty, unitCost: cost, documentId: Number(pd!.id), documentLineId: Number(pl!.id), movedAt: new Date(at) });
          return Number((await tx.execute<{ id: number }>(sql`select id from stock_layers where source_line_id = ${pl!.id}`))[0]!.id);
        };
        const oldB = await layer(100, 28, "2026-11-10T10:00:00Z");
        const midB = await layer(200, 29, "2026-11-20T10:00:00Z");
        const newB = await layer(1000, 30, "2026-11-25T10:00:00Z");
        const left = async (id: number) => Number((await tx.execute<{ q: string }>(sql`select qty_remaining q from stock_layers where id = ${id}`))[0]!.q);
        const took = async (docId: number) => (await tx.execute<{ layer_id: number; q: string }>(sql`select a.layer_id, sum(a.quantity) q from stock_layer_allocations a join document_lines dl on dl.id = a.document_line_id where dl.document_id = ${docId} group by a.layer_id order by a.layer_id`)).map((r) => [Number(r.layer_id), Number(r.q)]);
        const sale = (v: number, qty: number, batches?: Array<{ layerId: number; qty: number }>, id: number | null = null) => saleSchema.parse({
          id, status: "final", subType: "invoice", contactId: null, locationId: L, docDate: null,
          lines: [{ variationId: v, quantity: qty, unitPrice: 40, priceMode: "inclusive", batches }],
          payments: id ? [] : [{ paymentMethodId: CASH, accountId: null, amount: qty * 40 }],
        });

        // oldest first: 100 old + 50 mid
        const a = await saveSaleTx(tx, session, sale(V, 150));
        expect(await took(a.id)).toEqual([[oldB, 100], [midB, 50]]);

        // split: 20 from mid + 100 from new, at their costs; the bill remembers line 1 was split
        const b = await saveSaleTx(tx, session, sale(V, 120, [{ layerId: midB, qty: 20 }, { layerId: newB, qty: 100 }]));
        expect(await took(b.id)).toEqual([[midB, 20], [newB, 100]]);
        const [mv] = await tx.execute<{ c: string }>(sql`select unit_cost c from stock_movements where document_id = ${b.id}`);
        expect(Number(mv!.c)).toBeCloseTo((20 * 29 + 100 * 30) / 120, 4);
        const [bm] = await tx.execute<{ split: number[] }>(sql`select meta->'batchSplit' as split from documents where id = ${b.id}`);
        expect(bm!.split).toEqual([1]);

        // refused: a split that doesn't add up, more than a batch holds, and without sale.choose_batch
        await expect(saveSaleTx(tx, session, sale(V, 10, [{ layerId: midB, qty: 4 }, { layerId: newB, qty: 5 }]))).rejects.toThrow(/add up/);
        await expect(saveSaleTx(tx, session, sale(V, 1000, [{ layerId: midB, qty: 200 }, { layerId: newB, qty: 800 }]))).rejects.toThrow(/only 130 left/);
        const noKey = { ...session, permissions: new Set([...all].filter((k) => k !== "sale.choose_batch")) } as Session;
        await expect(saveSaleTx(tx, noKey, sale(V, 2, [{ layerId: midB, qty: 1 }, { layerId: newB, qty: 1 }]))).rejects.toThrow(/sale\.choose_batch/);
        expect([await left(midB), await left(newB)]).toEqual([130, 900]); // the refused saves took nothing

        // editing bill b with the batches it took (what the edit screen sends back) keeps the split
        const kept = [...(await lineBatchPicks(tx, business.id, b.id)).values()][0]!.map((x) => ({ layerId: x.layerId, qty: Number(x.qty) }));
        expect(kept).toEqual([{ layerId: midB, qty: 20 }, { layerId: newB, qty: 100 }]);
        await saveSaleTx(tx, session, sale(V, 120, kept, b.id));
        expect(await took(b.id)).toEqual([[midB, 20], [newB, 100]]);
        expect([await left(oldB), await left(midB), await left(newB)]).toEqual([0, 130, 900]);

        // investors: the shop's own batch (older) and one bought with an investor's money; a line split 10 + 30 puts 30
        // on the deal: 30 × (40 − 4) = 1,080 profit
        const milk = await product("T-MILK-SPLIT");
        const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'supplier', 'T-Split supplier', '9000055550') returning id`);
        const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', 'T-Split investor', '9000055551') returning id`);
        await tx.execute(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by) values (${business.id}, ${L}, ${Number(c!.id)}, 'in', ${CASH}, 400, now() - interval '1 day', ${user.id})`);
        const { id: inv } = await createInvestorTx(tx, session, investorSchema.parse({ contactId: Number(c!.id), defaultSharePct: 50 }));
        await moveLockTx(tx, session, lockSchema.parse({ id: inv, amount: null }), "lock");
        const buy = (qty: number, cost: number) => createPurchaseTx(tx, session, headerSchema.parse({ contactId: Number(sup!.id), locationId: L, docDate: today, receiveNow: true, lines: [{ variationId: milk.V, quantity: qty, unitPrice: cost, priceMode: "inclusive" }] }), { amount: 0, paymentMethodId: null, accountId: null, referenceNo: null });
        await buy(50, 3);
        await tx.execute(sql`update stock_layers set received_at = received_at - interval '1 hour' where variation_id = ${milk.V}`);
        const pur = await buy(100, 4);
        const deal = await payWithInvestorsTx(tx, session, dealSchema.parse({ purchaseId: pur.id, paidAt: today, paymentMethodId: CASH, stakes: [{ investorId: inv, amount: 400, sharePct: 50 }] }));
        const [shopL] = await tx.execute<{ id: number }>(sql`select id from stock_layers where variation_id = ${milk.V} and source_document_id <> ${pur.id}`);
        const [invL] = await tx.execute<{ id: number }>(sql`select id from stock_layers where source_document_id = ${pur.id}`);
        await saveSaleTx(tx, session, sale(milk.V, 40, [{ layerId: Number(shopL!.id), qty: 10 }, { layerId: Number(invL!.id), qty: 30 }]));
        expect(await dealMoney(tx, session, deal.id)).toMatchObject({ unitsSold: "30", sales: "1200.00", cost: "120.00", profit: "1080.00" });

        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 60000);
});

import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { createPurchaseTx, headerSchema } from "../src/lib/services/purchase-post";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { createInvestorTx, investorSchema, lockSchema, moveLockTx } from "../src/lib/services/investors";
import { dealMoney, dealSchema, payWithInvestorsTx } from "../src/lib/services/investment-deals";

vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));

/**
 * Select batch on a bill (sale.choose_batch): two batches of the same milk — an older one the shop paid for and a newer
 * one bought with an investor's money. Oldest first would sell the shop's; picking the investor's batch sells from it,
 * so the sale and its profit go on the deal. A picked batch never spills over, and the key is needed.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function refused(tx: { transaction: <T>(f: (t: never) => Promise<T>) => Promise<T> }, f: () => Promise<unknown>): Promise<string> {
  try { await tx.transaction(async () => { await f(); }); } catch (e) { return (e as Error).message; }
  return "";
}

run("sale: select the batch to sell from", () => {
  it("sells from the picked batch and the investors' deal gets the profit", async () => {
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
        const [walkIn] = await tx.execute<{ id: number }>(sql`select id from contacts where business_id = ${business.id} and is_default limit 1`);
        const all = new Set(PERMISSIONS.map((p) => p.key));
        const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: all, denied: new Set<string>(), locationIds: [Number(loc!.id)] } as unknown as Session;
        const L = Number(loc!.id), CASH = Number(cash!.id);
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: business.timeZone ?? "Asia/Kolkata" }).format(new Date());

        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, 'T-Milk', 'T-MILK-BP', ${unit!.id}, true) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, 'T-MILK-BP', 6) returning id`);
        const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'supplier', 'T-Lulu', '9000066660') returning id`);
        const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', 'T-Inv BP', '9000066661') returning id`);
        const C = Number(c!.id), V = Number(v!.id), SUP = Number(sup!.id);
        await tx.execute(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by) values (${business.id}, ${L}, ${C}, 'in', ${CASH}, 400, now() - interval '1 day', ${user.id})`);
        const { id: A } = await createInvestorTx(tx, session, investorSchema.parse({ contactId: C, defaultSharePct: 50 }));
        await moveLockTx(tx, session, lockSchema.parse({ id: A, amount: null }), "lock");

        const buy = (qty: number, cost: number) => createPurchaseTx(tx, session, headerSchema.parse({ contactId: SUP, locationId: L, docDate: today, receiveNow: true, lines: [{ variationId: V, quantity: qty, unitPrice: cost, priceMode: "inclusive" }] }), { amount: 0, paymentMethodId: null, accountId: null, referenceNo: null });
        await buy(50, 3);                                  // the shop's own batch, older
        await tx.execute(sql`update stock_layers set received_at = received_at - interval '1 hour' where variation_id = ${V}`);
        const pur = await buy(100, 4);                    // the investor's batch
        const deal = await payWithInvestorsTx(tx, session, dealSchema.parse({ purchaseId: pur.id, paidAt: today, paymentMethodId: CASH, stakes: [{ investorId: A, amount: 400, sharePct: 50 }] }));
        const [inv] = await tx.execute<{ id: number }>(sql`select id from stock_layers where source_document_id = ${pur.id}`);
        const INV = Number(inv!.id);

        const sell = (qty: number, layerId: number | null, s: Session = session) => saveSaleTx(tx, s, saleSchema.parse({
          status: "final", subType: "invoice", contactId: Number(walkIn!.id), locationId: L,
          lines: [{ variationId: V, quantity: qty, unitPrice: 6, priceMode: "inclusive", layerId }], payments: [{ paymentMethodId: CASH, accountId: null, amount: qty * 6 }] }));

        // oldest first takes the shop's batch: nothing on the deal
        await sell(10, null);
        expect(await dealMoney(tx, session, deal.id)).toMatchObject({ unitsSold: "0", profit: "0.00" });

        // picking the investor's batch: 30 × (6 − 4) = 60 profit on the deal, the line remembers the batch
        const s2 = await sell(30, INV);
        expect(await dealMoney(tx, session, deal.id)).toMatchObject({ unitsSold: "30", sales: "180.00", cost: "120.00", profit: "60.00" });
        const [line] = await tx.execute<{ layer_id: number | null }>(sql`select layer_id from document_lines where document_id = ${s2.id}`);
        expect(Number(line!.layer_id)).toBe(INV);
        const [left] = await tx.execute<{ q: string }>(sql`select qty_remaining q from stock_layers where id = ${INV}`);
        expect(Number(left!.q)).toBe(70);

        // a picked batch never spills into the other batch or below zero
        expect(await refused(tx as never, () => sell(80, INV))).toMatch(/only 70 left/);
        // the key is needed
        const noKey = { ...session, permissions: new Set([...all].filter((k) => k !== "sale.choose_batch")) } as Session;
        expect(await refused(tx as never, () => sell(1, INV, noKey))).toMatch(/sale\.choose_batch/);
        throw ROLLBACK;
      }).catch((e) => { if (e !== ROLLBACK) throw e; });
    } finally { await client.end(); }
  }, 60000);
});

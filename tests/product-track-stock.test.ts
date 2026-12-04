import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { createPurchaseTx, headerSchema } from "../src/lib/services/purchase-post";
import { createInvestorTx, investorSchema, lockSchema, moveLockTx } from "../src/lib/services/investors";
import { dealSchema, payWithInvestorsTx } from "../src/lib/services/investment-deals";
import { bringInPastReceipts, pastReceipts } from "../src/lib/services/product-past-stock";

vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));

/**
 * A product saved with "Track stock" off (the live Milk case): its purchases are received but nothing goes into stock,
 * and investors can't fund it (their money comes back from batch sales). Turning tracking on brings the received
 * purchases into stock at their own cost, once.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function refused(tx: { transaction: <T>(f: (t: never) => Promise<T>) => Promise<T> }, f: () => Promise<unknown>): Promise<string> {
  try { await tx.transaction(async () => { await f(); }); } catch (e) { return (e as Error).message; }
  return "";
}

run("product: turning Track stock on", () => {
  it("refuses investors on untracked items and brings received purchases into stock", async () => {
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
        const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [Number(loc!.id)] } as unknown as Session;
        const L = Number(loc!.id), CASH = Number(cash!.id);
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: business.timeZone ?? "Asia/Kolkata" }).format(new Date());

        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, 'T-Milk off', 'T-MILK-OFF', ${unit!.id}, false) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, 'T-MILK-OFF', 6) returning id`);
        const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'supplier', 'T-Lulu off', '9000077770') returning id`);
        const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', 'T-Inv off', '9000077771') returning id`);
        const P = Number(p!.id), V = Number(v!.id);
        await tx.execute(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by) values (${business.id}, ${L}, ${Number(c!.id)}, 'in', ${CASH}, 400, now() - interval '1 day', ${user.id})`);
        const { id: A } = await createInvestorTx(tx, session, investorSchema.parse({ contactId: Number(c!.id), defaultSharePct: 50 }));
        await moveLockTx(tx, session, lockSchema.parse({ id: A, amount: null }), "lock");

        const pur = await createPurchaseTx(tx, session, headerSchema.parse({ contactId: Number(sup!.id), locationId: L, docDate: today, receiveNow: true, lines: [{ variationId: V, quantity: 100, unitPrice: 4, priceMode: "inclusive" }] }), { amount: 0, paymentMethodId: null, accountId: null, referenceNo: null });
        const [lv0] = await tx.execute<{ n: string }>(sql`select count(*) n from stock_layers where variation_id = ${V}`);
        expect(Number(lv0!.n)).toBe(0); // received, but nothing went into stock

        // investors can't fund an item whose sales are never tracked
        expect(await refused(tx as never, () => payWithInvestorsTx(tx, session, dealSchema.parse({ purchaseId: pur.id, paidAt: today, paymentMethodId: CASH, stakes: [{ investorId: A, amount: 400, sharePct: 50 }] })))).toMatch(/track stock/);

        // the edit screen says what is waiting; turning tracking on brings it in, at the purchase's cost
        const B = business.id;
        expect(await pastReceipts(tx, B, P)).toEqual({ purchases: 1, qty: "100" });
        await tx.execute(sql`update products set manage_stock = true where id = ${P}`);
        expect(await bringInPastReceipts(tx, B, Number(user.id), P)).toEqual({ purchases: 1, qty: "100" });
        const [lay] = await tx.execute<{ q: string; cost: string; src: number }>(sql`select qty_remaining q, unit_cost cost, source_document_id src from stock_layers where variation_id = ${V}`);
        expect([Number(lay!.q), Number(lay!.cost), Number(lay!.src)]).toEqual([100, 4, pur.id]);
        // today, as opening stock — not back-dated into the purchase's (maybe closed) period (review M11)
        const [mv] = await tx.execute<{ type: string; today: boolean }>(sql`select type, moved_at::date = now()::date as today from stock_movements where variation_id = ${V}`);
        expect(mv).toEqual({ type: "opening", today: true });
        // once only
        expect(await pastReceipts(tx, B, P)).toEqual({ purchases: 0, qty: "0" });

        // and now the investors can fund it
        const deal = await payWithInvestorsTx(tx, session, dealSchema.parse({ purchaseId: pur.id, paidAt: today, paymentMethodId: CASH, stakes: [{ investorId: A, amount: 400, sharePct: 50 }] }));
        expect(deal.dealNo).toMatch(/^IVT-/);
        throw ROLLBACK;
      }).catch((e) => { if (e !== ROLLBACK) throw e; });
    } finally { await client.end(); }
  }, 60000);
});

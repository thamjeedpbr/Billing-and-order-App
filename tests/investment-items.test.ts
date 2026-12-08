import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { createPurchaseTx, headerSchema } from "../src/lib/services/purchase-post";
import { createInvestorTx, investorSchema, lockSchema, moveLockTx } from "../src/lib/services/investors";
import { dealSchema, payWithInvestorsTx, settleDealTx } from "../src/lib/services/investment-deals";
import { dealItemWords, investorItems } from "../src/lib/services/investment-reports";

vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));

/**
 * The investment statement item-wise (docs/modules/investments.md): a deal on a two-item purchase spreads the
 * investor's money over the items by cost, each item's profit gives their share at stake × their %, the statement
 * names the items, and a settled deal stops counting sales after settlement. Rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("investment statement: item wise", () => {
  it("spreads their money by item cost, shares item profit, names the items, stops at settlement", async () => {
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
        const product = async (name: string) => {
          const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, ${name}, ${name}, ${unit!.id}, true) returning id`);
          const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, ${name}, 40) returning id`);
          return Number(v!.id);
        };
        const milk = await product("T-ITEM-MILK"), bread = await product("T-ITEM-BREAD");
        const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'supplier', 'T-Items supplier', '9000066660') returning id`);
        const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', 'T-Items investor', '9000066661') returning id`);
        await tx.execute(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by) values (${business.id}, ${L}, ${Number(c!.id)}, 'in', ${CASH}, 250, now() - interval '1 day', ${user.id})`);
        const { id: inv } = await createInvestorTx(tx, session, investorSchema.parse({ contactId: Number(c!.id), defaultSharePct: 50 }));
        await moveLockTx(tx, session, lockSchema.parse({ id: inv, amount: null }), "lock");

        // a ₹500 purchase: milk 100 × 4 = 400, bread 50 × 2 = 100; the investor pays 250 = 50 % stake, 50 % of profit
        const pur = await createPurchaseTx(tx, session, headerSchema.parse({ contactId: Number(sup!.id), locationId: L, docDate: today, receiveNow: true,
          lines: [{ variationId: milk, quantity: 100, unitPrice: 4, priceMode: "inclusive" }, { variationId: bread, quantity: 50, unitPrice: 2, priceMode: "inclusive" }] }), { amount: 0, paymentMethodId: null, accountId: null, referenceNo: null });
        const deal = await payWithInvestorsTx(tx, session, dealSchema.parse({ purchaseId: pur.id, paidAt: today, paymentMethodId: CASH, stakes: [{ investorId: inv, amount: 250, sharePct: 50 }] }));
        const sell = (v: number, qty: number) => saveSaleTx(tx, session, saleSchema.parse({ id: null, status: "final", subType: "invoice", contactId: null, locationId: L, docDate: null,
          lines: [{ variationId: v, quantity: qty, unitPrice: 40, priceMode: "inclusive" }], payments: [{ paymentMethodId: CASH, accountId: null, amount: qty * 40 }] }));
        const first = await sell(milk, 30); // 30 × (40 − 4) = 1,080 profit → their share 1,080 × 50 % × 50 % = 270

        const items = async () => Object.fromEntries((await investorItems(tx, session, inv)).filter((l) => l.dealId === deal.id).map((l) => [l.variationId, l]));
        let by = await items();
        expect(by[milk]).toMatchObject({ stake: expect.anything(), status: "open" });
        expect(Number(by[milk]!.stake)).toBeCloseTo(50, 2);
        expect([Number(by[milk]!.qtyIn), Number(by[milk]!.rate), Number(by[milk]!.cost), Number(by[milk]!.theirMoney)]).toEqual([100, 4, 400, 200]);
        expect([Number(by[bread]!.qtyIn), Number(by[bread]!.theirMoney)]).toEqual([50, 50]);
        expect([Number(by[milk]!.unitsSold), Number(by[milk]!.unitsLeft), Number(by[milk]!.sales), Number(by[milk]!.profit), Number(by[milk]!.theirShare)]).toEqual([30, 70, 1200, 1080, 270]);
        expect([Number(by[bread]!.unitsSold), Number(by[bread]!.theirShare)]).toEqual([0, 0]);

        const words = (await dealItemWords(tx, business.id, [deal.id])).get(deal.id)!;
        expect(words.withRate).toMatch(/T-ITEM-MILK 100 .*@ 4\.00/);
        expect(words.withRate).toMatch(/T-ITEM-BREAD 50 .*@ 2\.00/);
        expect(words.plain).not.toMatch(/@/);

        // settled: what sells afterwards is the shop's, not the deal's
        await settleDealTx(tx, session, { id: deal.id, paidAt: today, modes: [{ investorId: inv, mode: "keep" }] });
        // one transaction has one now(): put the first sale an hour back and settlement half an hour back
        await tx.execute(sql`update documents set doc_date = doc_date - interval '1 hour', created_at = created_at - interval '1 hour' where id = ${first.id}`);
        await tx.execute(sql`update investment_deals set settled_at = settled_at - interval '30 minutes' where id = ${deal.id}`);
        await sell(milk, 10);
        by = await items();
        expect(by[milk]!.status).toBe("settled");
        expect([Number(by[milk]!.unitsSold), Number(by[milk]!.theirShare)]).toEqual([30, 270]);

        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 60000);
});

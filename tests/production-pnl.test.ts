import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { createPurchase } from "../src/lib/services/purchases";
import { saveProduction, cancelProduction } from "../src/lib/services/manufacturing";
import { createExpenseTx } from "../src/lib/services/expense-post";
import { profitLoss } from "../src/lib/services/accounts-reports";

/**
 * Production through Profit & Loss (modules/manufacturing.md + modules/accounting.md): buy a raw material, turn it into
 * a product and a by-product with a production cost, record that cost as an expense, sell everything. Stock is periodic
 * (gl.ts): P&L takes closing stock from the stock ledger, so what a production does to profit is exactly what it does
 * to the value of stock. Real actions, one transaction, rolled back (same harness as stock-services.test.ts).
 */
const h = vi.hoisted(() => ({ tx: null as unknown, session: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("@/lib/auth/session", async (orig) => {
  const m = await orig<typeof import("../src/lib/auth/session")>();
  const get = async () => h.session as Session;
  // the report functions only accept a session getSession() issued; the test's own session stands in for that
  return { ...m, assertServerSession: () => {}, getSession: get, requireSession: get, requirePermission: async (key: string, ctx?: { locationId?: number }) => {
    if (!m.can(h.session as Session, key, ctx)) throw new m.ForbiddenError(key);
    return h.session as Session;
  } };
});
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()); // the shop's day, as the reports read it (not UTC)
function ok<T>(r: { ok: true; data: T } | { ok: false; error: { message: string } }): T {
  if (!r.ok) throw new Error(`action failed: ${r.error.message}`);
  return r.data;
}

run("production through profit and loss", () => {
  it("stock value is conserved; the production cost is profit until an expense is recorded for it", { timeout: 60000 }, async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx: Tx) => {
        h.tx = tx;
        const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
        const bid = business.id;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);
        const [u] = await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`);
        const user = (await tx.query.users.findFirst({ where: (x, { eq }) => eq(x.id, Number(u!.id)) }))!;
        const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
        h.session = { user: { ...user, maxSalesDiscountPercent: null }, business: { ...business, enabledModules: { ...(business.enabledModules as object), manufacturing: true }, transactionEditDays: 30 },
          permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const session = h.session as Session;
        const product = async (name: string) => {
          const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${bid}, ${name}, ${name}, ${unit!.id}, true) returning id`);
          const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc, purchase_price_exc) values (${bid}, ${p!.id}, ${name}, 100, 50) returning id`);
          return { productId: Number(p!.id), variationId: Number(v!.id) };
        };
        const contact = async (kind: "customer" | "supplier") => Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, ${kind}, ${"T-" + kind}, ${"9" + Math.floor(1e8 + Math.random() * 8e8)}) returning id`))[0]!.id);
        const [cat] = await tx.execute<{ id: number }>(sql`insert into expense_categories (business_id, name) values (${bid}, 'T-Mill labour') returning id`);

        // P&L to date, as differences from where the seeded business started
        const pnl = async () => { const r = await profitLoss(session, { to: today }); return { gross: new Decimal(r.grossProfit), net: new Decimal(r.netProfit), stock: new Decimal(r.closingStock) }; };
        const base = await pnl();
        const since = async () => { const p = await pnl(); const n = (d: Decimal) => d.toNumber() || 0; /* never -0 */ return { gross: n(p.gross.minus(base.gross)), net: n(p.net.minus(base.net)), stock: n(p.stock.minus(base.stock)) }; };

        const copra = await product("T-copra"), oil = await product("T-oil"), cake = await product("T-cake");
        const supplier = await contact("supplier"), customer = await contact("customer");

        // 1. Buy 100 kg copra at ₹95: stock 9,500, no profit yet
        ok(await createPurchase({ contactId: supplier, locationId: L, docDate: today, receiveNow: true, lines: [{ variationId: copra.variationId, quantity: 100, unitPrice: 95 }] }));
        expect(await since()).toEqual({ gross: 0, net: 0, stock: 9500 });

        // 2. A production with no production cost only moves value from the input to the outputs
        const plain = ok(await saveProduction({ status: "final", locationId: L, docDate: today,
          outputs: [{ productId: oil.productId, variationId: oil.variationId, expectedQty: 6, quantity: 6 }],
          ingredients: [{ productId: copra.productId, variationId: copra.variationId, quantity: 10 }] }));
        expect(await since()).toEqual({ gross: 0, net: 0, stock: 9500 });
        ok(await cancelProduction({ id: plain.id }));
        expect(await since()).toEqual({ gross: 0, net: 0, stock: 9500 });

        // 3. 100 kg copra → 60 L oil (85 %) + 35 kg cake (15 %), production cost ₹800: batch cost 10,300.
        //    The ₹800 is added to the value of stock, and with periodic stock that shows as ₹800 of profit…
        ok(await saveProduction({ status: "final", locationId: L, docDate: today, productionCostType: "fixed", productionCost: 800,
          outputs: [
            { productId: oil.productId, variationId: oil.variationId, expectedQty: 60, quantity: 60, costSharePercent: 85, isPrimary: true },
            { productId: cake.productId, variationId: cake.variationId, expectedQty: 35, quantity: 35, costSharePercent: 15 },
          ],
          ingredients: [{ productId: copra.productId, variationId: copra.variationId, quantity: 100 }] }));
        const made = await since();
        expect(made.stock).toBeCloseTo(10300, 1);
        expect(made.gross).toBeCloseTo(800, 1);
        expect(made.net).toBeCloseTo(800, 1);

        // 4. …until the money actually spent on the batch is recorded as an expense: net profit is back to nothing
        await createExpenseTx(tx, session, { expenseCategoryId: Number(cat!.id), locationId: L, docDate: today, amount: 800, taxAmount: 0, contactId: null, expenseForUserId: null, referenceNo: null, notes: null, payNow: false, paymentMethodId: null, accountId: null, paymentRef: null });
        const expensed = await since();
        expect(expensed.net).toBeCloseTo(0, 1);
        expect(expensed.gross).toBeCloseTo(800, 1); // the expense sits below gross profit

        // 5. Sell all of it: oil 60 × ₹200, cake 35 × ₹50 = 13,750. Profit = 13,750 − 9,500 copra − 800 labour = 3,450
        await saveSaleTx(tx, session, saleSchema.parse({ status: "final", subType: "invoice", contactId: customer, locationId: L, docDate: null, payments: [],
          lines: [{ variationId: oil.variationId, quantity: 60, unitPrice: 200, priceMode: "inclusive" }, { variationId: cake.variationId, quantity: 35, unitPrice: 50, priceMode: "inclusive" }] }));
        const sold = await since();
        expect(sold.stock).toBeCloseTo(0, 1);
        expect(sold.net).toBeCloseTo(3450, 1);
        expect(sold.gross).toBeCloseTo(4250, 1);

        // 6. "No, add it now": the production cost is saved as an expense with the batch, so profit never jumps;
        //    cancelling the batch takes the unpaid expense with it
        ok(await createPurchase({ contactId: supplier, locationId: L, docDate: today, receiveNow: true, lines: [{ variationId: copra.variationId, quantity: 10, unitPrice: 95 }] }));
        const before = await since();
        const withExpense = ok(await saveProduction({ status: "final", locationId: L, docDate: today, productionCostType: "fixed", productionCost: 80, recordCostExpense: true,
          outputs: [{ productId: oil.productId, variationId: oil.variationId, expectedQty: 6, quantity: 6 }],
          ingredients: [{ productId: copra.productId, variationId: copra.variationId, quantity: 10 }] }));
        expect(withExpense.costExpenseNo).toBeTruthy();
        const during = await since();
        expect(during.stock - before.stock).toBeCloseTo(80, 1);
        expect(during.net - before.net).toBeCloseTo(0, 1);
        const cancelled = ok(await cancelProduction({ id: withExpense.id }));
        expect(cancelled.costExpense?.state).toBe("cancelled");
        const afterCancel = await since();
        expect(afterCancel.stock - before.stock).toBeCloseTo(0, 1);
        expect(afterCancel.net - before.net).toBeCloseTo(0, 1);

        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally { h.tx = null; h.session = null; await client.end(); }
  });
});

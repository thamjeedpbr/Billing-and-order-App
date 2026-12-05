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
import { saveProduction, saveRecipe } from "../src/lib/services/manufacturing";
import { closePlan, getPlan, makeFromPlan, savePlan } from "../src/lib/services/planning";
import { planVariance, productionPlan } from "../src/lib/services/plan-variance";
import { productionOrder, planOrders } from "../src/lib/services/production-order";
import { productProductionCosting } from "../src/lib/services/product-costing";
import { profitLoss } from "../src/lib/services/accounts-reports";
import { PRODUCTION_COSTING_REPORTS } from "../src/lib/services/reports/production-costing";
import type { ReportFilters } from "../src/lib/reports/types";

/**
 * Plan vs real life, through to Profit & Loss (modules/production-planning.md §Plan vs real life): a plan says 12 oil
 * from 20 copra with ₹50 production cost. On the floor it took 22 copra, 1 litre was spilt (11 made) and labour came to
 * ₹80, entered with the batch as an expense. The production keeps the real figures, the plan keeps its own; the
 * variance shows the difference; and once everything is sold, P&L moves by exactly the profit the Production profit
 * report shows. Real actions, one transaction, rolled back.
 */
const h = vi.hoisted(() => ({ tx: null as unknown, session: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("@/lib/auth/session", async (orig) => {
  const m = await orig<typeof import("../src/lib/auth/session")>();
  const get = async () => h.session as Session;
  return { ...m, assertServerSession: () => {}, getSession: get, requireSession: get, requirePermission: async (key: string, ctx?: { locationId?: number }) => {
    if (!m.can(h.session as Session, key, ctx)) throw new m.ForbiddenError(key);
    return h.session as Session;
  } };
});
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));

const url = process.env.TEST_DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
function ok<T>(r: { ok: true; data: T } | { ok: false; error: { message: string } }): T {
  if (!r.ok) throw new Error(`action failed: ${r.error.message}`);
  return r.data;
}
const num = (v: unknown) => Number(v ?? 0);

run("plan vs real life, and P&L", () => {
  it("keeps real-life changes in the production, shows them against the plan, and P&L agrees with production profit", { timeout: 90000 }, async () => {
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
        h.session = { user: { ...user, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, enabledModules: { ...(business.enabledModules as object), manufacturing: true, mfg_planning: true }, transactionEditDays: 30 },
          permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const session = h.session as Session;
        const product = async (name: string) => {
          const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${bid}, ${name}, ${name}, ${unit!.id}, true) returning id`);
          const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc, purchase_price_exc) values (${bid}, ${p!.id}, ${name}, 300, 100) returning id`);
          return { productId: Number(p!.id), variationId: Number(v!.id) };
        };
        const contact = async (kind: "customer" | "supplier") => Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, ${kind}, ${"V-" + kind}, ${"9" + Math.floor(1e8 + Math.random() * 8e8)}) returning id`))[0]!.id);
        const copra = await product("V-copra"), oil = await product("V-oil");
        const supplier = await contact("supplier"), customer = await contact("customer");

        // 10 copra → 6 oil, ₹50 production cost a production
        const rOil = ok(await saveRecipe({ name: "V-oil", productionCostType: "fixed", productionCost: 50, outputs: [{ ...oil, quantity: 6, isPrimary: true, isDefaultForVariation: true }], ingredients: [{ ...copra, quantity: 10 }] })) as { id: number };
        ok(await createPurchase({ contactId: supplier, locationId: L, docDate: today, receiveNow: true, lines: [{ variationId: copra.variationId, quantity: 30, unitPrice: 100 }] }));

        const pnl = async () => { const r = await profitLoss(session, { to: today }); return { net: new Decimal(r.netProfit), stock: new Decimal(r.closingStock) }; };
        const base = await pnl();
        const since = async () => { const p = await pnl(); return { net: p.net.minus(base.net).toNumber() || 0, stock: p.stock.minus(base.stock).toNumber() || 0 }; };

        // the plan: 12 oil = 2 batches = 20 copra, ₹50
        const plan = ok(await savePlan({ locationId: L, planDate: today, dueDate: null, approve: true, makeSemiFinished: true, wholeBatches: false, targets: [{ variationId: oil.variationId, recipeId: rOil.id, quantity: 12, source: "manual" }] }));
        const made = ok(await makeFromPlan({ id: plan.id, stepKeys: null }));
        expect(made.made).toHaveLength(1);
        const docId = made.made[0]!.id;

        // before finalising: the production knows its plan and the plan's figures, nothing actual yet
        const before = (await productionPlan(session, docId))!;
        expect(before.planId).toBe(plan.id);
        expect(before.step!.state).toBe("in_progress");
        expect(num(before.step!.planned.qty)).toBe(12);
        expect(num(before.step!.planned.materialCost)).toBeCloseTo(2000, 2);
        expect(num(before.step!.planned.productionCost)).toBeCloseTo(50, 2);
        expect(before.step!.actual).toBeNull();
        // the printed Production order of the draft: the plan's figures, nothing used yet
        const draftSheet = (await productionOrder(session, docId))!;
        expect(draftSheet.status).toBe("draft");
        expect(draftSheet.planNo).toBeTruthy();
        expect([num(draftSheet.requiredQty), num(draftSheet.lines[0]!.plannedQty), draftSheet.lines[0]!.actualQty]).toEqual([12, 20, null]);
        expect(num(draftSheet.cost!.total.planned)).toBeCloseTo(2050, 2);
        expect(draftSheet.forStock).toBe(true);

        // real life: 22 copra used, 12 expected but 1 spilt → 11 made, labour ₹80 entered now as an expense
        ok(await saveProduction({ id: docId, status: "final", locationId: L, docDate: today, recipeId: rOil.id, batchMultiplier: 2, productionCostType: "fixed", productionCost: 80, recordCostExpense: true,
          outputs: [{ productId: oil.productId, variationId: oil.variationId, expectedQty: 12, quantity: 11, wastedQty: 1, costSharePercent: 100, isPrimary: true }],
          ingredients: [{ productId: copra.productId, variationId: copra.variationId, quantity: 22 }] }));

        // the plan keeps what it planned; the variance shows what changed
        const [v] = await planVariance(tx, session, [plan.id]);
        expect(v!.state).toBe("done");
        expect(num(v!.planned.qty)).toBe(12);
        expect(num(v!.actual!.qty)).toBe(11);
        expect(num(v!.actual!.wasted)).toBe(1);
        expect(num(v!.diff!.qty)).toBe(-1);
        expect(num(v!.actual!.materialCost)).toBeCloseTo(2200, 2);
        expect(num(v!.actual!.productionCost)).toBeCloseTo(80, 2);
        expect(num(v!.diff!.materialCost)).toBeCloseTo(200, 2);
        expect(num(v!.diff!.productionCost)).toBeCloseTo(30, 2);
        expect(num(v!.diff!.totalCost)).toBeCloseTo(230, 2);
        expect(num(v!.actual!.unitCost)).toBeCloseTo(2280 / 11, 3);
        expect(num(v!.planned.unitCost)).toBeCloseTo(2050 / 12, 3);
        const cop = v!.materials.find((m) => m.variationId === copra.variationId)!;
        expect([num(cop.plannedQty), num(cop.actualQty), num(cop.diffQty)]).toEqual([20, 22, 2]);
        // made 11 of 12: the plan stays open for the missing litre until someone makes it or closes the plan
        let p = (await getPlan(plan.id, session))!;
        expect(p.status).toBe("in_production");
        expect(num(p.targets[0]!.made)).toBe(11);
        ok(await closePlan({ id: plan.id }));
        p = (await getPlan(plan.id, session))!;
        expect(p.status).toBe("done");

        // the printed sheet after finalising: planned and actual side by side
        const sheet = (await productionOrder(session, docId))!;
        expect(sheet.status).toBe("final");
        const cl = sheet.lines.find((l) => l.name === "V-copra")!;
        expect([num(cl.plannedQty), num(cl.actualQty), num(cl.actualCost)]).toEqual([20, 22, 2200]);
        expect([num(sheet.producedQty), num(sheet.wastedQty), num(sheet.cost!.labour.actual), num(sheet.cost!.total.actual)]).toEqual([11, 1, 80, 2280]);
        expect(num(sheet.cost!.perUnit.actual)).toBeCloseTo(2280 / 11, 3);
        expect(sheet.mixing).toEqual({ unit: expect.any(String), planned: "20", actual: "22" });
        const sheets = await planOrders(session, plan.id);
        expect(sheets.map((x) => x.docId)).toEqual([docId]);

        // P&L after making: stock rose by the ₹80 production cost, the ₹80 expense took it straight back
        const afterMake = await since();
        expect(afterMake.stock).toBeCloseTo(80, 1);
        expect(afterMake.net).toBeCloseTo(0, 1);

        // the report, both views
        const f: ReportFilters = { from: today, to: today, range: "custom", locationId: null, params: {}, tz: "Asia/Kolkata", sort: "", view: "step", q: "" };
        const rep = PRODUCTION_COSTING_REPORTS.find((r) => r.slug === "plan-variance")!;
        const byStep = await rep.run!(session, f);
        const row = byStep.rows.find((r) => r.plan_no === p.plan_no)!;
        expect([num(row.planned), num(row.made), num(row.wasted), num(row.d_total)]).toEqual([12, 11, 1, 230]);
        const byMat = await rep.run!(session, { ...f, view: "material" });
        expect(num(byMat.rows.find((r) => r.plan_no === p.plan_no && r.material === "V-copra")!.diff)).toBe(2);

        // sell all 11 at ₹300: profit = 3,300 − 2,200 copra − 80 labour = 1,020 — in P&L, in Production profit, on the product page
        await saveSaleTx(tx, session, saleSchema.parse({ status: "final", subType: "invoice", contactId: customer, locationId: L, docDate: null, payments: [],
          lines: [{ variationId: oil.variationId, quantity: 11, unitPrice: 300, priceMode: "inclusive" }] }));
        const sold = await since();
        expect(sold.net).toBeCloseTo(1020, 1);
        const prof = await PRODUCTION_COSTING_REPORTS.find((r) => r.slug === "production-profit")!.run!(session, { ...f, view: "product" });
        expect(num(prof.rows.find((r) => r.name === "V-oil")!.profit)).toBeCloseTo(sold.net, 1);
        const page = (await productProductionCosting(session, oil.productId))!;
        expect(num(page.summary!.profit)).toBeCloseTo(sold.net, 1);

        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally { h.tx = null; h.session = null; await client.end(); }
  });
});

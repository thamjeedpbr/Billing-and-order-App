import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { createPurchase } from "../src/lib/services/purchases";
import { saveProduction, saveRecipe } from "../src/lib/services/manufacturing";
import { buyPreviewAction, buyShortages, calcPlanAction, getPlan, listPlans, makeFromPlan, planningOptions, savePlan, whatCanIMakeAction } from "../src/lib/services/planning";
import { productProductionCosting } from "../src/lib/services/product-costing";
import { localSnapshot, type PlanSnapshot } from "../src/lib/services/planning-data";
import { PRODUCTION_COSTING_REPORTS } from "../src/lib/services/reports/production-costing";
import type { ReportFilters } from "../src/lib/reports/types";

/**
 * Production planning end to end (modules/production-planning.md): two-level recipes (coconut → copra → oil), a plan
 * that makes the semi-finished copra first, Buy shortages, Make, finalise, then sell — and the product page costing
 * and the reports read it back. Real actions in one transaction, rolled back (same harness as production-pnl.test.ts).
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

run("production planning", () => {
  it("plans, buys, makes, sells, and costs each batch", { timeout: 90000 }, async () => {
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
        const product = async (name: string, sell = 100) => {
          const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${bid}, ${name}, ${name}, ${unit!.id}, true) returning id`);
          const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc, purchase_price_exc) values (${bid}, ${p!.id}, ${name}, ${sell}, 10) returning id`);
          return { productId: Number(p!.id), variationId: Number(v!.id) };
        };
        const contact = async (kind: "customer" | "supplier") => Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, ${kind}, ${"P-" + kind}, ${"9" + Math.floor(1e8 + Math.random() * 8e8)}) returning id`))[0]!.id);

        const coconut = await product("P-coconut"), copra = await product("P-copra"), oil = await product("P-oil", 236);
        const supplier = await contact("supplier"), customer = await contact("customer");

        // recipes: 100 coconut → 40 copra; 10 copra → 6 oil (+ ₹30 a batch)
        const rCopra = ok(await saveRecipe({ name: "P-copra from coconut", outputs: [{ ...copra, quantity: 40, isPrimary: true, isDefaultForVariation: true }], ingredients: [{ ...coconut, quantity: 100 }] })) as { id: number };
        const rOil = ok(await saveRecipe({ name: "P-oil from copra", productionCostType: "fixed", productionCost: 30, outputs: [{ ...oil, quantity: 6, isPrimary: true, isDefaultForVariation: true }], ingredients: [{ ...copra, quantity: 10 }] })) as { id: number };

        // stock: 40 copra at ₹95, 100 coconut at ₹10
        ok(await createPurchase({ contactId: supplier, locationId: L, docDate: today, receiveNow: true, lines: [{ variationId: copra.variationId, quantity: 40, unitPrice: 95 }, { variationId: coconut.variationId, quantity: 100, unitPrice: 10 }] }));

        const opts = await planningOptions(session);
        expect(opts.makeable.map((m) => m.variationId)).toEqual(expect.arrayContaining([oil.variationId, copra.variationId]));

        // 120 oil = 20 batches = 200 copra; 40 in stock, so make 160 copra = 4 batches = 400 coconut; 100 in stock → short 300
        const calc = await calcPlanAction({ locationId: L, dueDate: null, wholeBatches: false, makeSemiFinished: true, targets: [{ key: "a", variationId: oil.variationId, recipeId: rOil.id, quantity: 120, dueDate: null }] });
        if (!calc.ok) throw new Error(calc.message);
        const mat = (v: number) => calc.result.materials.find((m) => m.variationId === v)!;
        expect(num(mat(copra.variationId).needed)).toBe(200);
        expect(num(mat(copra.variationId).make)).toBe(160);
        expect(num(mat(coconut.variationId).needed)).toBe(400);
        expect(num(mat(coconut.variationId).short)).toBe(300);
        expect(calc.result.steps.map((s) => s.kind).sort()).toEqual(["semi", "target"]);

        // What can I make from 100 coconut? 40 copra
        const wc = await whatCanIMakeAction(coconut.variationId, 100, L);
        expect(num(wc.rows.find((r) => r.recipeId === rCopra.id)?.outputs[0]?.quantity)).toBe(40);

        // save + approve
        const saved = ok(await savePlan({ locationId: L, planDate: today, dueDate: null, approve: true, makeSemiFinished: true, wholeBatches: false, targets: [{ variationId: oil.variationId, recipeId: rOil.id, quantity: 120, source: "manual" }] }));
        let plan = (await getPlan(saved.id, session))!;
        expect(plan.status).toBe("approved");
        expect(plan.plan_no).toMatch(/^PLN-/);
        expect((await listPlans(session, { tab: "open" })).rows.some((r) => r.id === saved.id)).toBe(true);

        // sync (docs/18): ids differ per database. The stored snapshot uses global step keys and names every id's uid,
        // so the same snapshot written by another database (other ids, same uids) reads back in this one's ids.
        const [stored] = await tx.execute<{ snapshot: PlanSnapshot }>(sql`select snapshot from production_plans where id = ${saved.id}`);
        const snap = stored!.snapshot;
        const [tu] = await tx.execute<{ uid: string }>(sql`select uid::text as uid from production_plan_targets where plan_id = ${saved.id}`);
        expect(snap.steps.map((st) => st.key).sort()).toEqual([`s:${snap.uids!.v[String(copra.variationId)]}`, `t:${tu!.uid}`].sort());
        const shift = 1_000_000, sh = (id: number) => id + shift;
        const foreign: PlanSnapshot = { ...snap,
          steps: snap.steps.map((st) => ({ ...st, variationId: sh(st.variationId), productId: sh(st.productId), recipeId: sh(st.recipeId), outputs: st.outputs.map((o) => ({ ...o, variationId: sh(o.variationId), productId: sh(o.productId) })), ingredients: st.ingredients.map((i) => ({ ...i, variationId: sh(i.variationId), productId: sh(i.productId), groupId: i.groupId == null ? null : sh(i.groupId) })) })),
          materials: snap.materials.map((m) => ({ ...m, variationId: sh(m.variationId), productId: sh(m.productId) })),
          uids: Object.fromEntries(Object.entries(snap.uids!).map(([k, d]) => [k, Object.fromEntries(Object.entries(d).map(([id, u]) => [String(sh(Number(id))), u]))])) as PlanSnapshot["uids"] };
        const { uids: _u, ...back } = (await localSnapshot(tx, foreign))!; const { uids: _s, ...orig } = snap;
        expect(back).toEqual(orig);

        // a second plan sees the first one's holds
        const other = await calcPlanAction({ locationId: L, dueDate: null, targets: [{ key: "b", variationId: copra.variationId, recipeId: rCopra.id, quantity: 40, dueDate: null }] });
        if (!other.ok) throw new Error(other.message);
        expect(num(other.result.materials.find((m) => m.variationId === coconut.variationId)!.free)).toBe(0);

        // Buy shortages: 300 coconut from the last supplier → one purchase order, then nothing short
        const prev = await buyPreviewAction(saved.id);
        const line = prev.lines.find((l) => l.variationId === coconut.variationId)!;
        expect(num(line.quantity)).toBe(300);
        expect(line.contactId).toBe(supplier);
        const bought = ok(await buyShortages({ id: saved.id, lines: [{ variationId: coconut.variationId, contactId: supplier, quantity: 300, unitPrice: 10 }] }));
        expect(bought.made).toHaveLength(1);
        plan = (await getPlan(saved.id, session))!;
        expect(num(plan.materials.find((m) => m.variationId === coconut.variationId)!.onOrder)).toBe(300);
        expect(num(plan.materials.find((m) => m.variationId === coconut.variationId)!.short)).toBe(0);

        // the coconut arrives (a received purchase stands in for receiving the order)
        ok(await createPurchase({ contactId: supplier, locationId: L, docDate: today, receiveNow: true, lines: [{ variationId: coconut.variationId, quantity: 300, unitPrice: 12 }] }));

        // Make: two draft productions, semi-finished first; finalise them in that order
        const made = ok(await makeFromPlan({ id: saved.id, stepKeys: null }));
        expect(made.made).toHaveLength(2);
        for (const m of made.made) {
          const [d] = await tx.execute<{ meta: Record<string, unknown> }>(sql`select meta from documents where id = ${m.id}`);
          const lines = await tx.execute<{ product_id: number; variation_id: number; quantity: string; is_output: boolean; cost_share_percent: string | null }>(sql`select product_id, variation_id, quantity::text, is_output, cost_share_percent::text from document_lines where document_id = ${m.id} order by line_no`);
          const meta = d!.meta as { recipeId: number; batchMultiplier: number; productionCostType: "fixed"; productionCost: number };
          ok(await saveProduction({ id: m.id, status: "final", locationId: L, docDate: today, recipeId: meta.recipeId, batchMultiplier: meta.batchMultiplier, productionCostType: meta.productionCostType, productionCost: meta.productionCost,
            outputs: lines.filter((l) => l.is_output).map((l) => ({ productId: Number(l.product_id), variationId: Number(l.variation_id), expectedQty: Number(l.quantity), quantity: Number(l.quantity), costSharePercent: 100, isPrimary: true })),
            ingredients: lines.filter((l) => !l.is_output).map((l) => ({ productId: Number(l.product_id), variationId: Number(l.variation_id), quantity: Number(l.quantity) })) }));
        }
        plan = (await getPlan(saved.id, session))!;
        expect(plan.status).toBe("done");
        expect(num(plan.targets[0]!.made)).toBe(120);

        // sell 100 oil at ₹236 inclusive
        await saveSaleTx(tx, session, saleSchema.parse({ status: "final", subType: "invoice", contactId: customer, locationId: L, docDate: null, payments: [],
          lines: [{ variationId: oil.variationId, quantity: 100, unitPrice: 236, priceMode: "inclusive" }] }));

        // product page: one batch of 120 oil, cost per unit = (200 copra at FIFO + ₹30) / 120, 100 sold
        const pc = (await productProductionCosting(session, oil.productId))!;
        expect(pc.batches).toHaveLength(1);
        const b = pc.batches[0]!;
        expect(num(b.made)).toBe(120);
        expect(num(b.sold)).toBe(100);
        expect(num(b.remaining)).toBe(20);
        expect(num(b.productionCost)).toBeCloseTo(30, 2); // "fixed" = once per production, however many batches
        expect(num(b.materialCost) + num(b.productionCost)).toBeCloseTo(num(b.totalCost), 2);
        expect(num(b.unitCost)).toBeCloseTo(num(b.totalCost) / 120, 3);
        expect(num(b.cogs)).toBeCloseTo(num(b.unitCost) * 100, 1);
        expect(num(b.profit)).toBeCloseTo(num(b.revenue) - num(b.cogs), 2);
        expect(num(b.materials[0]!.perUnit)).toBeCloseTo(200 / 120, 3);
        // copra's batch: 400 coconut (100 at ₹10, 300 at ₹12) → 160 copra
        const cc = (await productProductionCosting(session, copra.productId))!;
        expect(num(cc.batches[0]!.totalCost)).toBeCloseTo(100 * 10 + 300 * 12, 2);

        // the reports run and agree with the product page
        const f: ReportFilters = { from: today, to: today, range: "custom", locationId: null, params: {}, tz: "Asia/Kolkata", sort: "", view: "", q: "" };
        const rep = (slug: string) => PRODUCTION_COSTING_REPORTS.find((r) => r.slug === slug)!.run!(session, f);
        const profit = await rep("production-profit");
        const oilRow = profit.rows.find((r) => r.name === "P-oil")!;
        expect(num(oilRow.profit)).toBeCloseTo(num(b.profit), 1);
        expect((await PRODUCTION_COSTING_REPORTS.find((r) => r.slug === "production-profit")!.run!(session, { ...f, view: "batch" })).rows.length).toBeGreaterThanOrEqual(2);
        const bc = await rep("batch-cost");
        expect(num(bc.rows.find((r) => r.product === "P-oil")!.unit_cost)).toBeCloseTo(num(b.unitCost), 3);
        const mb = await rep("material-cost-breakdown");
        expect(num(mb.rows.find((r) => r.product === "P-oil" && r.material === "P-copra")!.per_unit)).toBeCloseTo(200 / 120, 3);
        const pva = await rep("plan-vs-actual");
        expect(num(pva.rows.find((r) => r.plan_no === plan.plan_no)!.made)).toBe(120);
        const toBuy = await PRODUCTION_COSTING_REPORTS.find((r) => r.slug === "plan-materials")!.run!(session, { ...f, from: "", to: "", params: { show: "all" } });
        expect(toBuy.rows.every((r) => r.plans !== plan.plan_no)).toBe(true); // a done plan needs nothing

        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally { h.tx = null; h.session = null; await client.end(); }
  });
});

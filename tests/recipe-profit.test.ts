import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { receiveStock, type Tx } from "../src/lib/services/stock";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { REPORTS } from "../src/lib/reports/registry";
import type { ReportFilters, Row } from "../src/lib/reports/types";
import { kitchenInstructions } from "../src/lib/services/recipe-instructions";
import { queueKot, renderKot } from "../src/lib/services/print";
import { productRecipes, recipeView, saleProfit } from "../src/lib/services/recipe-profit";
import { productProductionCosting } from "../src/lib/services/product-costing";
import { T80Token } from "../src/components/print/templates/t80-token";
import { saveRecipe, saveRecipeInstructions, getRecipe, listRecipes, saveProduction } from "../src/lib/services/manufacturing";

/**
 * modules/manufacturing.md § Profit of a recipe, § How to prepare: a recipe's instructions on the kitchen slip, and what
 * one sale earns, for a made product, for several products out of one batch, and for one that takes its stock from
 * another product. Real actions, one transaction, rolled back.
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

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()); // the shop's day, as the reports read it (not UTC)
type R<T> = { ok: true; data: T } | { ok: false; error: { message: string } };
function ok<T>(r: R<T>): T { if (!r.ok) throw new Error(`action failed: ${r.error.message}`); return r.data; }

async function inRollback(fn: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try { await db.transaction(async (tx: Tx) => { h.tx = tx; await fn(await fixture(tx)); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; }); }
  finally { h.tx = null; h.session = null; await client.end(); }
}

async function fixture(tx: Tx) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = business.id;
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const L = Number(loc!.id);
  const [u] = await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`);
  const user = (await tx.query.users.findFirst({ where: (x, { eq }) => eq(x.id, Number(u!.id)) }))!;
  const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
  const setSession = (settings: Record<string, unknown>) => { h.session = { user: { ...user, maxSalesDiscountPercent: null }, business: { ...business, settings: { ...(business.settings as object), ...settings }, enabledModules: { ...(business.enabledModules as object), manufacturing: true }, transactionEditDays: 30 },
    permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session; };
  setSession({});
  const product = async (name: string, sell = 100, buy = 0) => {
    const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${bid}, ${name}, ${name}, ${unit!.id}, true) returning id`);
    const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc, sell_price_exc, purchase_price_exc) values (${bid}, ${p!.id}, ${name}, ${sell}, ${sell}, ${buy}) returning id`);
    return { productId: Number(p!.id), variationId: Number(v!.id), name };
  };
  const stockIn = async (variationId: number, qty: number, unitCost: number) => {
    const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${bid}, ${L}, 'opening_stock', 'final', now(), ${user.id}) returning id`);
    const [pv] = await tx.execute<{ product_id: number }>(sql`select product_id from variations where id = ${variationId}`);
    const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${pv!.product_id}, ${variationId}, ${qty}) returning id`);
    await receiveStock(tx, { businessId: bid, locationId: L, variationId, productId: Number(pv!.product_id), createdBy: user.id, type: "opening", qty, unitCost, documentId: Number(d!.id), documentLineId: Number(l!.id), movedAt: new Date(), batch: {} });
  };
  const level = async (variationId: number) => Number((await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${variationId} and location_id = ${L}`))[0]?.q ?? 0);
  /** What the stock ledger says these products are worth (the figure P&L uses as closing stock). */
  const worth = async (...variationIds: number[]) => Number((await tx.execute<{ v: string }>(sql`select coalesce(sum(quantity * unit_cost), 0)::numeric(18,2) v from stock_movements where variation_id in ${variationIds}`))[0]!.v);
  const lines = async (docId: number) => (await tx.execute<{ variation_id: number; is_output: boolean; quantity: string; unit: string; total: string }>(sql`select variation_id, is_output, quantity, unit_price_exc as unit, line_total as total from document_lines where document_id = ${docId} order by line_no`))
    .map((l) => ({ ...l, variation_id: Number(l.variation_id) })); // bigint comes back as text
  const contact = async () => Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', 'T-cust', ${"9" + Math.floor(1e8 + Math.random() * 8e8)}) returning id`))[0]!.id);
  /** a product cut to order: selling 1 takes `factor` of `from` */
  const cutFrom = async (name: string, sell: number, from: number, factor: number) => {
    const c = await product(name, sell);
    await tx.execute(sql`update products set manage_stock = false, stock_from_variation_id = ${from}, stock_from_factor = ${factor} where id = ${c.productId}`);
    return c;
  };
  const sell = async (variationId: number, quantity: number, unitPrice: number, more: Record<string, unknown> = {}) => saveSaleTx(tx, h.session as Session, saleSchema.parse({ status: "final", subType: "invoice", contactId: await contact(), locationId: L, docDate: null, payments: [], lines: [{ variationId, quantity, unitPrice, priceMode: "inclusive" }], ...more }));
  const report = async (slug: string, params: Record<string, string> = {}, view = "") => (await REPORTS.find((r) => r.slug === slug)!.run!(h.session as Session, { from: today, to: today, range: "custom", locationId: L, params, tz: "Asia/Kolkata", sort: "", view, q: "" } as ReportFilters)).rows as Row[];
  const orders = (o: Record<string, unknown>) => ({ pos: { orders: o } });
  return { bid, uid: user.id, unitId: Number(unit!.id), cutFrom, sell, report, orders, tx, L, session: () => h.session as Session, setSession, product, stockIn, level, worth, lines, contact };
}

run("recipe instructions on the kitchen slip", () => {
  it("prints them only when the shop and the recipe both say so", { timeout: 60000 }, () => inRollback(async (f) => {
    const rice = await f.product("T-rice", 0, 40), dish = await f.product("T-biryani", 200), plain = await f.product("T-water", 20);
    const base = { name: "T biryani", outputs: [{ variationId: dish.variationId, quantity: 4 }], ingredients: [{ variationId: rice.variationId, quantity: 1 }] };
    const { id } = ok(await saveRecipe({ ...base, instructions: "Soak the rice 30 minutes.\nCook on a low flame." }));
    expect((await getRecipe(id, f.session()))!.printInstructions).toBe(true); // a new recipe prints unless switched off
    const say = async (settings: Record<string, unknown>, modules: Record<string, boolean> = { manufacturing: true }) => (await kitchenInstructions(f.tx, { id: f.bid, settings, enabledModules: modules }, [dish.variationId, plain.variationId])).get(dish.variationId);
    expect(await say({})).toBeUndefined(); // the shop's switch is off until someone turns it on
    const on = f.orders({ kotInstructions: true });
    expect(await say(on)).toContain("Soak the rice");
    expect(await say(on, {})).toBeUndefined();

    // the station's own printer
    await f.tx.execute(sql`update businesses set settings = ${JSON.stringify(on)}::jsonb, enabled_modules = coalesce(enabled_modules, '{}'::jsonb) || '{"manufacturing": true}'::jsonb where id = ${f.bid}`);
    const [pr] = await f.tx.execute<{ id: number }>(sql`insert into printers (business_id, location_id, name, connection, ip_address, port, chars_per_line) values (${f.bid}, ${f.L}, 'T', 'network', '127.0.0.1', 9100, 32) returning id`);
    const [st] = await f.tx.execute<{ id: number }>(sql`insert into kitchen_stations (business_id, location_id, name, printer_id) values (${f.bid}, ${f.L}, 'T st', ${pr!.id}) returning id`);
    const [d] = await f.tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"k" + Math.random()}, ${f.bid}, ${f.L}, 'sales_order', 'confirmed', now(), ${f.uid}) returning id`);
    const [t] = await f.tx.execute<{ id: number }>(sql`insert into kitchen_tickets (business_id, location_id, document_id, station_id, ticket_no, created_by) values (${f.bid}, ${f.L}, ${d!.id}, ${st!.id}, 1, ${f.uid}) returning id`);
    const tl: number[] = [];
    for (const [n, x] of [dish, plain].entries()) {
      const [l] = await f.tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity, unit_id, is_kitchen_item) values (${d!.id}, ${n + 1}, ${x.productId}, ${x.variationId}, 1, ${f.unitId}, true) returning id`);
      tl.push(Number((await f.tx.execute<{ id: number }>(sql`insert into kitchen_ticket_lines (ticket_id, document_line_id, station_id, quantity) values (${t!.id}, ${l!.id}, ${st!.id}, 1) returning id`))[0]!.id));
    }
    const slip = async (kind: "new" | "void" | "reprint") => { const job = await queueKot(f.tx, Number(t!.id), kind, tl); return (await f.tx.execute<{ payload: string }>(sql`select payload from print_jobs where id = ${job}`))[0]!.payload; };
    const paper = await slip("new");
    expect(paper.replace(/\s+/g, " ")).toContain("How to prepare: Soak the rice 30 minutes. Cook on a low flame.");
    expect(Math.max(...paper.split("\n").map((l) => l.length))).toBeLessThanOrEqual(32);
    expect(await slip("reprint")).toContain("How to prepare");
    expect(await slip("void")).not.toContain("How to prepare"); // nothing to cook on a cancel slip

    // this recipe alone switched off, from the product's page; saving the whole recipe again keeps that
    ok(await saveRecipeInstructions({ id, instructions: "Soak the rice.", printInstructions: false }));
    expect(await slip("new")).not.toContain("How to prepare");
    ok(await saveRecipe({ ...base, id, instructions: "Soak the rice." }));
    expect((await getRecipe(id, f.session()))!.printInstructions).toBe(false);
    ok(await saveRecipeInstructions({ id, instructions: "", printInstructions: true }));
    expect(await say(on)).toBeUndefined(); // no text, nothing prints
    expect(await saveRecipeInstructions({ id: 999999999, instructions: "x", printInstructions: true })).toMatchObject({ ok: false });
  }));

  it("the slip at the counter, and a slip without any", () => {
    const order = { id: 1, grandTotal: "10", paidTotal: "0", discountAmount: "0", roundOff: "0", subtotal: "10", docDate: new Date(), lines: [{ id: 1, productName: "Dosa", variationName: "DEFAULT", variationId: 7, quantity: "1", unit: "pc", lineTotal: "10", isKitchenItem: true, unitPriceInc: "10" }] } as never;
    const html = (prepare?: Map<number, string>) => renderToStaticMarkup(createElement(T80Token, { order, businessName: "P", timeZone: "Asia/Kolkata", slips: { bill: true, kot: true }, prepare }));
    expect(html(new Map([[7, "Thin, no oil"]])).match(/Thin, no oil/g)).toHaveLength(1); // the kitchen's, not the customer's
    expect(html()).not.toContain("How to prepare");
    expect(renderKot({ tokenNo: null, orderType: null, tableName: null, kind: "new", stationName: "S", promisedAt: null, serverName: "-", createdAt: new Date(), lines: [{ name: "Dosa", quantity: "1", unit: "", note: null, modifiers: null }] })).not.toContain("How to prepare");
  });
});

run("profit of one sale", () => {
  it("a recipe with several outputs, waste, and a cut ingredient", { timeout: 60000 }, () => inRollback(async (f) => {
    const flour = await f.product("T-flour", 0, 30), bird = await f.product("T-bird", 0, 999); // priced 999, in stock at 100
    await f.stockIn(bird.variationId, 10, 100);
    const breast = await f.cutFrom("T-breast", 300, bird.variationId, 1.5); // 1 kg takes 1.5 kg of bird: 150
    const pie = await f.product("T-pie", 100), crumbs = await f.product("T-crumbs", 10);
    const { id } = ok(await saveRecipe({ name: "T pies", productionCost: 20, outputs: [{ variationId: pie.variationId, quantity: 10, costSharePercent: 90, isPrimary: true }, { variationId: crumbs.variationId, quantity: 2, costSharePercent: 10 }],
      ingredients: [{ variationId: flour.variationId, quantity: 2, wastePercent: 50 }, { variationId: breast.variationId, quantity: 2 }] }));
    const r = (await recipeView(f.session(), id))!;
    // 3 kg flour × 30 + 2 kg breast × 150 + 20 = 410
    expect(r.batch).toMatchObject({ materials: "390", production: "20", cost: "410", sales: "1020", profit: "610" });
    expect(r.outputs.map((o) => [o.unitCost, o.profit, o.margin, o.batchProfit])).toEqual([["36.9", "63.1", 63.1, "631"], ["20.5", "-10.5", -105, "-21"]]);
    expect(r.noCost).toEqual([]);
    // nothing made yet: one pie costs what the recipe says
    expect((await saleProfit(f.session(), pie.productId))!.own[0]).toMatchObject({ cost: "36.9", from: "recipe", profit: "63.1" });
    expect((await listRecipes(f.session(), { productId: crumbs.productId })).map((x) => x.id)).toEqual([id]);
    expect(await listRecipes(f.session(), { productId: flour.productId })).toEqual([]);
    expect((await productRecipes(f.session(), pie.productId)).map((x) => x.id)).toEqual([id]);

    // a role that may not see costs gets none of them
    const full = f.session();
    h.session = { ...full, permissions: new Set([...full.permissions].filter((k) => !["manufacturing.recipe.view_cost", "product.view_purchase_price"].includes(k))) } as Session;
    const hidden = (await recipeView(f.session(), id))!;
    expect(hidden.batch).toBeNull();
    expect(JSON.stringify(hidden)).not.toContain("36.9");
    expect(await saleProfit(f.session(), pie.productId)).toBeNull();
    expect((await listRecipes(f.session(), { productId: pie.productId }))[0]!.batchCost).toBe("");
  }));

  it("says when a material has no cost", { timeout: 60000 }, () => inRollback(async (f) => {
    const salt = await f.product("T-salt", 0, 0), dish = await f.product("T-dish", 50);
    const { id } = ok(await saveRecipe({ name: "T dish", outputs: [{ variationId: dish.variationId, quantity: 1 }], ingredients: [{ variationId: salt.variationId, quantity: 1 }] }));
    expect((await recipeView(f.session(), id))!.noCost).toEqual(["T-salt"]);
    expect((await saleProfit(f.session(), dish.productId))!.own[0]).toMatchObject({ cost: null, profit: null }); // not "100 % margin"
  }));

  it("products that take their stock from another one: the same profit everywhere", { timeout: 90000 }, () => inRollback(async (f) => {
    const live = await f.product("T-live", 0, 0);
    await f.stockIn(live.variationId, 100, 80);
    const whole = await f.product("T-dressed", 150);
    const { id: recipeId } = ok(await saveRecipe({ name: "T dress", outputs: [{ variationId: whole.variationId, quantity: 10 }], ingredients: [{ variationId: live.variationId, quantity: 10 }] }));
    ok(await saveProduction({ status: "final", locationId: f.L, docDate: today, recipeId, outputs: [{ productId: whole.productId, variationId: whole.variationId, expectedQty: 10, quantity: 10, costSharePercent: 100, isPrimary: true }], ingredients: [{ productId: live.productId, variationId: live.variationId, quantity: 10 }] }));
    const curry = await f.cutFrom("T-curry", 200, whole.variationId, 1.25); // costs 1.25 × 80 = 100

    const now = (await saleProfit(f.session(), curry.productId))!;
    expect(now.own[0]).toMatchObject({ cost: "100", profit: "100", margin: 50, takes: { productId: whole.productId, quantity: "1.25", unitCost: "80" } });
    expect((await saleProfit(f.session(), whole.productId))!.others.map((x) => [x.productId, x.profit])).toEqual([[curry.productId, "100"]]);

    await f.sell(curry.variationId, 2, 200); // 400 for 2.5 kg that cost 200
    expect(await f.level(whole.variationId)).toBe(7.5);
    const row = (rows: Row[], name: string) => rows.find((r) => String(r.name ?? r.item) === name)!, n = (r: Row, k: string) => Number(r[k]);
    const sales = row(await f.report("sales-profit"), "T-curry");
    expect([n(sales, "revenue"), n(sales, "cogs"), n(sales, "profit")]).toEqual([400, 200, 200]);
    const prod = row(await f.report("production-profit"), "T-dressed");
    expect([n(prod, "sold"), n(prod, "revenue"), n(prod, "cogs"), n(prod, "profit")]).toEqual([2.5, 400, 200, 200]);
    const page = (await productProductionCosting(f.session(), whole.productId))!.summary!;
    expect([page.sold, page.revenue, page.profit]).toEqual(["2.5", "400", "200"]);
    const lots = row(await f.report("items-report"), "T-dressed");
    expect([n(lots, "qty"), n(lots, "price"), n(lots, "amount"), n(lots, "profit")]).toEqual([2.5, 160, 400, 200]);
    const made = row(await f.report("production"), "T-dressed");
    expect([n(made, "sold_qty"), n(made, "sold_value")]).toEqual([2.5, 400]);
  }));
});

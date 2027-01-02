import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { receiveStock, type Tx } from "../src/lib/services/stock";
import { cancelSaleTx, saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { mergeSalesTx } from "../src/lib/services/sale-merge-post";
import { REPORTS } from "../src/lib/reports/registry";
import type { ReportFilters, Row } from "../src/lib/reports/types";
import { cancelProduction, getRecipe, listProductions, saveProduction, saveRecipe } from "../src/lib/services/manufacturing";

/**
 * modules/manufacturing.md § Made when sold: a bill that sells more of a made product than is in stock takes the
 * ingredients out itself, and cancelling or editing it puts them back. Real actions, one transaction, rolled back.
 */
const h = vi.hoisted(() => ({ tx: null as unknown, session: null as unknown, log: [] as string[] }));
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
  const db = drizzle(client, { schema, casing: "snake_case", logger: { logQuery: (q, p) => { h.log.push(`${q} -- ${JSON.stringify(p)}`); } } });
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

const ON = { manufacturing: { make_when_sold: true } };
const warned = (sale: object) => (sale as { warnings?: string[] }).warnings ?? [];
type F = Awaited<ReturnType<typeof fixture>>;
const made = async (f: F, saleId: number) => (await f.tx.execute<{ id: number; status: string; doc_no: string; total: string; qty: string; v: number }>(sql`
  select d.id, d.status, d.doc_no, d.grand_total::numeric(18,2)::text as total, l.quantity::numeric(18,2)::text as qty, l.variation_id as v from documents d join document_lines l on l.document_id = d.id and l.is_output and l.line_no = 1
  where d.type = 'production' and d.parent_id = ${saleId} order by d.id`)).map((r) => ({ ...r, id: Number(r.id), v: Number(r.v) }));
/** What the sale's goods cost, as the ledger has it. */
const cogs = async (f: F, saleId: number) => Number((await f.tx.execute<{ c: string }>(sql`select -coalesce(sum(m.quantity * m.unit_cost), 0)::numeric(18,2) c from stock_movements m join document_lines l on l.id = m.document_line_id where l.document_id = ${saleId}`))[0]!.c);
/** Rice 40 a kg, 10 kg in stock; 1 kg makes 4 plates, and 8 for gas on the batch: a plate costs 12. */
async function biryani(f: F, more: Record<string, unknown> = {}) {
  const rice = await f.product("T-rice", 0, 40), dish = await f.product("T-biryani", 200);
  await f.stockIn(rice.variationId, 10, 40);
  const { id } = ok(await saveRecipe({ name: "T biryani", productionCost: 8, outputs: [{ variationId: dish.variationId, quantity: 4 }], ingredients: [{ variationId: rice.variationId, quantity: 1 }], ...more }));
  return { rice, dish, id };
}

run("recipe items made when sold", () => {
  it("does nothing until the business switches it on, and a recipe can be left out", { timeout: 60000 }, () => inRollback(async (f) => {
    const { rice, dish, id } = await biryani(f);
    const off = await f.sell(dish.variationId, 1, 200);
    expect(await made(f, off.id)).toEqual([]);
    expect([await f.level(rice.variationId), await f.level(dish.variationId)]).toEqual([10, -1]);
    f.setSession(ON);
    expect((await getRecipe(id, f.session()))!.makeWhenSold).toBe(true);
    ok(await saveRecipe({ id, name: "T biryani", makeWhenSold: false, outputs: [{ variationId: dish.variationId, quantity: 4 }], ingredients: [{ variationId: rice.variationId, quantity: 1 }] }));
    expect(await made(f, (await f.sell(dish.variationId, 1, 200)).id)).toEqual([]);
    ok(await saveRecipe({ id, name: "T biryani", outputs: [{ variationId: dish.variationId, quantity: 4 }], ingredients: [{ variationId: rice.variationId, quantity: 1 }] }));
    expect((await getRecipe(id, f.session()))!.makeWhenSold).toBe(false); // left out = as it was
  }));

  it("takes the ingredients, costs the sale, and gives all of it back on cancel", { timeout: 60000 }, () => inRollback(async (f) => {
    const { rice, dish } = await biryani(f); f.setSession(ON);
    const sale = await f.sell(dish.variationId, 2, 200);
    expect(warned(sale)).toEqual([]);
    expect([await f.level(rice.variationId), await f.level(dish.variationId)]).toEqual([9.5, 0]);
    expect(await cogs(f, sale.id)).toBe(24);
    const [b] = await made(f, sale.id);
    expect(b).toMatchObject({ status: "final", qty: "2.00", total: "24.00" });
    expect(b!.doc_no).toBeTruthy();
    const row = async (slug: string) => JSON.stringify((await f.report(slug)).filter((x) => JSON.stringify(x).includes("T-biryani")));
    for (const slug of ["sales-profit", "production-profit"]) expect(await row(slug)).toMatch(/"376(\.0+)?"|\b376\b/); // 400 - 24
    expect((await listProductions(f.session(), { made: "sold" })).rows.find((r) => r.id === b!.id)).toMatchObject({ forBill: sale.docNo });
    expect((await listProductions(f.session(), { made: "batches" })).rows.some((r) => r.id === b!.id)).toBe(false);
    // the batch goes with its bill, not by itself
    const no = await cancelProduction({ id: b!.id });
    expect(no).toMatchObject({ ok: false }); expect(JSON.stringify(no)).toContain(sale.docNo!);
    await cancelSaleTx(f.tx, f.session(), sale.id, null);
    expect([await f.level(rice.variationId), await f.level(dish.variationId)]).toEqual([10, 0]);
    expect(await f.worth(rice.variationId, dish.variationId)).toBe(400);
    expect((await made(f, sale.id))[0]!.status).toBe("cancelled");
  }));

  it("makes only what stock doesn't cover, over all the bill's lines, and through a half plate", { timeout: 60000 }, () => inRollback(async (f) => {
    const { rice, dish } = await biryani(f); f.setSession(ON);
    const half = await f.cutFrom("T-half", 110, dish.variationId, 0.5);
    await f.stockIn(dish.variationId, 1, 30); // one plate left from the morning
    const sale = await f.sell(dish.variationId, 2, 200, { lines: [{ variationId: dish.variationId, quantity: 2, unitPrice: 200, priceMode: "inclusive" }, { variationId: half.variationId, quantity: 2, unitPrice: 110, priceMode: "inclusive" }] });
    expect(await made(f, sale.id)).toMatchObject([{ qty: "2.00" }]); // 2 plates + 2 halves = 3, one was there
    expect([await f.level(rice.variationId), await f.level(dish.variationId)]).toEqual([9.5, 0]);
    expect(await cogs(f, sale.id)).toBe(54);
    const last = await f.sell(half.variationId, 1, 110);
    expect(await cogs(f, last.id)).toBe(6);
  }));

  it("makes a gravy that the dish needs, keeps by-products, and undoes both", { timeout: 60000 }, () => inRollback(async (f) => {
    f.setSession(ON);
    const onion = await f.product("T-onion", 0, 20), gravy = await f.product("T-gravy", 0), curry = await f.product("T-curry", 100), stock = await f.product("T-broth", 10);
    await f.stockIn(onion.variationId, 10, 20);
    ok(await saveRecipe({ name: "T gravy", outputs: [{ variationId: gravy.variationId, quantity: 2 }], ingredients: [{ variationId: onion.variationId, quantity: 1 }] }));
    ok(await saveRecipe({ name: "T curry", outputs: [{ variationId: curry.variationId, quantity: 1, costSharePercent: 80, isPrimary: true }, { variationId: stock.variationId, quantity: 1, costSharePercent: 20 }], ingredients: [{ variationId: gravy.variationId, quantity: 0.5 }, { variationId: onion.variationId, quantity: 0.25, wastePercent: 100 }] }));
    const sale = await f.sell(curry.variationId, 2, 100);
    expect((await made(f, sale.id)).map((m) => m.v)).toEqual([gravy.variationId, curry.variationId]);
    expect([await f.level(onion.variationId), await f.level(gravy.variationId), await f.level(curry.variationId), await f.level(stock.variationId)]).toEqual([8.5, 0, 0, 2]);
    expect(await cogs(f, sale.id)).toBe(24); // 1.5 kg of onion = 30, 80% of it
    // selling the by-product past its stock doesn't cook a curry
    expect(await made(f, (await f.sell(stock.variationId, 3, 10)).id)).toEqual([]);
    // the broth is sold, so that batch stays when the bill goes: the curries are in stock again, never an error
    await cancelSaleTx(f.tx, f.session(), sale.id, null);
    expect((await made(f, sale.id)).map((m) => m.status)).toEqual(["final", "final"]);
    expect([await f.level(onion.variationId), await f.level(curry.variationId)]).toEqual([8.5, 2]);
    const clean = await f.sell(curry.variationId, 3, 100); // two are there, one is made
    expect((await made(f, clean.id)).map((m) => m.qty)).toEqual(["0.50", "1.00"]);
  }));

  it("undoes dish and gravy together when nothing else used them", { timeout: 60000 }, () => inRollback(async (f) => {
    f.setSession(ON);
    const onion = await f.product("T-onion", 0, 20), gravy = await f.product("T-gravy", 0), curry = await f.product("T-curry", 100);
    await f.stockIn(onion.variationId, 10, 20);
    ok(await saveRecipe({ name: "T gravy", outputs: [{ variationId: gravy.variationId, quantity: 2 }], ingredients: [{ variationId: onion.variationId, quantity: 1 }] }));
    ok(await saveRecipe({ name: "T curry", outputs: [{ variationId: curry.variationId, quantity: 1 }], ingredients: [{ variationId: gravy.variationId, quantity: 0.5 }] }));
    const sale = await f.sell(curry.variationId, 2, 100);
    await cancelSaleTx(f.tx, f.session(), sale.id, null);
    expect([await f.level(onion.variationId), await f.level(gravy.variationId), await f.level(curry.variationId)]).toEqual([10, 0, 0]);
  }));

  it("doesn't use up as an ingredient what the same bill sells", { timeout: 60000 }, () => inRollback(async (f) => {
    f.setSession(ON);
    const egg = await f.product("T-egg", 10, 5), omelette = await f.product("T-omelette", 40);
    await f.stockIn(egg.variationId, 2, 5);
    ok(await saveRecipe({ name: "T omelette", outputs: [{ variationId: omelette.variationId, quantity: 1 }], ingredients: [{ variationId: egg.variationId, quantity: 2 }] }));
    const sale = await f.sell(egg.variationId, 1, 10, { lines: [{ variationId: omelette.variationId, quantity: 1, unitPrice: 40, priceMode: "inclusive" }, { variationId: egg.variationId, quantity: 1, unitPrice: 10, priceMode: "inclusive" }] });
    expect(await f.level(egg.variationId)).toBe(-1);
    expect(warned(sale).join()).toContain("T-egg"); // the cashier hears which ingredient ran out
    expect(await cogs(f, sale.id)).toBe(15);
  }));

  it("refuses when overselling is off, and prices an ingredient nobody bought yet", { timeout: 60000 }, () => inRollback(async (f) => {
    f.setSession(ON);
    const oil = await f.product("T-oil", 0, 100), fries = await f.product("T-fries", 50);
    ok(await saveRecipe({ name: "T fries", outputs: [{ variationId: fries.variationId, quantity: 1 }], ingredients: [{ variationId: oil.variationId, quantity: 0.1 }] }));
    const sale = await f.sell(fries.variationId, 1, 50);
    expect(await cogs(f, sale.id)).toBe(10); // the purchase price on the product
    expect(warned(sale).join()).toContain("T-oil");
    f.setSession({ ...ON, pos: { allow_overselling: false } });
    await expect(f.sell(fries.variationId, 1, 50)).rejects.toThrow(/T-fries can't be made: T-oil/);
  }));

  it("makes again what an edited bill needs, and a merged bill keeps what was made for it", { timeout: 60000 }, () => inRollback(async (f) => {
    const { rice, dish } = await biryani(f); f.setSession(ON);
    const who = { contactId: await f.contact() };
    const a = await f.sell(dish.variationId, 4, 200, who);
    await f.sell(dish.variationId, 1, 200, { ...who, id: a.id });
    expect((await made(f, a.id)).map((m) => [m.status, m.qty])).toEqual([["cancelled", "4.00"], ["final", "1.00"]]);
    expect([await f.level(rice.variationId), await f.level(dish.variationId)]).toEqual([9.75, 0]);
    const b = await f.sell(dish.variationId, 1, 200, who);
    await mergeSalesTx(f.tx, f.session(), a.id, [b.id], false);
    expect((await made(f, a.id)).filter((m) => m.status === "final")).toHaveLength(2);
    await cancelSaleTx(f.tx, f.session(), a.id, null);
    expect([await f.level(rice.variationId), await f.level(dish.variationId)]).toEqual([10, 0]);
    expect(await f.worth(rice.variationId, dish.variationId)).toBe(400);
  }));

  it("takes the batch number before it locks stock, like a batch someone enters (no deadlock between the two)", { timeout: 60000 }, () => inRollback(async (f) => {
    const { dish } = await biryani(f); f.setSession(ON);
    const who = { contactId: await f.contact() };
    await f.sell(dish.variationId, 1, 200, who); // the series exists from here on
    const order = async (go: () => Promise<unknown>) => {
      h.log.length = 0; await go();
      return [h.log.findIndex((q) => /from number_sequences[\s\S]*for update/.test(q) && q.includes('"production"')), h.log.findIndex((q) => /from stock_levels[\s\S]*for update/.test(q))] as const;
    };
    const sold = { id: 0 };
    for (const go of [async () => { sold.id = (await f.sell(dish.variationId, 2, 200, who)).id; }, () => f.sell(dish.variationId, 3, 200, { ...who, id: sold.id })]) {
      const [number, stock] = await order(go);
      expect(number).toBeGreaterThan(-1);
      expect(stock).toBeGreaterThan(number);
    }
  }));

  it("sells a batch someone entered first", { timeout: 60000 }, () => inRollback(async (f) => {
    const { rice, dish, id } = await biryani(f); f.setSession(ON);
    ok(await saveProduction({ status: "final", locationId: f.L, docDate: today, recipeId: id, batchMultiplier: 1, productionCost: 8, outputs: [{ ...dish, quantity: 4, expectedQty: 4, costSharePercent: 100, isPrimary: true }], ingredients: [{ ...rice, quantity: 1 }] }));
    expect(await made(f, (await f.sell(dish.variationId, 4, 200)).id)).toEqual([]);
    expect(await f.level(rice.variationId)).toBe(9);
  }));
});

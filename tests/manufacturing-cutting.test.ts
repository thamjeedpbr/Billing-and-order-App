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
import { saveRecipe, getRecipeForProduction, saveProduction, cancelProduction } from "../src/lib/services/manufacturing";

/**
 * Cutting one raw product into many (a broiler into meat, liver, heart, gizzard, feet, bones): through a recipe, and
 * with no recipe at all. Real actions, one transaction, rolled back (same harness as stock-services.test.ts).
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
  const product = async (name: string, sell = 100) => {
    const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${bid}, ${name}, ${name}, ${unit!.id}, true) returning id`);
    const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc, purchase_price_exc) values (${bid}, ${p!.id}, ${name}, ${sell}, 0) returning id`);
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
  return { tx, L, session: () => h.session as Session, setSession, product, stockIn, level, worth, lines, contact };
}

run("cutting one product into many", () => {
  it("a recipe with six outputs: stock, costs and a scaled batch", { timeout: 60000 }, async () => {
    await inRollback(async (f) => {
      const bird = await f.product("T-broiler");
      const meat = await f.product("T-meat", 240), liver = await f.product("T-liver", 120), heart = await f.product("T-heart", 100), gizzard = await f.product("T-gizzard", 140), feet = await f.product("T-feet", 60), bones = await f.product("T-bones", 30);
      await f.stockIn(bird.variationId, 50, 110); // 50 kg at ₹110
      const recipe = ok(await saveRecipe({ name: "T broiler into cuts (10 kg)", costAllocation: "manual_percent",
        outputs: [
          { productId: meat.productId, variationId: meat.variationId, quantity: 6.5, costSharePercent: 78, isPrimary: true },
          { productId: liver.productId, variationId: liver.variationId, quantity: 0.4, costSharePercent: 6 },
          { productId: heart.productId, variationId: heart.variationId, quantity: 0.2, costSharePercent: 3 },
          { productId: gizzard.productId, variationId: gizzard.variationId, quantity: 0.3, costSharePercent: 5 },
          { productId: feet.productId, variationId: feet.variationId, quantity: 0.5, costSharePercent: 4 },
          { productId: bones.productId, variationId: bones.variationId, quantity: 1.2, costSharePercent: 4 },
        ],
        ingredients: [{ productId: bird.productId, variationId: bird.variationId, quantity: 10 }] }));
      const r = (await getRecipeForProduction(recipe.id, f.L, f.session()))!;
      expect(r.outputs).toHaveLength(6);
      expect(r.ingredients[0]!.stockOnHand).toBe(50);

      // two batches (20 kg), as the production screen scales it; the liver came out a little short
      const m = 2;
      const prod = ok(await saveProduction({ status: "final", locationId: f.L, docDate: today, recipeId: recipe.id, batchMultiplier: m,
        outputs: r.outputs.map((o) => ({ productId: o.productId, variationId: o.variationId, expectedQty: Number(o.quantity) * m, quantity: o.variationId === liver.variationId ? 0.7 : Number(o.quantity) * m, costSharePercent: Number(o.costSharePercent), isPrimary: o.isPrimary })),
        ingredients: r.ingredients.map((i) => ({ productId: i.productId, variationId: i.variationId, quantity: Number(i.quantity) * m })) }));
      expect(await f.level(bird.variationId)).toBe(30);
      expect(await f.level(meat.variationId)).toBe(13);
      expect(await f.level(liver.variationId)).toBe(0.7);
      const ls = await f.lines(prod.id);
      const outTotal = ls.filter((l) => l.is_output).reduce((a, l) => a + Number(l.total), 0);
      expect(outTotal).toBeCloseTo(2200, 2); // 20 kg × ₹110, all of it carried by the cuts
      expect(Number(ls.find((l) => l.variation_id === meat.variationId)!.unit)).toBeCloseTo(132, 2); // 78 % of 2,200 over 13 kg
      // the value of stock did not change: what left the broiler arrived on the cuts
      expect(await f.worth(bird.variationId, meat.variationId, liver.variationId, heart.variationId, gizzard.variationId, feet.variationId, bones.variationId)).toBeCloseTo(5500, 0);

      ok(await cancelProduction({ id: prod.id }));
      expect(await f.level(bird.variationId)).toBe(50);
      expect(await f.level(meat.variationId)).toBe(0);
    });
  });

  it("no recipe: inputs and outputs typed straight in", { timeout: 60000 }, async () => {
    await inRollback(async (f) => {
      const bird = await f.product("T-broiler2"), meat = await f.product("T-meat2", 240), liver = await f.product("T-liver2", 120);
      await f.stockIn(bird.variationId, 20, 100);
      const base = { status: "final" as const, locationId: f.L, docDate: today, ingredients: [{ productId: bird.productId, variationId: bird.variationId, quantity: 5 }] };
      // shares that do not add up are refused, with the figure
      const bad = await saveProduction({ ...base, outputs: [{ productId: meat.productId, variationId: meat.variationId, expectedQty: 3.2, quantity: 3.2, costSharePercent: 90, isPrimary: true }, { productId: liver.productId, variationId: liver.variationId, expectedQty: 0.2, quantity: 0.2, costSharePercent: 0 }] });
      expect(bad.ok).toBe(false);
      const prod = ok(await saveProduction({ ...base, outputs: [{ productId: meat.productId, variationId: meat.variationId, expectedQty: 3.2, quantity: 3.2, costSharePercent: 90, isPrimary: true }, { productId: liver.productId, variationId: liver.variationId, expectedQty: 0.2, quantity: 0.2, costSharePercent: 10 }] }));
      expect(prod.docNo).toBeTruthy();
      expect(await f.level(bird.variationId)).toBe(15);
      expect(await f.level(meat.variationId)).toBe(3.2);
      expect(await f.worth(bird.variationId, meat.variationId, liver.variationId)).toBeCloseTo(2000, 0);

      // once some of the meat is sold the batch can no longer be cancelled
      await saveSaleTx(f.tx, f.session(), saleSchema.parse({ status: "final", subType: "invoice", contactId: await f.contact(), locationId: f.L, docDate: null, payments: [], lines: [{ variationId: meat.variationId, quantity: 1, unitPrice: 240, priceMode: "inclusive" }] }));
      const cancel = await cancelProduction({ id: prod.id });
      expect(cancel.ok).toBe(false);
      if (!cancel.ok) expect(cancel.error.message).toMatch(/already partly used/);
    });
  });

  it("the edges: nothing came out, short or uncosted inputs, locked books", { timeout: 60000 }, async () => {
    await inRollback(async (f) => {
      const bird = await f.product("T-broiler3"), meat = await f.product("T-meat3", 240), liver = await f.product("T-liver3", 120);
      await f.stockIn(bird.variationId, 20, 100);
      const out = (qtyLiver: number) => [{ productId: meat.productId, variationId: meat.variationId, expectedQty: 6.5, quantity: 6.5, costSharePercent: 90, isPrimary: true }, { productId: liver.productId, variationId: liver.variationId, expectedQty: 0.4, quantity: qtyLiver, costSharePercent: 10 }];
      const ing = (q: number) => [{ productId: bird.productId, variationId: bird.variationId, quantity: q }];
      const all = [bird.variationId, meat.variationId, liver.variationId];

      // 1. No liver in this bird: its 10 % share goes to the meat, so no part of the bird's cost disappears
      const zero = ok(await saveProduction({ status: "final", locationId: f.L, docDate: today, outputs: out(0), ingredients: ing(10) }));
      expect(zero.noOutput).toEqual(["T-liver3"]);
      expect(await f.worth(...all)).toBeCloseTo(2000, 0);
      const zl = await f.lines(zero.id);
      expect(Number(zl.find((l) => l.variation_id === meat.variationId)!.total)).toBeCloseTo(1000, 2);
      expect(Number(zl.find((l) => l.variation_id === liver.variationId)!.total)).toBe(0);

      // 2. More input than there is: allowed while the shop allows negative stock, costed at the last known cost…
      const short = ok(await saveProduction({ status: "final", locationId: f.L, docDate: today, outputs: out(0.4), ingredients: ing(25) }));
      expect(short.wentNegative).toEqual([{ name: "T-broiler3", level: "-15" }]);
      expect(Number((await f.lines(short.id)).find((l) => !l.is_output)!.total)).toBeCloseTo(2500, 2);
      // …and refused when negative inputs are switched off
      f.setSession({ manufacturing: { allow_negative: false } });
      const blocked = await saveProduction({ status: "final", locationId: f.L, docDate: today, outputs: out(0.4), ingredients: ing(25) });
      expect(blocked.ok).toBe(false);
      f.setSession({});

      // 3. An input that is not in stock and was never costed would make free stock: refused, with what to do
      const ghost = await f.product("T-never-bought");
      const free = await saveProduction({ status: "final", locationId: f.L, docDate: today, outputs: [{ productId: meat.productId, variationId: meat.variationId, expectedQty: 1, quantity: 1 }], ingredients: [{ productId: ghost.productId, variationId: ghost.variationId, quantity: 2 }] });
      expect(free.ok).toBe(false);
      if (!free.ok) expect(free.error.message).toMatch(/no cost yet/);

      // 4. Books locked to the end of 2021: a production dated inside the locked period is refused; a draft is not stock yet
      await f.tx.execute(sql`update businesses set books_locked_until = '2021-12-31'`);
      const one = { locationId: f.L, docDate: "2020-01-15", outputs: [{ productId: meat.productId, variationId: meat.variationId, expectedQty: 1, quantity: 1 }], ingredients: ing(1) };
      const old = await saveProduction({ ...one, status: "final" });
      expect(old.ok).toBe(false);
      if (!old.ok) expect(old.error.message).toMatch(/locked/i);
      expect((await saveProduction({ ...one, status: "draft" })).ok).toBe(true);
      await f.tx.execute(sql`update businesses set books_locked_until = null`);

      // 5. Shares worked out from selling prices still add up to 100 with many outputs
      const many = [];
      for (let i = 0; i < 9; i++) many.push(await f.product(`T-part${i}`, 37 + i * 13));
      const rec = ok(await saveRecipe({ name: "T by value", costAllocation: "by_sale_value", outputs: many.map((p, i) => ({ productId: p.productId, variationId: p.variationId, quantity: 0.3 + i * 0.17, costSharePercent: 0, isPrimary: i === 0 })), ingredients: ing(10) }));
      const r = (await getRecipeForProduction(rec.id, f.L, f.session()))!;
      expect(Math.abs(r.outputs.reduce((a, o) => a + Number(o.costSharePercent), 0) - 100)).toBeLessThanOrEqual(0.05);
    });
  });
});

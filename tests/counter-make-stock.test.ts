import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { receiveStock, type Tx } from "../src/lib/services/stock";
import { saveRecipe, saveProduction } from "../src/lib/services/manufacturing";
import { counterMakeItems, counterMakeStock, counterRecipes } from "../src/lib/services/counter-production";

/**
 * Simple POS › More › Make stock (counter-production.ts): a recipe's batch scaled from what went in, a batch with no
 * recipe costed by selling value, a draft for someone who may not finalise, and nothing without the module.
 * Real actions, one transaction, rolled back (same harness as manufacturing-cutting.test.ts).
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
type R<T> = { ok: true; data: T } | { ok: false; error: { message: string } };
function ok<T>(r: R<T>): T { if (!r.ok) throw new Error(`action failed: ${r.error.message}`); return r.data; }

run("make stock at the counter", () => {
  it("recipe batch, no-recipe batch by selling value, draft without finalise, module off", { timeout: 60000 }, async () => {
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
        const login = (opts: { without?: string[]; manufacturing?: boolean } = {}) => {
          h.session = { user: { ...user, maxSalesDiscountPercent: null }, business: { ...business, enabledModules: { ...(business.enabledModules as object), manufacturing: opts.manufacturing ?? true }, transactionEditDays: 30 },
            permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => !opts.without?.includes(k))), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        };
        login();
        const product = async (name: string, sell: number, manageStock = true) => {
          const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${bid}, ${name}, ${name}, ${unit!.id}, ${manageStock}) returning id`);
          const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc, purchase_price_exc) values (${bid}, ${p!.id}, ${name}, ${sell}, 0) returning id`);
          return { productId: Number(p!.id), variationId: Number(v!.id), name };
        };
        const level = async (v: number) => Number((await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${v} and location_id = ${L}`))[0]?.q ?? 0);
        const doc = async (id: number) => (await tx.execute<{ status: string; meta: Record<string, unknown>; notes: string }>(sql`select status, meta, notes from documents where id = ${id}`))[0]!;
        const lines = async (id: number) => (await tx.execute<{ variation_id: string; is_output: boolean; quantity: string; expected_qty: string; share: string; total: string }>(sql`select variation_id, is_output, quantity, expected_qty, cost_share_percent share, line_total total from document_lines where document_id = ${id} order by line_no`))
          .map((l) => ({ ...l, variation_id: Number(l.variation_id) }));

        const bird = await product("T-broiler", 0), meat = await product("T-curry-cut", 240), liver = await product("T-liver", 120), service = await product("T-cutting-charge", 20, false);
        const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${bid}, ${L}, 'opening_stock', 'final', now(), ${user.id}) returning id`);
        const [ln] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${bird.productId}, ${bird.variationId}, 40) returning id`);
        await receiveStock(tx, { businessId: bid, locationId: L, variationId: bird.variationId, productId: bird.productId, createdBy: user.id, type: "opening", qty: 40, unitCost: 110, documentId: Number(d!.id), documentLineId: Number(ln!.id), movedAt: new Date(), batch: {} });

        // the recipe the owner made (1 kg broiler → 0.7 kg curry cut, 0.05 kg liver; shares 90 / 10)
        const recipe = ok(await saveRecipe({ name: "T broiler cutting", costAllocation: "manual_percent",
          outputs: [{ productId: meat.productId, variationId: meat.variationId, quantity: 0.7, costSharePercent: 90, isPrimary: true }, { productId: liver.productId, variationId: liver.variationId, quantity: 0.05, costSharePercent: 10 }],
          ingredients: [{ productId: bird.productId, variationId: bird.variationId, quantity: 1 }] }));

        // the counter lists it, and only stock items can come out
        const listed = (await counterRecipes()).find((r) => r.id === recipe.id);
        expect(listed).toMatchObject({ name: "T broiler cutting", inputs: "T-broiler", outputs: "t-curry-cut, t-liver" });
        expect((await counterMakeItems("T-cutting", "out", L)).map((i) => i.variationId)).not.toContain(service.variationId);
        expect((await counterMakeItems("T-broiler", "in", L)).find((i) => i.variationId === bird.variationId)?.stock).toBe(40);

        // 1. With the recipe: 12 kg went in (made 12 times); curry cut weighed 8.25, liver left at what the recipe expects.
        //    The recipe's shares are read on the server, whatever the device sends.
        const a = ok(await counterMakeStock({ locationId: L, recipeId: recipe.id, batchMultiplier: 12,
          ingredients: [{ variationId: bird.variationId, quantity: 12 }],
          outputs: [{ variationId: meat.variationId, expectedQty: 8.4, quantity: 8.25, isPrimary: true }, { variationId: liver.variationId, expectedQty: 0.6, quantity: 0.6 }] }));
        expect(a.draft).toBe(false);
        expect(a.docNo).toBeTruthy();
        expect(await level(bird.variationId)).toBe(28);
        expect(await level(meat.variationId)).toBe(8.25);
        const la = await lines(a.id);
        expect(la.filter((l) => l.is_output).map((l) => Number(l.share))).toEqual([90, 10]);
        expect(Number(la.find((l) => l.variation_id === meat.variationId)!.total)).toBeCloseTo(1188, 2); // 12 × 110 × 90 %
        expect(Number(la.find((l) => l.variation_id === meat.variationId)!.expected_qty)).toBe(8.4);
        expect((await doc(a.id)).meta).toMatchObject({ recipeId: recipe.id, batchMultiplier: 12, productionCost: 0 });

        // 2. No recipe: 5 kg broiler → 4.2 kg curry cut (₹240) + 0.3 kg liver (₹120). Cost 550 split by selling value:
        //    liver 36 / 1,044 of it, not half and not nothing
        const b = ok(await counterMakeStock({ locationId: L, recipeId: null,
          ingredients: [{ variationId: bird.variationId, quantity: 5 }],
          outputs: [{ variationId: meat.variationId, quantity: 4.2, expectedQty: 4.2, isPrimary: true }, { variationId: liver.variationId, quantity: 0.3, expectedQty: 0.3 }] }));
        const lb = await lines(b.id);
        const liverCost = Number(lb.find((l) => l.variation_id === liver.variationId)!.total);
        expect(liverCost).toBeCloseTo(550 * 36 / 1044, 1);
        expect(liverCost + Number(lb.find((l) => l.variation_id === meat.variationId)!.total)).toBeCloseTo(550, 2);
        expect((await doc(b.id)).meta).toMatchObject({ costAllocation: "by_sale_value", recipeId: null });
        expect(await level(bird.variationId)).toBe(23);

        // the full Production screen splits the same way when asked to
        const full = ok(await saveProduction({ status: "final", locationId: L, costSplit: "sale_value",
          outputs: [{ productId: 0, variationId: meat.variationId, expectedQty: 1.4, quantity: 1.4, costSharePercent: 100, isPrimary: true }, { productId: 0, variationId: liver.variationId, expectedQty: 0.1, quantity: 0.1, costSharePercent: 0 }],
          ingredients: [{ productId: 0, variationId: bird.variationId, quantity: 2 }] }));
        expect(Number((await lines(full.id)).find((l) => l.variation_id === liver.variationId)!.share)).toBeCloseTo(3.4483, 4);

        // 3. Someone who may make but not finalise: saved as a draft, stock untouched
        login({ without: ["manufacturing.production.finalise"] });
        const c = ok(await counterMakeStock({ locationId: L, recipeId: null, ingredients: [{ variationId: bird.variationId, quantity: 1 }], outputs: [{ variationId: meat.variationId, quantity: 0.8, isPrimary: true }] }));
        expect(c).toMatchObject({ draft: true, docNo: null });
        expect((await doc(c.id)).status).toBe("draft");
        expect(await level(bird.variationId)).toBe(21);

        // nothing weighed, or nothing in: refused with a plain message
        login();
        const none = await counterMakeStock({ locationId: L, recipeId: null, ingredients: [{ variationId: bird.variationId, quantity: 1 }], outputs: [{ variationId: meat.variationId, quantity: 0 }] });
        expect(none.ok ? "" : none.error.message).toBe("Enter how much came out");
        const empty = await counterMakeStock({ locationId: L, recipeId: null, ingredients: [], outputs: [{ variationId: meat.variationId, quantity: 1 }] });
        expect(empty.ok ? "" : empty.error.message).toBe("Add what went in");

        // 4. Manufacturing module off: no recipes, no items, and saving is refused
        login({ manufacturing: false });
        expect(await counterRecipes()).toEqual([]);
        expect(await counterMakeItems("", "in", L)).toEqual([]);
        const off = await counterMakeStock({ locationId: L, recipeId: null, ingredients: [{ variationId: bird.variationId, quantity: 1 }], outputs: [{ variationId: meat.variationId, quantity: 0.8 }] });
        expect(off.ok).toBe(false);

        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally { h.tx = null; h.session = null; await client.end(); }
  });
});

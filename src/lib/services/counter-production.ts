"use server";
import { and, desc, eq, gte, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { can, requireSession } from "@/lib/auth/session";
import type { ActionResult } from "@/lib/validation/common";
import { localDate } from "@/lib/reports/range";
import { saveProduction, stockOnHandAction } from "./manufacturing";

/**
 * Simple POS › More › Make stock (docs/mockups/simple-make-stock.html): pick a recipe the owner made — or none — say how
 * much went in, weigh what came out, add to stock. Recipes are never made or changed here. It is the same production
 * the Productions window saves (manufacturing.ts saveProduction): a recipe's cost shares, or with no recipe the cost
 * split by selling value. No production cost is asked: labour and power stay as expenses.
 */

const PERM = "manufacturing.production.create"; // can() also checks the Manufacturing module is on

export type CounterRecipe = { id: number; name: string; inputs: string; outputs: string; usedToday: boolean };
export type CounterMakeItem = { variationId: number; name: string; unit: string | null; stock: number | null; usedBefore: boolean };

const nameOf = (product: string, variation: string | null) => (variation && variation !== "DEFAULT" ? `${product} - ${variation}` : product);

/** Active recipes, the ones made most in the last 30 days first, each with a one-line "what goes in → what comes out". */
export async function counterRecipes(): Promise<CounterRecipe[]> {
  const session = await requireSession();
  if (!can(session, PERM)) return [];
  const db = await getDb(); const bid = session.business!.id;
  const recipes = await db.select({ id: s.recipes.id, name: s.recipes.name }).from(s.recipes)
    .where(and(eq(s.recipes.businessId, bid), eq(s.recipes.isActive, true), isNull(s.recipes.deletedAt))).orderBy(s.recipes.name).limit(200);
  if (!recipes.length) return [];
  const ids = recipes.map((r) => r.id);
  const since = new Date(Date.now() - 30 * 864e5);
  const today = localDate(session.business!.timeZone ?? "Asia/Kolkata");
  const [ins, outs, used] = await Promise.all([
    db.select({ recipeId: s.recipeIngredients.recipeId, product: s.products.name, variation: s.variations.name }).from(s.recipeIngredients)
      .innerJoin(s.products, eq(s.products.id, s.recipeIngredients.productId)).innerJoin(s.variations, eq(s.variations.id, s.recipeIngredients.variationId))
      .where(inArray(s.recipeIngredients.recipeId, ids)).orderBy(s.recipeIngredients.sortOrder),
    db.select({ recipeId: s.recipeOutputs.recipeId, product: s.products.name, variation: s.variations.name }).from(s.recipeOutputs)
      .innerJoin(s.products, eq(s.products.id, s.recipeOutputs.productId)).innerJoin(s.variations, eq(s.variations.id, s.recipeOutputs.variationId))
      .where(inArray(s.recipeOutputs.recipeId, ids)).orderBy(desc(s.recipeOutputs.isPrimary), s.recipeOutputs.sortOrder),
    db.select({ recipeId: sql<number>`(${s.documents.meta}->>'recipeId')::int`, n: sql<number>`count(*)::int`, last: sql<string>`max(${s.documents.docDate})::date::text` }).from(s.documents)
      .where(and(eq(s.documents.businessId, bid), eq(s.documents.type, "production"), eq(s.documents.status, "final"), gte(s.documents.docDate, since), sql`${s.documents.meta}->>'recipeId' is not null`))
      .groupBy(sql`(${s.documents.meta}->>'recipeId')::int`),
  ]);
  const list = (rows: typeof ins, id: number) => rows.filter((r) => r.recipeId === id).map((r) => nameOf(r.product, r.variation).toLowerCase());
  const short = (xs: string[]) => (xs.length > 5 ? `${xs.slice(0, 5).join(", ")} +${xs.length - 5}` : xs.join(", "));
  const count = new Map(used.map((u) => [Number(u.recipeId), u]));
  return recipes
    .map((r) => {
      const i = list(ins, r.id), o = list(outs, r.id);
      const name = (xs: string[]) => short(xs).replace(/^./, (c) => c.toUpperCase());
      return { id: r.id, name: r.name, inputs: name(i), outputs: short(o), usedToday: count.get(r.id)?.last === today, n: count.get(r.id)?.n ?? 0 };
    })
    .filter((r) => r.inputs && r.outputs) // a recipe with nothing in or out can't be made
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name))
    .map((r) => ({ id: r.id, name: r.name, inputs: r.inputs, outputs: r.outputs, usedToday: r.usedToday }));
}

/**
 * Items for "What went in" (side "in": anything whose stock can be taken, cut-to-order ones included) or "What came out"
 * (side "out": items that keep their own stock). Items used on that side of a batch in the last 60 days come first.
 * `stock` is what is on hand here, in the item's own units (null while unknown).
 */
export async function counterMakeItems(q: string, side: "in" | "out", locationId: number): Promise<CounterMakeItem[]> {
  const session = await requireSession();
  if (!can(session, PERM)) return [];
  const db = await getDb(); const bid = session.business!.id;
  const term = `%${q.trim()}%`; const has = q.trim().length > 0;
  const since = new Date(Date.now() - 60 * 864e5);
  const recent = await db.select({ variationId: s.documentLines.variationId, last: sql<string>`max(${s.documents.docDate})` }).from(s.documentLines)
    .innerJoin(s.documents, eq(s.documents.id, s.documentLines.documentId))
    .where(and(eq(s.documents.businessId, bid), eq(s.documents.type, "production"), eq(s.documents.status, "final"), gte(s.documents.docDate, since), eq(s.documentLines.isOutput, side === "out")))
    .groupBy(s.documentLines.variationId).orderBy(desc(sql`max(${s.documents.docDate})`)).limit(30);
  const order = new Map(recent.map((r, i) => [r.variationId!, i]));

  const stockable = side === "out" ? eq(s.products.manageStock, true) : or(eq(s.products.manageStock, true), sql`${s.products.stockFromVariationId} is not null`);
  const match = has ? or(ilike(s.products.name, term), ilike(s.products.nameAr, term), sql`(${s.variations.name} <> 'DEFAULT' and ${s.variations.name} ilike ${term})`, ilike(s.variations.sku, term), eq(s.variations.barcode, q.trim())) : undefined;
  const load = (extra: ReturnType<typeof and> | undefined, limit: number) => db.select({ variationId: s.variations.id, product: s.products.name, variation: s.variations.name, unit: s.units.shortName })
    .from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId)).leftJoin(s.units, eq(s.units.id, s.products.unitId))
    .where(and(eq(s.variations.businessId, bid), isNull(s.variations.deletedAt), isNull(s.products.deletedAt), eq(s.products.isActive, true), stockable, match, extra))
    .orderBy(s.products.name, s.variations.id).limit(limit);
  const [mine, rest] = await Promise.all([order.size ? load(inArray(s.variations.id, [...order.keys()]), 30) : Promise.resolve([]), load(undefined, has ? 30 : 24)]);
  const seen = new Set<number>();
  const rows = [...[...mine].sort((a, b) => order.get(a.variationId)! - order.get(b.variationId)!), ...rest].filter((r) => (seen.has(r.variationId) ? false : (seen.add(r.variationId), true)));
  const stock = rows.length ? await stockOnHandAction(rows.map((r) => r.variationId), locationId) : {};
  return rows.map((r) => ({ variationId: r.variationId, name: nameOf(r.product, r.variation), unit: r.unit, stock: stock[r.variationId] ?? 0, usedBefore: order.has(r.variationId) }));
}

const makeSchema = z.object({
  locationId: z.coerce.number().int().positive(),
  recipeId: z.coerce.number().int().positive().nullable().default(null),
  /** how many times the recipe was made (what went in ÷ the recipe's quantity) */
  batchMultiplier: z.coerce.number().positive().default(1),
  ingredients: z.array(z.object({ variationId: z.coerce.number().int().positive(), quantity: z.coerce.number().positive("Enter how much went in") })).min(1, "Add what went in").max(50),
  outputs: z.array(z.object({
    variationId: z.coerce.number().int().positive(),
    expectedQty: z.coerce.number().min(0).default(0),
    quantity: z.coerce.number().min(0, "Enter how much came out"),
    isPrimary: z.boolean().default(false),
  })).min(1, "Add what came out").max(50),
});
export type CounterMake = z.input<typeof makeSchema>;

/**
 * Save the batch. Finalised (stock moves now) when this person may finalise productions; otherwise kept as a draft for
 * the owner to check and finalise from Productions. A recipe's cost shares are read here, never taken from the device.
 */
export async function counterMakeStock(raw: CounterMake): Promise<ActionResult<{ id: number; docNo: string | null; draft: boolean; wentNegative: Array<{ name: string; level: string }>; noOutput: string[] }>> {
  const session = await requireSession();
  const parsed = makeSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: { code: "VALIDATION", message: parsed.error.issues[0]?.message ?? "Check the quantities" } };
  const input = parsed.data;
  if (!input.outputs.some((o) => o.quantity > 0)) return { ok: false, error: { code: "VALIDATION", message: "Enter how much came out" } };
  const db = await getDb();
  let shares = new Map<number, number>();
  if (input.recipeId) {
    const rows = await db.select({ variationId: s.recipeOutputs.variationId, share: s.recipeOutputs.costSharePercent }).from(s.recipeOutputs)
      .innerJoin(s.recipes, eq(s.recipes.id, s.recipeOutputs.recipeId))
      .where(and(eq(s.recipeOutputs.recipeId, input.recipeId), eq(s.recipes.businessId, session.business!.id)));
    shares = new Map(rows.map((r) => [r.variationId, Number(r.share)]));
  }
  const draft = !can(session, "manufacturing.production.finalise");
  const r = await saveProduction({
    status: draft ? "draft" : "final",
    locationId: input.locationId,
    docDate: localDate(session.business!.timeZone ?? "Asia/Kolkata"),
    recipeId: input.recipeId,
    batchMultiplier: input.batchMultiplier,
    productionCostType: "fixed", productionCost: 0, recordCostExpense: false,
    costSplit: input.recipeId ? "shares" : "sale_value",
    notes: "Made at the counter",
    outputs: input.outputs.map((o) => ({ productId: 0, variationId: o.variationId, expectedQty: o.expectedQty, quantity: o.quantity, wastedQty: 0, costSharePercent: input.outputs.length === 1 ? 100 : shares.get(o.variationId) ?? 0, isPrimary: o.isPrimary })),
    ingredients: input.ingredients.map((i) => ({ productId: 0, variationId: i.variationId, quantity: i.quantity })),
  });
  if (!r.ok) return r;
  return { ok: true, data: { id: r.data.id, docNo: r.data.docNo, draft, wentNegative: r.data.wentNegative ?? [], noOutput: r.data.noOutput ?? [] } };
}

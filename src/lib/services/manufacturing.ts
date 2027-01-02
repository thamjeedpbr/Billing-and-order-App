"use server";

import { revalidatePath } from "next/cache";
import { and, desc, eq, ilike, inArray, isNull, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action } from "@/lib/actions";
import { AppError } from "@/lib/errors";
import { can, ForbiddenError, type Session, assertServerSession } from "@/lib/auth/session";
import { issueStock, receiveStock, reverseDocumentStock, stockTargetsFor } from "./stock";
import { nextNumber } from "./numbering";
import { ulid } from "ulid";
import { allocateBatchCost, saleValueShares } from "./manufacturing-cost";
import { atLocalDate } from "@/lib/dates";
import { assertOpenPeriod } from "./period-lock";
import { createExpenseTx } from "./expense-post";
import { logEvent } from "@/lib/db/log";
import { assertMyLocation, inMyLocations, myLocationsWhere } from "@/lib/auth/locations";
import { syncPlanProgress } from "./planning-data";

const D = (v: string | number | Decimal | null | undefined) => new Decimal(v ?? 0);
const s4 = (v: Decimal) => v.toDecimalPlaces(4).toString();


// ==========================================
// RECIPES (BOM)
// ==========================================

const recipeSchema = z.object({
  id: z.coerce.number().int().optional().nullable(),
  name: z.string().trim().min(1, "Recipe name is required"),
  costAllocation: z.enum(["manual_percent", "by_sale_value", "primary_only"]).default("manual_percent"),
  productionCostType: z.enum(["fixed", "percentage", "per_unit"]).default("fixed"),
  productionCost: z.coerce.number().min(0).default(0),
  instructions: z.string().trim().max(5000).optional().nullable(),
  /** print the instructions on the kitchen's slip; left out = as it was (a new recipe: yes) */
  printInstructions: z.boolean().optional(),
  /** sold with none in stock: make it then, taking the ingredients out; left out = as it was (a new recipe: yes) */
  makeWhenSold: z.boolean().optional(),
  isActive: z.boolean().default(true),
  outputs: z.array(z.object({
    /** follows the variation: the service sets it, whatever is sent */
    productId: z.coerce.number().int().default(0),
    variationId: z.coerce.number().int(),
    quantity: z.coerce.number().positive("Batch output quantity must be greater than 0"),
    unitId: z.coerce.number().int().optional().nullable(),
    unitMultiplier: z.coerce.number().positive().default(1),
    costSharePercent: z.coerce.number().min(0).max(100).default(100),
    isPrimary: z.boolean().default(false),
    isDefaultForVariation: z.boolean().default(false),
  })).min(1, "At least one output product is required"),
  ingredientGroups: z.array(z.object({
    id: z.coerce.number().int().optional().nullable(),
    name: z.string().trim().min(1),
    description: z.string().trim().optional().nullable(),
  })).default([]),
  ingredients: z.array(z.object({
    groupId: z.coerce.number().int().optional().nullable(),
    /** follows the variation: the service sets it, whatever is sent */
    productId: z.coerce.number().int().default(0),
    variationId: z.coerce.number().int(),
    quantity: z.coerce.number().positive("Ingredient quantity must be greater than 0"),
    unitId: z.coerce.number().int().optional().nullable(),
    unitMultiplier: z.coerce.number().positive().default(1),
    wastePercent: z.coerce.number().min(0).max(100).default(0),
  })).min(1, "At least one raw ingredient is required"),
});

export const saveRecipe = action({
  schema: recipeSchema,
  permission: "manufacturing.recipe.view",
  run: async (input, session) => {
    const db = await getDb();
    const bid = session.business!.id;
    const need = input.id ? "manufacturing.recipe.update" : "manufacturing.recipe.create";
    if (!can(session, need)) throw new ForbiddenError(need);

    // Check primary output
    const primaryOutputs = input.outputs.filter((o) => o.isPrimary);
    if (primaryOutputs.length === 0) {
      input.outputs[0]!.isPrimary = true;
    } else if (primaryOutputs.length > 1) {
      throw new AppError("Only one primary output can be selected");
    }

    // Cost allocation validation
    if (input.costAllocation === "manual_percent") {
      const sumShare = input.outputs.reduce((a, b) => a + Number(b.costSharePercent || 0), 0);
      if (Math.abs(sumShare - 100) > 0.05) {
        throw new AppError(`Cost share percentages must total 100% (currently ${sumShare.toFixed(2)}%)`);
      }
    } else if (input.costAllocation === "primary_only") {
      input.outputs.forEach((o) => {
        o.costSharePercent = o.isPrimary ? 100 : 0;
      });
    }

    // Cycle check: output variations cannot be used as ingredients in the same recipe
    const outputVarIds = new Set(input.outputs.map((o) => o.variationId));
    for (const ing of input.ingredients) {
      if (outputVarIds.has(ing.variationId)) {
        throw new AppError("Direct cycle detected: an output product cannot be used as an ingredient in the same recipe");
      }
    }

    // Indirect cycle: does any ingredient derive (through other recipes) from one of our outputs?
    const ingVarIds = input.ingredients.map((i) => i.variationId);
    const cyc = await db.execute<{ variation_id: number; name: string }>(sql`
      with recursive chain(variation_id) as (
        select unnest(${sql.raw(`array[${[...outputVarIds].join(",")}]::bigint[]`)})
        union
        select ri.variation_id from chain c
          join recipe_outputs ro on ro.variation_id = c.variation_id
          join recipes r on r.id = ro.recipe_id and r.deleted_at is null ${input.id ? sql`and r.id <> ${input.id}` : sql``}
          join recipe_ingredients ri on ri.recipe_id = ro.recipe_id)
      select c.variation_id, p.name from chain c join variations v on v.id = c.variation_id join products p on p.id = v.product_id
      where c.variation_id in ${ingVarIds} limit 1`);
    if (cyc[0]) throw new AppError(`Cycle detected: "${cyc[0].name}" is made (through another recipe) from this recipe's outputs`);

    // Preview costs calculation
    const allVarIds = [...new Set([...input.outputs.map((o) => o.variationId), ...input.ingredients.map((i) => i.variationId)])];
    const varRows = allVarIds.length
      ? await db.select({ id: s.variations.id, productId: s.variations.productId, stockFrom: s.products.stockFromVariationId, purchasePriceExc: s.variations.purchasePriceExc, sellPriceInc: s.variations.sellPriceInc, manageStock: s.products.manageStock, productName: s.products.name })
          .from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId))
          .where(and(eq(s.variations.businessId, bid), inArray(s.variations.id, allVarIds)))
      : [];
    const varMap = new Map(varRows.map((v) => [v.id, v]));
    for (const id of allVarIds) if (!varMap.has(id)) throw new AppError("Unknown product on recipe");
    // product_id follows the validated variation — never the request (a mismatched id would file stock under another product).
    for (const l of [...input.outputs, ...input.ingredients]) l.productId = varMap.get(l.variationId)!.productId;
    for (const o of input.outputs) {
      const v = varMap.get(o.variationId)!;
      if (!v.manageStock) throw new AppError(v.stockFrom
        ? `"${v.productName}" is cut to order — it takes its stock from a raw product when sold (Product → Stock → "Stock comes from"), so it cannot be produced into stock. Leave it off the recipe, or clear that link to cut it in batches.`
        : `"${v.productName}" does not track stock — it cannot be a recipe output`);
    }
    // An ingredient only needs stock *somewhere*: a cut-to-order product draws factor × qty from its raw source, the
    // same redirection sales use (stock.ts stockTargetsFor). Outputs above still need stock of their own.
    const targets = await stockTargetsFor(db, bid, allVarIds);
    for (const ing of input.ingredients) {
      if (!targets.get(ing.variationId)) throw new AppError(`"${varMap.get(ing.variationId)!.productName}" does not track stock — it cannot be an ingredient`);
    }
    // Resolved cycle: consuming a cut product that draws from one of our outputs is the same bucket twice.
    const outTargets = new Set(input.outputs.map((o) => targets.get(o.variationId)?.variationId ?? o.variationId));
    for (const ing of input.ingredients) {
      const t = targets.get(ing.variationId)!;
      if (outTargets.has(t.variationId)) throw new AppError(`"${varMap.get(ing.variationId)!.productName}" draws its stock from "${t.name}", which this recipe produces — it cannot be an ingredient here`);
    }
    // Cost preview reads the price of what is really consumed: a cut input costs factor × its raw product's rate.
    const srcIds = [...new Set([...targets.values()].filter((t) => t && !t.own).map((t) => t!.variationId))];
    const srcPrices = new Map<number, string>(srcIds.length
      ? (await db.select({ id: s.variations.id, purchasePriceExc: s.variations.purchasePriceExc }).from(s.variations)
          .where(and(eq(s.variations.businessId, bid), inArray(s.variations.id, srcIds)))).map((r) => [r.id, r.purchasePriceExc])
      : []);

    // If costAllocation is by_sale_value, compute cost share based on sell value
    if (input.costAllocation === "by_sale_value") {
      let totalVal = new Decimal(0);
      const vals = input.outputs.map((o) => {
        const p = D(varMap.get(o.variationId)?.sellPriceInc || 0);
        const v = p.mul(o.quantity);
        totalVal = totalVal.plus(v);
        return v;
      });
      if (totalVal.gt(0)) {
        input.outputs.forEach((o, idx) => {
          o.costSharePercent = vals[idx]!.div(totalVal).mul(100).toDecimalPlaces(2).toNumber();
        });
      } else {
        input.outputs.forEach((o) => {
          o.costSharePercent = o.isPrimary ? 100 : 0;
        });
      }
    }

    let ingredientsCost = new Decimal(0);
    for (const ing of input.ingredients) {
      const t = targets.get(ing.variationId)!;
      const p = t.own ? D(varMap.get(ing.variationId)?.purchasePriceExc || 0) : D(srcPrices.get(t.variationId) || 0).mul(t.factor);
      const grossQty = D(ing.quantity).mul(1 + Number(ing.wastePercent || 0) / 100);
      ingredientsCost = ingredientsCost.plus(grossQty.mul(p));
    }

    let productionCost = new Decimal(0);
    if (input.productionCostType === "fixed") {
      productionCost = D(input.productionCost);
    } else if (input.productionCostType === "percentage") {
      productionCost = ingredientsCost.mul(D(input.productionCost)).div(100);
    } else if (input.productionCostType === "per_unit") {
      const pri = input.outputs.find((o) => o.isPrimary) || input.outputs[0];
      productionCost = D(input.productionCost).mul(pri?.quantity || 1);
    }
    const batchCost = ingredientsCost.plus(productionCost);

    return db.transaction(async (tx) => {
      let recipeId = input.id;
      if (recipeId) {
        const existing = await tx.query.recipes.findFirst({
          where: and(eq(s.recipes.id, recipeId), eq(s.recipes.businessId, bid), isNull(s.recipes.deletedAt)),
        });
        if (!existing) throw new AppError("Recipe not found");

        await tx.update(s.recipes).set({
          name: input.name,
          costAllocation: input.costAllocation,
          productionCostType: input.productionCostType,
          productionCost: s4(D(input.productionCost)),
          ingredientsCost: s4(ingredientsCost),
          batchCost: s4(batchCost),
          instructions: input.instructions || null,
          ...(input.printInstructions === undefined ? {} : { printInstructions: input.printInstructions }),
          ...(input.makeWhenSold === undefined ? {} : { makeWhenSold: input.makeWhenSold }),
          isActive: input.isActive,
          updatedAt: new Date(),
        }).where(eq(s.recipes.id, recipeId));

        // Delete old relations
        await tx.delete(s.recipeOutputs).where(eq(s.recipeOutputs.recipeId, recipeId));
        await tx.delete(s.recipeIngredients).where(eq(s.recipeIngredients.recipeId, recipeId));
        await tx.delete(s.recipeIngredientGroups).where(eq(s.recipeIngredientGroups.recipeId, recipeId));
      } else {
        const [r] = await tx.insert(s.recipes).values({
          businessId: bid,
          name: input.name,
          costAllocation: input.costAllocation,
          productionCostType: input.productionCostType,
          productionCost: s4(D(input.productionCost)),
          ingredientsCost: s4(ingredientsCost),
          batchCost: s4(batchCost),
          instructions: input.instructions || null,
          printInstructions: input.printInstructions ?? true,
          makeWhenSold: input.makeWhenSold ?? true,
          isActive: input.isActive,
          createdBy: session.user.id,
        }).returning({ id: s.recipes.id });
        recipeId = r!.id;
      }

      // Insert Outputs (only one recipe may be the default for a given variation)
      const defaults = input.outputs.filter((o) => o.isDefaultForVariation).map((o) => o.variationId);
      if (defaults.length) {
        await tx.update(s.recipeOutputs).set({ isDefaultForVariation: false })
          .where(and(inArray(s.recipeOutputs.variationId, defaults), sql`${s.recipeOutputs.recipeId} in (select id from recipes where business_id = ${bid})`));
      }
      for (let i = 0; i < input.outputs.length; i++) {
        const o = input.outputs[i]!;
        await tx.insert(s.recipeOutputs).values({
          recipeId,
          productId: o.productId,
          variationId: o.variationId,
          quantity: s4(D(o.quantity)),
          unitId: o.unitId || null,
          unitMultiplier: s4(D(o.unitMultiplier)),
          costSharePercent: s4(D(o.costSharePercent)),
          isPrimary: o.isPrimary,
          isDefaultForVariation: o.isDefaultForVariation,
          sortOrder: i,
        });
      }

      // Insert Groups
      const groupMap = new Map<number, number>(); // client temp id -> inserted id
      for (let i = 0; i < input.ingredientGroups.length; i++) {
        const g = input.ingredientGroups[i]!;
        const [inserted] = await tx.insert(s.recipeIngredientGroups).values({
          recipeId,
          name: g.name,
          description: g.description || null,
          sortOrder: i,
        }).returning({ id: s.recipeIngredientGroups.id });
        if (g.id != null) {
          groupMap.set(g.id, inserted!.id);
        }
      }

      // Insert Ingredients
      for (let i = 0; i < input.ingredients.length; i++) {
        const ing = input.ingredients[i]!;
        const realGroupId = ing.groupId != null ? (groupMap.get(ing.groupId) ?? ing.groupId) : null;
        await tx.insert(s.recipeIngredients).values({
          recipeId,
          groupId: realGroupId,
          productId: ing.productId,
          variationId: ing.variationId,
          quantity: s4(D(ing.quantity)),
          unitId: ing.unitId || null,
          unitMultiplier: s4(D(ing.unitMultiplier)),
          wastePercent: s4(D(ing.wastePercent)),
          sortOrder: i,
        });
      }

      revalidatePath("/manufacturing/recipes");
      revalidatePath("/products/[id]/recipe", "page");
      return { id: recipeId, name: input.name };
    });
  },
});

/** The preparation text alone, and whether it prints for the kitchen: the quick box on a product's Recipe page. */
export const saveRecipeInstructions = action({
  schema: z.object({ id: z.coerce.number().int().positive(), instructions: z.string().trim().max(5000).nullable(), printInstructions: z.boolean() }),
  permission: "manufacturing.recipe.update",
  run: async ({ id, instructions, printInstructions }, session) => {
    const db = await getDb();
    const done = await db.transaction((tx) => tx.update(s.recipes).set({ instructions: instructions || null, printInstructions, updatedAt: new Date() })
      .where(and(eq(s.recipes.id, id), eq(s.recipes.businessId, session.business!.id), isNull(s.recipes.deletedAt))).returning({ id: s.recipes.id }));
    if (!done[0]) throw new AppError("Recipe not found");
    revalidatePath("/manufacturing/recipes");
    revalidatePath("/products/[id]/recipe", "page");
    return { id };
  },
});

export const deleteRecipe = action({
  schema: z.object({ id: z.coerce.number().int() }),
  permission: "manufacturing.recipe.delete",
  run: async ({ id }, session) => {
    const db = await getDb();
    const bid = session.business!.id;
    await db.update(s.recipes).set({ deletedAt: new Date() }).where(
      and(eq(s.recipes.id, id), eq(s.recipes.businessId, bid))
    );
    revalidatePath("/manufacturing/recipes");
    return { ok: true };
  },
});

export async function listRecipes(session: Session, filters: { search?: string; productId?: number } = {}) {
  assertServerSession(session);
  const db = await getDb();
  const bid = session.business!.id;

  const conds = [eq(s.recipes.businessId, bid), isNull(s.recipes.deletedAt)];
  if (filters.search?.trim()) {
    conds.push(ilike(s.recipes.name, `%${filters.search.trim()}%`));
  }
  if (filters.productId) conds.push(sql`exists (select 1 from recipe_outputs ro where ro.recipe_id = ${s.recipes.id} and ro.product_id = ${filters.productId})`);

  const recipeList = await db.select().from(s.recipes).where(and(...conds)).orderBy(desc(s.recipes.id));
  if (!recipeList.length) return [];

  const recipeIds = recipeList.map((r) => r.id);

  // Fetch primary outputs and counts
  const outputs = await db.select({
    recipeId: s.recipeOutputs.recipeId,
    productId: s.recipeOutputs.productId,
    variationId: s.recipeOutputs.variationId,
    quantity: s.recipeOutputs.quantity,
    costSharePercent: s.recipeOutputs.costSharePercent,
    isPrimary: s.recipeOutputs.isPrimary,
    productName: s.products.name,
    variationName: s.variations.name,
    unit: s.units.shortName,
  })
    .from(s.recipeOutputs)
    .innerJoin(s.products, eq(s.products.id, s.recipeOutputs.productId))
    .innerJoin(s.variations, eq(s.variations.id, s.recipeOutputs.variationId))
    .leftJoin(s.units, eq(s.units.id, s.products.unitId))
    .where(inArray(s.recipeOutputs.recipeId, recipeIds));

  const ingredientsCount = await db.select({
    recipeId: s.recipeIngredients.recipeId,
    count: sql<number>`count(*)`,
  })
    .from(s.recipeIngredients)
    .where(inArray(s.recipeIngredients.recipeId, recipeIds))
    .groupBy(s.recipeIngredients.recipeId);

  const ingMap = new Map(ingredientsCount.map((i) => [i.recipeId, Number(i.count)]));
  const outGroup = new Map<number, typeof outputs>();
  outputs.forEach((o) => {
    const list = outGroup.get(o.recipeId) || [];
    list.push(o);
    outGroup.set(o.recipeId, list);
  });

  const showCost = can(session, "manufacturing.recipe.view_cost");
  return recipeList.map((r) => {
    const outs = outGroup.get(r.id) || [];
    const primary = outs.find((o) => o.isPrimary) || outs[0] || null;
    return {
      ...r,
      ...(showCost ? {} : { ingredientsCost: "", batchCost: "" }),
      primaryOutput: primary
        ? {
            productName: primary.productName,
            variationName: primary.variationName !== "DEFAULT" ? primary.variationName : "",
            quantity: primary.quantity,
            costSharePercent: primary.costSharePercent,
            unit: primary.unit || "",
          }
        : null,
      byProductsCount: Math.max(0, outs.length - 1),
      ingredientsCount: ingMap.get(r.id) || 0,
    };
  });
}

export async function getRecipe(id: number, session: Session) {
  assertServerSession(session);
  const db = await getDb();
  const bid = session.business!.id;

  const recipe = await db.query.recipes.findFirst({
    where: and(eq(s.recipes.id, id), eq(s.recipes.businessId, bid), isNull(s.recipes.deletedAt)),
  });
  if (!recipe) return null;

  const [outputs, groups, ingredients] = await Promise.all([
    db.select({
      id: s.recipeOutputs.id,
      productId: s.recipeOutputs.productId,
      variationId: s.recipeOutputs.variationId,
      quantity: s.recipeOutputs.quantity,
      unitId: s.recipeOutputs.unitId,
      unitMultiplier: s.recipeOutputs.unitMultiplier,
      costSharePercent: s.recipeOutputs.costSharePercent,
      isPrimary: s.recipeOutputs.isPrimary,
      isDefaultForVariation: s.recipeOutputs.isDefaultForVariation,
      productName: s.products.name,
      variationName: s.variations.name,
      unit: s.units.shortName,
      sellPriceInc: s.variations.sellPriceInc,
      sellPriceExc: s.variations.sellPriceExc,
      purchasePriceExc: s.variations.purchasePriceExc,
    })
      .from(s.recipeOutputs)
      .innerJoin(s.products, eq(s.products.id, s.recipeOutputs.productId))
      .innerJoin(s.variations, eq(s.variations.id, s.recipeOutputs.variationId))
      .leftJoin(s.units, eq(s.units.id, s.products.unitId))
      .where(eq(s.recipeOutputs.recipeId, id))
      .orderBy(desc(s.recipeOutputs.isPrimary), s.recipeOutputs.sortOrder),

    db.select().from(s.recipeIngredientGroups).where(eq(s.recipeIngredientGroups.recipeId, id)).orderBy(s.recipeIngredientGroups.sortOrder),

    db.select({
      id: s.recipeIngredients.id,
      groupId: s.recipeIngredients.groupId,
      productId: s.recipeIngredients.productId,
      variationId: s.recipeIngredients.variationId,
      quantity: s.recipeIngredients.quantity,
      unitId: s.recipeIngredients.unitId,
      unitMultiplier: s.recipeIngredients.unitMultiplier,
      wastePercent: s.recipeIngredients.wastePercent,
      productName: s.products.name,
      variationName: s.variations.name,
      unit: s.units.shortName,
      purchasePriceExc: s.variations.purchasePriceExc,
      // a cut / prepared item has no price of its own to pay: factor × its raw product's rate (as the picker gives it)
      stockFromRate: sql<string | null>`(select sv.purchase_price_exc * coalesce(nullif(${s.products.stockFromFactor}, 0), 1) from variations sv where sv.id = ${s.products.stockFromVariationId})`,
    })
      .from(s.recipeIngredients)
      .innerJoin(s.products, eq(s.products.id, s.recipeIngredients.productId))
      .innerJoin(s.variations, eq(s.variations.id, s.recipeIngredients.variationId))
      .leftJoin(s.units, eq(s.units.id, s.products.unitId))
      .where(eq(s.recipeIngredients.recipeId, id))
      .orderBy(s.recipeIngredients.sortOrder),
  ]);

  if (!can(session, "manufacturing.recipe.view_cost")) {
    for (const o of outputs) o.purchasePriceExc = "";
    for (const i of ingredients) { i.purchasePriceExc = ""; i.stockFromRate = null; }
    recipe.ingredientsCost = ""; recipe.batchCost = "";
  }
  return { ...recipe, outputs, groups, ingredients };
}

export async function getRecipeForProduction(recipeId: number, locationId: number, session: Session) {
  const r = await getRecipe(recipeId, session);
  if (!r || !inMyLocations(session, locationId)) return null; // stock of another shop isn't shown

  const db = await getDb(); const bid = session.business!.id;
  const varIds = r.ingredients.map((i) => i.variationId);
  // A cut-to-order ingredient keeps no level of its own — read its raw product's and show it in the ingredient's
  // own units, the same resolution the finalise path consumes through (stockOnHandAction does this too).
  const targets = await stockTargetsFor(db, bid, varIds);
  const tgtIds = [...new Set([...targets.values()].filter((t) => t).map((t) => t!.variationId))];
  const stockRows = tgtIds.length
    ? await db.select({ variationId: s.stockLevels.variationId, qtyOnHand: s.stockLevels.qtyOnHand })
        .from(s.stockLevels).innerJoin(s.locations, eq(s.locations.id, s.stockLevels.locationId))
        .where(and(eq(s.locations.businessId, bid), eq(s.stockLevels.locationId, locationId), inArray(s.stockLevels.variationId, tgtIds)))
    : [];

  const stockMap = new Map(stockRows.map((row) => [row.variationId, D(row.qtyOnHand)]));

  return {
    ...r,
    ingredients: r.ingredients.map((i) => {
      const t = targets.get(i.variationId);
      if (!t) return { ...i, stockOnHand: 0 };
      const q = stockMap.get(t.variationId) ?? new Decimal(0);
      return { ...i, stockOnHand: (t.factor.gt(0) ? q.div(t.factor) : q).toDecimalPlaces(4).toNumber() };
    }),
  };
}

// ==========================================
// PRODUCTION ORDERS
// ==========================================

const productionSchema = z.object({
  id: z.coerce.number().int().optional().nullable(),
  status: z.enum(["draft", "final"]).default("final"),
  locationId: z.coerce.number().int(),
  docDate: z.string().optional().nullable(),
  recipeId: z.coerce.number().int().optional().nullable(), // null = ad-hoc production (inputs/outputs picked directly)
  batchMultiplier: z.coerce.number().positive().default(1),
  productionCostType: z.enum(["fixed", "percentage", "per_unit"]).default("fixed"),
  productionCost: z.coerce.number().min(0).default(0),
  /**
   * The production cost (labour, power) only raises the value of what is made: it is not an expense by itself, because
   * most shops already enter those as salary / bills. true = this money is entered nowhere else, so an unpaid expense
   * ("Production cost") is added with the batch; otherwise profit would be too high by that amount.
   */
  recordCostExpense: z.boolean().default(false),
  /**
   * How the batch cost is shared between the outputs. "shares" = the costSharePercent sent (a recipe's, or typed);
   * "sale_value" = worked out here from each output's quantity × selling price, so 0.3 kg of liver carries a small
   * part and 4 kg of meat a large one (falls back to quantity when nothing has a selling price).
   */
  costSplit: z.enum(["shares", "sale_value"]).default("shares"),
  notes: z.string().trim().optional().nullable(),
  outputs: z.array(z.object({
    productId: z.coerce.number().int(),
    variationId: z.coerce.number().int(),
    expectedQty: z.coerce.number().min(0),
    quantity: z.coerce.number().min(0), // good qty produced
    wastedQty: z.coerce.number().min(0).default(0),
    costSharePercent: z.coerce.number().min(0).max(100).default(100),
    isPrimary: z.boolean().default(false),
    lotNumber: z.string().trim().optional().nullable(),
    mfgDate: z.string().optional().nullable(),
    expiryDate: z.string().optional().nullable(),
  })).min(1, "At least one output is required"),
  ingredients: z.array(z.object({
    productId: z.coerce.number().int(),
    variationId: z.coerce.number().int(),
    quantity: z.coerce.number().positive("Ingredient quantity must be greater than 0"), // gross qty consumed
    wastePercent: z.coerce.number().min(0).max(100).default(0),
    recipeGroupId: z.coerce.number().int().optional().nullable(),
    note: z.string().trim().optional().nullable(),
  })).min(1, "At least one ingredient is required"),
});

export const saveProduction = action({
  schema: productionSchema,
  permission: "manufacturing.production.create",
  run: async (input, session) => {
    const db = await getDb();
    const bid = session.business!.id;

    if (!can(session, "location.access_all") && !session.locationIds.includes(input.locationId)) {
      throw new AppError("No access to this location", "locationId");
    }
    if (input.status === "final" && !can(session, "manufacturing.production.finalise")) throw new AppError("You can save this as a draft — finalising a batch needs permission (manufacturing.production.finalise)");

    const recipe = input.recipeId ? await getRecipe(input.recipeId, session) : null;
    if (input.recipeId && !recipe) throw new AppError("Selected recipe not found");

    // Product checks (needed for ad-hoc productions; cheap for recipe-based ones too)
    const varIds = [...new Set([...input.outputs, ...input.ingredients].map((l) => l.variationId))];
    const varRows = await db.select({ id: s.variations.id, productId: s.variations.productId, name: s.products.name, manageStock: s.products.manageStock, stockFrom: s.products.stockFromVariationId })
      .from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId))
      .where(and(eq(s.variations.businessId, bid), inArray(s.variations.id, varIds)));
    const names = new Map(varRows.map((v) => [v.id, v]));
    for (const id of varIds) if (!names.has(id)) throw new AppError("Unknown product on production");
    for (const l of [...input.outputs, ...input.ingredients]) l.productId = names.get(l.variationId)!.productId; // never the request's product id
    // An input only needs stock *somewhere*: a cut-to-order product consumes factor × qty from its raw source, the same
    // redirection sales use (stock.ts stockTargetsFor). An output must hold its own stock — there is no bucket otherwise.
    const targets = await stockTargetsFor(db, bid, varIds);
    for (const o of input.outputs) {
      const n = names.get(o.variationId)!;
      if (!n.manageStock) throw new AppError(n.stockFrom
        ? `"${n.name}" is cut to order — it takes its stock from a raw product when sold (Product → Stock → "Stock comes from"), so it cannot be produced into stock. Leave it off, or clear that link to cut it in batches.`
        : `"${n.name}" does not track stock — turn on "Track stock" on the product to produce it.`);
    }
    for (const i of input.ingredients) {
      if (!targets.get(i.variationId)) throw new AppError(`"${names.get(i.variationId)!.name}" does not track stock — turn on "Track stock" on the product to consume it in production.`);
    }
    // Compare where the stock really moves: consuming a cut product that draws from an output is still the same bucket.
    const outSet = new Set(input.outputs.map((o) => targets.get(o.variationId)?.variationId ?? o.variationId));
    if (input.ingredients.some((i) => outSet.has(targets.get(i.variationId)!.variationId))) throw new AppError("The same product cannot be both an input and an output");
    if (input.outputs.filter((o) => o.isPrimary).length > 1) throw new AppError("Only one primary output");
    if (!input.outputs.some((o) => o.isPrimary)) input.outputs[0]!.isPrimary = true;
    if (input.costSplit === "sale_value" && input.outputs.length > 1) {
      const prices = new Map((await db.select({ id: s.variations.id, price: s.variations.sellPriceInc }).from(s.variations)
        .where(and(eq(s.variations.businessId, bid), inArray(s.variations.id, input.outputs.map((o) => o.variationId))))).map((r) => [r.id, D(r.price ?? 0)]));
      saleValueShares(input.outputs, prices).forEach((p, i) => { input.outputs[i]!.costSharePercent = p; });
    }
    const shareSum = input.outputs.reduce((a, o) => a + Number(o.costSharePercent || 0), 0);
    if (input.outputs.length === 1) input.outputs[0]!.costSharePercent = 100;
    else if (Math.abs(shareSum - 100) > 0.05) throw new AppError(`Cost share percentages must total 100% (currently ${shareSum.toFixed(2)}%)`);
    if (input.status === "final" && !input.outputs.some((o) => o.quantity > 0)) throw new AppError("Enter the actual quantity produced for at least one output");
    const costAllocation = input.costSplit === "sale_value" ? "by_sale_value" : recipe?.costAllocation ?? "manual_percent";

    const at = input.docDate ? atLocalDate(input.docDate, session.business!.timeZone) : new Date();

    return db.transaction(async (tx) => {
      // nothing new in a closed period (Accounts › Lock books), the same as a bill, a purchase or an expense
      if (input.status === "final") await assertOpenPeriod(tx, bid, at);
      let docId = input.id;
      let docNo: string | null = null;
      const primaryVariationId = (input.outputs.find((o) => o.isPrimary) ?? input.outputs[0])!.variationId;

      if (docId) {
        const [existing] = await tx.select().from(s.documents).where(and(eq(s.documents.id, docId), eq(s.documents.businessId, bid), eq(s.documents.type, "production"))).for("update");
        if (!existing || existing.status !== "draft") {
          throw new AppError("Only draft productions can be modified");
        }
        assertMyLocation(session, existing.locationId, "Only draft productions can be modified"); // another shop's draft stays there
        await tx.delete(s.documentLines).where(eq(s.documentLines.documentId, docId));
        docNo = input.status === "final"
          ? await nextNumber(tx as never, { businessId: bid, locationId: input.locationId, docType: "production", fyStartMonth: session.business!.fyStartMonth ?? 4 })
          : existing.docNo;
        await tx.update(s.documents).set({
          locationId: input.locationId, docDate: at, notes: input.notes || null, status: input.status, docNo, updatedAt: new Date(),
          meta: { ...(existing.meta as object ?? {}), recipeId: input.recipeId ?? null, recipeName: recipe?.name ?? null, batchMultiplier: input.batchMultiplier, productionCostType: input.productionCostType, productionCost: input.productionCost, costAllocation, primaryVariationId, recordCostExpense: input.recordCostExpense },
        }).where(eq(s.documents.id, docId));
      } else {
        docNo = input.status === "final"
          ? await nextNumber(tx as never, { businessId: bid, locationId: input.locationId, docType: "production", fyStartMonth: session.business!.fyStartMonth ?? 4 })
          : null;

        const [created] = await tx.insert(s.documents).values({
          publicId: ulid(),
          businessId: bid,
          locationId: input.locationId,
          type: "production",
          status: input.status,
          docNo,
          docDate: at,
          notes: input.notes || null,
          createdBy: session.user.id,
          finalisedAt: input.status === "final" ? at : null,
          meta: {
            recipeId: input.recipeId ?? null,
            recipeName: recipe?.name ?? null,
            batchMultiplier: input.batchMultiplier,
            productionCostType: input.productionCostType,
            productionCost: input.productionCost,
            costAllocation,
            primaryVariationId,
            recordCostExpense: input.recordCostExpense,
          },
        }).returning({ id: s.documents.id });
        docId = created!.id;
      }

      // First pass: Insert documentLines so we have line IDs for stock movements
      let lineNo = 1;
      const insertedOutputLines: Array<{ id: number; output: typeof input.outputs[number] }> = [];
      for (const o of input.outputs) {
        const [line] = await tx.insert(s.documentLines).values({
          documentId: docId!,
          lineNo: lineNo++,
          productId: o.productId,
          variationId: o.variationId,
          quantity: s4(D(o.quantity)), // actual good qty
          expectedQty: s4(D(o.expectedQty)),
          wastedQty: s4(D(o.wastedQty)),
          costSharePercent: s4(D(o.costSharePercent)),
          isOutput: true,
          lotNumber: o.lotNumber || null,
          mfgDate: o.mfgDate || null,
          expiryDate: o.expiryDate || null,
        }).returning({ id: s.documentLines.id });
        insertedOutputLines.push({ id: line!.id, output: o });
      }

      const insertedIngLines: Array<{ id: number; ing: typeof input.ingredients[number] }> = [];
      for (const ing of input.ingredients) {
        const [line] = await tx.insert(s.documentLines).values({
          documentId: docId!,
          lineNo: lineNo++,
          productId: ing.productId,
          variationId: ing.variationId,
          quantity: s4(D(ing.quantity)),
          isOutput: false,
          recipeGroupId: ing.recipeGroupId || null,
          note: ing.note || null,
        }).returning({ id: s.documentLines.id });
        insertedIngLines.push({ id: line!.id, ing });
      }

      // Stock and Cost calculations
      let totalIngredientCost = new Decimal(0);
      const settings = (session.business!.settings as Record<string, unknown>) ?? {};
      const mfgSetting = (settings.manufacturing as Record<string, unknown> | undefined)?.allow_negative;
      const allowNegative = typeof mfgSetting === "boolean" ? mfgSetting : ((settings.pos as Record<string, unknown> | undefined)?.allow_overselling !== false);
      const wentNegative: Array<{ name: string; level: string }> = [];
      /** outputs that got nothing this time: their cost share went to the others */
      const noOutput: string[] = [];
      let costExpenseNo: string | null = null;

      if (input.status === "final") {
        // Issue ingredients via FIFO. Short inputs: docs/06 §Manufacturing — blocked unless settings.manufacturing.allow_negative
        // (unset = same as POS overselling). When allowed the input's level goes negative, the shortfall is costed at the
        // last known cost and the next purchase / production of that input absorbs the backlog (stock.ts receiveStock).
        for (const { id: lineId, ing } of insertedIngLines) {
          const ingName = names.get(ing.variationId)!.name;
          // Cut-to-order input: move factor × qty of the raw product it draws from, and report shortages in that
          // product's own units — that is the level the storekeeper can actually top up.
          const tgt = targets.get(ing.variationId)!;
          const drawQty = s4(D(ing.quantity).mul(tgt.factor));
          const shortOf = tgt.own ? ingName : `${ingName} (draws from ${tgt.name})`;
          const before = (await tx.execute<{ q: string }>(sql`select qty_on_hand as q from stock_levels where variation_id = ${tgt.variationId} and location_id = ${input.locationId}`))[0];
          const after = D(before?.q ?? 0).minus(drawQty);
          if (after.lt(0)) { if (!allowNegative) throw new AppError(`${shortOf}: only ${D(before?.q ?? 0).toString()} in stock at this location — short by ${after.neg().toString()}. Receive the input first, or allow negative inputs in Settings → Business → Manufacturing.`, undefined, "STOCK"); wentNegative.push({ name: shortOf, level: after.toString() }); }
          const move = await issueStock(tx, {
            allowNegative,
            businessId: bid,
            locationId: input.locationId,
            variationId: tgt.variationId,
            productId: tgt.productId,
            documentId: docId!,
            documentLineId: lineId,
            type: "production_out",
            qty: drawQty,
            movedAt: at,
            createdBy: session.user.id,
          }).catch((e: unknown) => {
            if (e instanceof AppError && e.code === "STOCK") throw new AppError(`${shortOf}: ${e.message}`, undefined, "STOCK");
            throw e;
          });
          const lineCost = D(move.totalCost);
          // Not in stock and never costed: the shortfall would be worth nothing, and so would what is made from it —
          // every rupee it later sells for would show as profit. Stock that is on hand at a real cost of 0 is fine.
          if (after.lt(0) && lineCost.lte(0)) throw new AppError(`${shortOf} is not in stock and has no cost yet, so what you make would go into stock at no cost. Enter the purchase of ${ingName} first, then make this.`, undefined, "STOCK");
          totalIngredientCost = totalIngredientCost.plus(lineCost);
          // The line is written in the input's own units, so its rate is the batch cost spread over those units —
          // for a cut input that is the raw unit cost × factor, not the raw rate.
          const lineRate = tgt.own ? move.unitCost : s4(lineCost.div(D(ing.quantity)));
          await tx.update(s.documentLines).set({
            unitPriceExc: lineRate,
            unitPriceInc: lineRate,
            lineTotal: s4(lineCost),
          }).where(eq(s.documentLines.id, lineId));
        }

        // Calculate production overhead cost
        let extraCost = new Decimal(0);
        if (input.productionCostType === "fixed") {
          extraCost = D(input.productionCost);
        } else if (input.productionCostType === "percentage") {
          extraCost = totalIngredientCost.mul(D(input.productionCost)).div(100);
        } else if (input.productionCostType === "per_unit") {
          const pri = input.outputs.find((o) => o.isPrimary) || input.outputs[0];
          extraCost = D(input.productionCost).mul(pri?.quantity || 1);
        }

        const batchCost = totalIngredientCost.plus(extraCost);

        // Receive outputs into stock — Σ allocated = batch cost, rounding remainder on the primary
        const allocated = allocateBatchCost(insertedOutputLines.map((x) => x.output), batchCost);
        for (const { output } of insertedOutputLines) if (D(output.quantity).lte(0) && D(output.costSharePercent).gt(0)) noOutput.push(names.get(output.variationId)!.name);
        for (const [idx, { id: lineId, output }] of insertedOutputLines.entries()) {
          const goodQty = D(output.quantity);
          const allocatedCost = allocated[idx]!;
          const unitCost = goodQty.gt(0) ? allocatedCost.div(goodQty) : new Decimal(0);

          if (goodQty.gt(0)) {
            await receiveStock(tx, {
              businessId: bid,
              locationId: input.locationId,
              variationId: output.variationId,
              productId: output.productId,
              documentId: docId!,
              documentLineId: lineId,
              type: "production_in",
              qty: goodQty.toString(),
              unitCost: s4(unitCost),
              batch: {
                lotNumber: output.lotNumber || null,
                mfgDate: output.mfgDate || null,
                expiryDate: output.expiryDate || null,
              },
              receivedAt: at,
              movedAt: at,
              createdBy: session.user.id,
            });
          }

          await tx.update(s.documentLines).set({
            unitPriceExc: s4(unitCost),
            unitPriceInc: s4(unitCost),
            lineTotal: s4(allocatedCost),
          }).where(eq(s.documentLines.id, lineId));
        }

        // Update document grand total with batch cost
        await tx.update(s.documents).set({
          grandTotal: s4(batchCost),
          subtotal: s4(batchCost),
          status: "final",
          docNo,
          finalisedAt: at,
          updatedAt: new Date(),
        }).where(eq(s.documents.id, docId!));

        // The production cost as an expense, when the user says it is entered nowhere else (see recordCostExpense)
        const costAmount = extraCost.toDecimalPlaces(2);
        if (input.recordCostExpense && costAmount.gt(0)) {
          if (!can(session, "expense.create")) throw new AppError("You are not allowed to add expenses. Choose \"Yes, it is entered elsewhere\" or ask someone who can.");
          const [hit] = await tx.select({ id: s.expenseCategories.id, active: s.expenseCategories.isActive }).from(s.expenseCategories)
            .where(and(eq(s.expenseCategories.businessId, bid), isNull(s.expenseCategories.deletedAt), sql`lower(${s.expenseCategories.name}) = 'production cost'`));
          if (hit && !hit.active) await tx.update(s.expenseCategories).set({ isActive: true }).where(eq(s.expenseCategories.id, hit.id));
          const categoryId = hit?.id ?? (await tx.insert(s.expenseCategories).values({ businessId: bid, name: "Production cost" }).returning({ id: s.expenseCategories.id }))[0]!.id;
          const exp = await createExpenseTx(tx, session, {
            expenseCategoryId: categoryId, locationId: input.locationId, docDate: input.docDate || at.toISOString().slice(0, 10), amount: costAmount.toNumber(), taxAmount: 0,
            contactId: null, expenseForUserId: null, referenceNo: docNo, notes: `Production cost of ${docNo ?? "a production"}`, payNow: false, paymentMethodId: null, accountId: null, paymentRef: null,
          });
          costExpenseNo = exp.docNo;
          await tx.execute(sql`update documents set meta = coalesce(meta, '{}'::jsonb) || ${JSON.stringify({ costExpenseId: exp.id, costExpenseNo: exp.docNo })}::jsonb where id = ${docId!}`);
          // the overhead is in the output's batch cost, so it reaches the FIFO P&L as cost of goods when sold: the
          // expense is marked capitalised so that report doesn't count it a second time (review H9; reports/profit.ts)
          await tx.execute(sql`update documents set meta = coalesce(meta, '{}'::jsonb) || '{"capitalised": true}'::jsonb where id = ${exp.id}`);
        }
      }

      await logEvent(tx, {
        businessId: bid,
        userId: session.user.id,
        entity: "production",
        entityId: docId!,
        action: input.status === "final" ? "finalised" : "draft_created",
        changes: { docNo, recipe: recipe?.name ?? null, multiplier: input.batchMultiplier, ...(wentNegative.length ? { wentNegative } : {}), ...(noOutput.length ? { noOutput } : {}), ...(costExpenseNo ? { costExpenseNo } : {}) },
      });

      // a production made from a plan moves the plan along (modules/production-planning.md §Following the plan)
      if (input.status === "final") await syncPlanProgress(tx, bid, docId!, session.user.id);
      revalidatePath("/manufacturing/productions");
      revalidatePath("/inventory/stock");
      if (costExpenseNo) revalidatePath("/expenses");
      return { id: docId!, docNo, wentNegative, noOutput, costExpenseNo };
    });
  },
});

export const cancelProduction = action({
  schema: z.object({ id: z.coerce.number().int(), reason: z.string().trim().optional() }),
  permission: "manufacturing.production.cancel",
  run: async ({ id, reason }, session) => {
    const db = await getDb();
    const bid = session.business!.id;

    return db.transaction(async (tx) => {
      const [doc] = await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "production"))).for("update");
      if (!doc) throw new AppError("Production order not found");
      assertMyLocation(session, doc.locationId, "Production order not found");
      if (doc.status === "cancelled") throw new AppError("Already cancelled");
      if (doc.parentId && (doc.meta as { madeForSale?: boolean } | null)?.madeForSale) { // made for a bill: it goes when the bill does
        const [bill] = await tx.select({ docNo: s.documents.docNo, status: s.documents.status }).from(s.documents).where(and(eq(s.documents.id, doc.parentId), eq(s.documents.businessId, bid)));
        if (bill?.status === "final") throw new AppError(`This was made for bill ${bill.docNo ?? ""}. Cancel or edit that bill instead`);
      }

      if (doc.status === "final") {
        await assertOpenPeriod(tx, bid, doc.docDate);
        await reverseDocumentStock(tx, doc.id, {
          businessId: bid,
          createdBy: session.user.id,
          at: new Date(),
        });
      }

      await tx.update(s.documents).set({
        status: "cancelled",
        cancelledAt: new Date(),
        cancelledReason: reason || null,
        updatedAt: new Date(),
      }).where(eq(s.documents.id, id));

      // The expense added for this batch's production cost goes with it — unless it is already paid: money has moved,
      // so that one is left for the user to cancel under Expenses.
      const costExpenseId = Number((doc.meta as { costExpenseId?: number } | null)?.costExpenseId) || null;
      let costExpense: { docNo: string | null; state: "cancelled" | "paid" } | null = null;
      if (costExpenseId) {
        const [e] = await tx.select({ id: s.documents.id, docNo: s.documents.docNo, status: s.documents.status, paidTotal: s.documents.paidTotal }).from(s.documents)
          .where(and(eq(s.documents.id, costExpenseId), eq(s.documents.businessId, bid), eq(s.documents.type, "expense"))).for("update");
        if (e && e.status !== "cancelled") {
          if (D(e.paidTotal).gt(0)) costExpense = { docNo: e.docNo, state: "paid" };
          else {
            await tx.update(s.documents).set({ status: "cancelled", cancelledAt: new Date(), updatedAt: new Date() }).where(eq(s.documents.id, e.id));
            await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "expense", entityId: e.id, action: "cancelled", changes: { byProduction: id } });
            costExpense = { docNo: e.docNo, state: "cancelled" };
          }
        }
      }

      await logEvent(tx, {
        businessId: bid,
        userId: session.user.id,
        entity: "production",
        entityId: id,
        action: "cancelled",
        changes: { reason },
      });

      await syncPlanProgress(tx, bid, id, session.user.id);

      revalidatePath("/manufacturing/productions");
      revalidatePath("/inventory/stock");
      if (costExpense) revalidatePath("/expenses");
      return { ok: true, costExpense };
    });
  },
});

export async function listProductions(session: Session, filters: { page?: number; pageSize?: number; search?: string; status?: string; locationId?: number; /** "batches" = entered by someone, "sold" = made with a bill (make-when-sold.ts); left out = both */ made?: string } = {}) {
  assertServerSession(session);
  const db = await getDb();
  const bid = session.business!.id;
  const page = Math.max(1, filters.page ?? 1), pageSize = filters.pageSize ?? 30;

  const conds = [eq(s.documents.businessId, bid), eq(s.documents.type, "production")];
  const mine = myLocationsWhere(session, s.documents.locationId); if (mine) conds.push(mine);
  if (filters.status && filters.status !== "all") {
    conds.push(eq(s.documents.status, filters.status));
  }
  if (filters.locationId) {
    conds.push(eq(s.documents.locationId, filters.locationId));
  }
  if (filters.made === "sold" || filters.made === "batches") conds.push(sql`(${s.documents.meta} ->> 'madeForSale' = 'true') is ${filters.made === "sold" ? sql`true` : sql`not true`}`);
  if (filters.search?.trim()) {
    conds.push(ilike(s.documents.docNo, `%${filters.search.trim()}%`));
  }

  const docs = await db.select({
    id: s.documents.id,
    docNo: s.documents.docNo,
    docDate: s.documents.docDate,
    status: s.documents.status,
    grandTotal: s.documents.grandTotal,
    locationName: s.locations.name,
    createdBy: s.users.firstName,
    meta: s.documents.meta,
    forBill: sql<string | null>`(select b.doc_no from documents b where b.id = ${s.documents.parentId} and ${s.documents.meta} ->> 'madeForSale' = 'true')`,
  })
    .from(s.documents)
    .leftJoin(s.locations, eq(s.locations.id, s.documents.locationId))
    .leftJoin(s.users, eq(s.users.id, s.documents.createdBy))
    .where(and(...conds))
    .orderBy(desc(s.documents.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  const [tot] = await db.select({ n: sql<number>`count(*)` }).from(s.documents).where(and(...conds));
  const total = Number(tot?.n ?? 0);
  if (!docs.length) return { rows: [], total, page, pageSize };

  const docIds = docs.map((d) => d.id);
  const outputLines = await db.select({
    documentId: s.documentLines.documentId,
    productName: s.products.name,
    variationName: s.variations.name,
    unit: s.units.shortName,
    quantity: s.documentLines.quantity,
    expectedQty: s.documentLines.expectedQty,
    wastedQty: s.documentLines.wastedQty,
    unitCost: s.documentLines.unitPriceExc,
    isPrimary: sql<boolean>`${s.documentLines.lineNo} = 1`,
  })
    .from(s.documentLines)
    .innerJoin(s.products, eq(s.products.id, s.documentLines.productId))
    .innerJoin(s.variations, eq(s.variations.id, s.documentLines.variationId))
    .leftJoin(s.units, eq(s.units.id, s.products.unitId))
    .where(and(inArray(s.documentLines.documentId, docIds), eq(s.documentLines.isOutput, true)));

  const lineMap = new Map<number, typeof outputLines>();
  outputLines.forEach((l) => {
    const list = lineMap.get(l.documentId) || [];
    list.push(l);
    lineMap.set(l.documentId, list);
  });

  const rows = docs.map((d) => {
    const lines = lineMap.get(d.id) || [];
    const primary = lines[0] || null;
    return {
      ...d,
      primaryOutput: primary
        ? {
            name: `${primary.productName}${primary.variationName !== "DEFAULT" ? ` - ${primary.variationName}` : ""}`,
            quantity: primary.quantity,
            expectedQty: primary.expectedQty,
            wastedQty: primary.wastedQty,
            unitCost: primary.unitCost,
            unit: primary.unit || "",
          }
        : null,
      byProductsCount: Math.max(0, lines.length - 1),
    };
  });
  // batch cost is the recipe's cost — hidden without manufacturing.recipe.view_cost
  if (!can(session, "manufacturing.recipe.view_cost")) for (const r of rows) { r.grandTotal = "0"; if (r.primaryOutput) r.primaryOutput.unitCost = "0"; }
  return { rows, total, page, pageSize };
}

export async function getProduction(id: number, session: Session) {
  assertServerSession(session);
  const db = await getDb();
  const bid = session.business!.id;

  const [row] = await db.select({ d: s.documents, locationName: s.locations.name, createdByName: s.users.firstName })
    .from(s.documents).leftJoin(s.locations, eq(s.locations.id, s.documents.locationId)).leftJoin(s.users, eq(s.users.id, s.documents.createdBy))
    .where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "production")));
  if (!row || !inMyLocations(session, row.d.locationId)) return null;
  const doc = { ...row.d, locationName: row.locationName, createdByName: row.createdByName };

  const lines = await db.select({
    id: s.documentLines.id,
    lineNo: s.documentLines.lineNo,
    productId: s.documentLines.productId,
    variationId: s.documentLines.variationId,
    productName: s.products.name,
    variationName: s.variations.name,
    unit: s.units.shortName,
    isOutput: s.documentLines.isOutput,
    quantity: s.documentLines.quantity,
    expectedQty: s.documentLines.expectedQty,
    wastedQty: s.documentLines.wastedQty,
    costSharePercent: s.documentLines.costSharePercent,
    unitPriceExc: s.documentLines.unitPriceExc,
    lineTotal: s.documentLines.lineTotal,
    lotNumber: s.documentLines.lotNumber,
    mfgDate: s.documentLines.mfgDate,
    expiryDate: s.documentLines.expiryDate,
    note: s.documentLines.note,
  })
    .from(s.documentLines)
    .innerJoin(s.products, eq(s.products.id, s.documentLines.productId))
    .innerJoin(s.variations, eq(s.variations.id, s.documentLines.variationId))
    .leftJoin(s.units, eq(s.units.id, s.products.unitId))
    .where(eq(s.documentLines.documentId, id))
    .orderBy(s.documentLines.lineNo);

  const outputs = lines.filter((l) => l.isOutput);
  const ingredients = lines.filter((l) => !l.isOutput);

  return {
    ...doc,
    outputs,
    ingredients,
  };
}

// ==========================================
// OPTIONS / CLIENT LOADERS
// ==========================================

export async function manufacturingOptions(session: Session) {
  assertServerSession(session);
  const db = await getDb();
  const bid = session.business!.id;
  const locs = await db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt))).orderBy(s.locations.id);
  const recipes = await db.select({ id: s.recipes.id, name: s.recipes.name, batchCost: s.recipes.batchCost, productionCostType: s.recipes.productionCostType, productionCost: s.recipes.productionCost })
    .from(s.recipes).where(and(eq(s.recipes.businessId, bid), eq(s.recipes.isActive, true), isNull(s.recipes.deletedAt))).orderBy(s.recipes.name);
  const mine = can(session, "location.access_all") ? locs : locs.filter((l) => session.locationIds.includes(l.id));
  return {
    locations: mine,
    defaultLocationId: mine.find((l) => l.id === session.user.defaultLocationId)?.id ?? mine[0]?.id ?? null,
    recipes,
    sym: session.business!.currencySymbol,
    canFinalise: can(session, "manufacturing.production.finalise"),
    allowNegative: (() => { const st = (session.business!.settings as Record<string, unknown>) ?? {}; const m = (st.manufacturing as Record<string, unknown> | undefined)?.allow_negative; return typeof m === "boolean" ? m : ((st.pos as Record<string, unknown> | undefined)?.allow_overselling !== false); })(),
  };
}

/** Client loader for the production form: recipe lines + stock on hand at the chosen location. */
export async function recipeForProductionAction(recipeId: number, locationId: number) {
  const { requirePermission } = await import("@/lib/auth/session");
  const session = await requirePermission("manufacturing.production.create"); // also the module gate
  return getRecipeForProduction(recipeId, locationId, session);
}

/** Client loader: stock on hand for a set of variations at a location (ad-hoc production shortage hints). */
export async function stockOnHandAction(variationIds: number[], locationId: number) {
  const { requirePermission } = await import("@/lib/auth/session");
  const session = await requirePermission("manufacturing.production.create");
  if (!variationIds.length || !inMyLocations(session, locationId)) return {} as Record<number, number>;
  const db = await getDb(); const bid = session.business!.id;
  // A cut-to-order input holds no level of its own: read its raw product's and report it in the input's own units,
  // the same way the POS shows stock for a cut product (sales.ts).
  const targets = await stockTargetsFor(db, bid, variationIds);
  const tgtIds = [...new Set([...targets.values()].filter((t) => t).map((t) => t!.variationId))];
  if (!tgtIds.length) return {} as Record<number, number>;
  const rows = await db.select({ variationId: s.stockLevels.variationId, q: s.stockLevels.qtyOnHand }).from(s.stockLevels)
    .innerJoin(s.locations, eq(s.locations.id, s.stockLevels.locationId))
    .where(and(eq(s.locations.businessId, bid), eq(s.stockLevels.locationId, locationId), inArray(s.stockLevels.variationId, tgtIds)));
  const onHand = new Map(rows.map((r) => [r.variationId, D(r.q)]));
  const out: Record<number, number> = {};
  for (const id of variationIds) {
    const t = targets.get(id); if (!t) continue;
    const q = onHand.get(t.variationId) ?? new Decimal(0);
    out[id] = (t.factor.gt(0) ? q.div(t.factor) : q).toDecimalPlaces(4).toNumber();
  }
  return out;
}

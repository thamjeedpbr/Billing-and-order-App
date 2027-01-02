import { pgTable, text, boolean, integer, numeric, uniqueIndex, index, date, jsonb, timestamp, primaryKey } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps, softDelete, money, qty, pct } from "./_shared";
import { businesses, locations } from "./tenant";
import { users } from "./auth";
import { products, variations } from "./products";
import { units } from "./master";
import { documents, documentLines } from "./documents";

const notDeleted = sql`deleted_at is null`;

export const recipes = pgTable("recipes", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  name: text("name").notNull(),
  costAllocation: text("cost_allocation").notNull().default("manual_percent"), // manual_percent | by_sale_value | primary_only
  productionCostType: text("production_cost_type").notNull().default("fixed"), // fixed | percentage | per_unit
  productionCost: numeric("production_cost", money).notNull().default("0"),
  ingredientsCost: numeric("ingredients_cost", money).notNull().default("0"),
  batchCost: numeric("batch_cost", money).notNull().default("0"),
  instructions: text("instructions"),
  /** the instructions print under the item on the kitchen's slip, when Settings › POS settings has that on */
  printInstructions: boolean("print_instructions").notNull().default(true),
  /** a sale with none in stock makes it, taking the ingredients out, when the business has that on (lib/make-when-sold.ts) */
  makeWhenSold: boolean("make_when_sold").notNull().default(true),
  isActive: boolean("is_active").notNull().default(true),
  createdBy: fk("created_by").references(() => users.id),
  ...timestamps,
  ...softDelete,
}, (t) => [
  uniqueIndex("recipes_name_uq").on(t.businessId, t.name).where(notDeleted),
]);

export const recipeOutputs = pgTable("recipe_outputs", {
  id: id(),
  recipeId: fk("recipe_id").notNull().references(() => recipes.id, { onDelete: "cascade" }),
  productId: fk("product_id").notNull().references(() => products.id),
  variationId: fk("variation_id").notNull().references(() => variations.id),
  quantity: numeric("quantity", qty).notNull(),
  unitId: fk("unit_id").references(() => units.id),
  unitMultiplier: numeric("unit_multiplier", qty).notNull().default("1"),
  costSharePercent: numeric("cost_share_percent", pct).notNull().default("100"),
  isPrimary: boolean("is_primary").notNull().default(false),
  isDefaultForVariation: boolean("is_default_for_variation").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
}, (t) => [
  uniqueIndex("recipe_outputs_recipe_variation_uq").on(t.recipeId, t.variationId),
  uniqueIndex("recipe_outputs_primary_uq").on(t.recipeId).where(sql`is_primary`),
  uniqueIndex("recipe_outputs_default_uq").on(t.variationId).where(sql`is_default_for_variation`),
  index("recipe_outputs_variation_idx").on(t.variationId),
]);

export const recipeIngredientGroups = pgTable("recipe_ingredient_groups", {
  id: id(),
  recipeId: fk("recipe_id").notNull().references(() => recipes.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  sortOrder: integer("sort_order").notNull().default(0),
});

export const recipeIngredients = pgTable("recipe_ingredients", {
  id: id(),
  recipeId: fk("recipe_id").notNull().references(() => recipes.id, { onDelete: "cascade" }),
  groupId: fk("group_id").references(() => recipeIngredientGroups.id, { onDelete: "set null" }),
  productId: fk("product_id").notNull().references(() => products.id),
  variationId: fk("variation_id").notNull().references(() => variations.id),
  quantity: numeric("quantity", qty).notNull(),
  unitId: fk("unit_id").references(() => units.id),
  unitMultiplier: numeric("unit_multiplier", qty).notNull().default("1"),
  wastePercent: numeric("waste_percent", pct).notNull().default("0"),
  sortOrder: integer("sort_order").notNull().default(0),
}, (t) => [
  index("recipe_ingredients_variation_idx").on(t.variationId),
  index("recipe_ingredients_recipe_idx").on(t.recipeId),
]);

// ---------- modules/production-planning.md — optional module `mfg_planning` (needs manufacturing) ----------
// A plan moves no stock and no money: it works out what to make and what that needs, then creates draft purchases
// and draft productions (linked in production_plan_links). What an open plan "holds" is computed, never stored.
export const productionPlans = pgTable("production_plans", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").notNull().references(() => locations.id),
  planNo: text("plan_no").notNull(),
  planDate: date("plan_date").notNull(),
  dueDate: date("due_date"),
  status: text("status").notNull().default("draft"),               // draft | approved | in_production | done | cancelled
  wholeBatches: boolean("whole_batches").notNull().default(false),
  makeSemiFinished: boolean("make_semi_finished").notNull().default(true),
  notes: text("notes"),
  /** planning-calc output frozen on Approve (steps + materials) — later recipe edits don't change an approved plan */
  snapshot: jsonb("snapshot").$type<Record<string, unknown>>(),
  approvedBy: fk("approved_by").references(() => users.id),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  createdBy: fk("created_by").references(() => users.id),
  ...timestamps,
  ...softDelete,
}, (t) => [
  uniqueIndex("production_plans_no_uq").on(t.businessId, t.planNo),
  index("production_plans_list_idx").on(t.businessId, t.status, t.planDate),
  index("production_plans_open_idx").on(t.businessId, t.locationId).where(sql`status in ('approved', 'in_production') and deleted_at is null`),
]);

export const productionPlanTargets = pgTable("production_plan_targets", {
  id: id(),
  planId: fk("plan_id").notNull().references(() => productionPlans.id, { onDelete: "cascade" }),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  productId: fk("product_id").notNull().references(() => products.id),
  variationId: fk("variation_id").notNull().references(() => variations.id),
  recipeId: fk("recipe_id").references(() => recipes.id),
  quantity: numeric("quantity", qty).notNull(),                     // in the product's base unit
  dueDate: date("due_date"),
  source: text("source").notNull().default("manual"),             // manual | sales_order | low_stock | forecast | what_can_i_make
  sortOrder: integer("sort_order").notNull().default(0),
}, (t) => [index("production_plan_targets_plan_idx").on(t.planId)]);

/** target ← the sales-order lines it covers */
export const productionPlanTargetLinks = pgTable("production_plan_target_links", {
  targetId: fk("target_id").notNull().references(() => productionPlanTargets.id, { onDelete: "cascade" }),
  documentLineId: fk("document_line_id").notNull().references(() => documentLines.id, { onDelete: "cascade" }),
  quantity: numeric("quantity", qty).notNull(),
}, (t) => [primaryKey({ columns: [t.targetId, t.documentLineId] })]);

/** the purchases and productions a plan made (Buy shortages / Make) */
export const productionPlanLinks = pgTable("production_plan_links", {
  planId: fk("plan_id").notNull().references(() => productionPlans.id, { onDelete: "cascade" }),
  documentId: fk("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),                                     // production | purchase
  stepKey: text("step_key"),                                        // productions: which step of the plan
}, (t) => [primaryKey({ columns: [t.planId, t.documentId] }), index("production_plan_links_doc_idx").on(t.documentId)]);

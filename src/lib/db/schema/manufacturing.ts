import { pgTable, text, boolean, integer, numeric, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps, softDelete, money, qty, pct } from "./_shared";
import { businesses } from "./tenant";
import { users } from "./auth";
import { products, variations } from "./products";
import { units } from "./master";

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

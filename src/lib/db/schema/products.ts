import { pgTable, text, boolean, integer, numeric, jsonb, primaryKey, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps, softDelete, money, qty, pct } from "./_shared";
import { businesses, locations } from "./tenant";
import { users } from "./auth";
import { units, brands, categories, taxCategories, priceGroups, warranties } from "./master";

const notDeleted = sql`deleted_at is null`;

// modules/products.md
export const attributeSets = pgTable("attribute_sets", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  name: text("name").notNull(),                        // Size, Colour
}, (t) => [uniqueIndex("attribute_sets_name_uq").on(t.businessId, t.name)]);

export const attributeValues = pgTable("attribute_values", {
  id: id(),
  attributeSetId: fk("attribute_set_id").notNull().references(() => attributeSets.id, { onDelete: "cascade" }),
  value: text("value").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
}, (t) => [uniqueIndex("attribute_values_uq").on(t.attributeSetId, t.value)]);

export const products = pgTable("products", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  name: text("name").notNull(),
  nameAr: text("name_ar"),                             // the name in Arabic: printed under the name on bilingual bills, searched too
  type: text("type").notNull().default("single"),      // single | variable | combo
  sku: text("sku").notNull(),
  barcodeType: text("barcode_type").notNull().default("C128"),
  unitId: fk("unit_id").notNull().references(() => units.id),
  secondaryUnitId: fk("secondary_unit_id").references(() => units.id),
  orderUnit: text("order_unit"),                       // pcs | half | quarter | kg (weighable items ordered by count)
  brandId: fk("brand_id").references(() => brands.id),
  categoryId: fk("category_id").references(() => categories.id),
  subCategoryId: fk("sub_category_id").references(() => categories.id),
  taxCategoryId: fk("tax_category_id").references(() => taxCategories.id),
  taxMode: text("tax_mode").notNull().default("inclusive"),
  hsnCode: text("hsn_code"),
  manageStock: boolean("manage_stock").notNull().default(true),
  // docs/15 — a cut / prepared item keeps no stock of its own: selling it takes `factor` × qty from this raw variation's
  // batches (e.g. "Curry cut" → "Chicken (raw)"). Set → the product itself is treated as non-stock everywhere.
  stockFromVariationId: fk("stock_from_variation_id"), // forward ref to variations, no .references()
  stockFromFactor: numeric("stock_from_factor", qty).notNull().default("1"),
  alertQuantity: numeric("alert_quantity", qty),
  trackBatches: boolean("track_batches").notNull().default(false),
  trackExpiry: boolean("track_expiry").notNull().default(false),
  expiryPeriod: integer("expiry_period"),
  expiryPeriodUnit: text("expiry_period_unit"),       // days | months
  expiryAlertDays: integer("expiry_alert_days"),
  enableSerialNumbers: boolean("enable_serial_numbers").notNull().default(false),
  // docs/25: a used (second-hand) product — modules/used-devices.md; a product that is rented out — modules/rental.md
  isUsed: boolean("is_used").notNull().default(false),
  isRentable: boolean("is_rentable").notNull().default(false),
  rentalTracking: text("rental_tracking"),            // unit (serialised) | bulk
  rentalDeposit: numeric("rental_deposit", money),
  /** modules/rental.md §Pricing 4: rental lines are taxed by this category (else the product's own tax); the rates include tax or not */
  rentTaxCategoryId: fk("rent_tax_category_id").references(() => taxCategories.id),
  rentTaxInclusive: boolean("rent_tax_inclusive").notNull().default(true),
  rentalInsuranceTerms: text("rental_insurance_terms"),
  warrantyId: fk("warranty_id").references(() => warranties.id),
  weight: numeric("weight", qty),
  soldByWeight: boolean("sold_by_weight").notNull().default(false),
  defaultTareG: numeric("default_tare_g", { precision: 10, scale: 2 }),
  // docs/35 — Weighing scales module: the item is sent to the label scales (its code is variations.scale_plu)
  onScale: boolean("on_scale").notNull().default(false),
  /** days the scale prints as "use by" after the packed date (empty = the scale prints none) */
  scaleShelfDays: integer("scale_shelf_days"),
  requiresProcessing: boolean("requires_processing").notNull().default(false),   // must go through a kitchen/cutting station
  processingType: text("processing_type"),            // cutting | cooking | packing
  processingStationId: fk("processing_station_id"),
  preparationTimeMinutes: integer("preparation_time_minutes"),
  qtyEditableInKitchen: boolean("qty_editable_in_kitchen").notNull().default(false),
  kitchenQtyTolerancePercent: numeric("kitchen_qty_tolerance_percent", pct),
  packingCharge: numeric("packing_charge", money),
  reorderLevel: numeric("reorder_level", qty),
  reorderQuantity: numeric("reorder_quantity", qty),
  description: text("description"),
  imageUrl: text("image_url"),
  notForSelling: boolean("not_for_selling").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  customFields: jsonb("custom_fields").notNull().default(sql`'{}'::jsonb`).$type<Record<string, unknown>>(),
  createdBy: fk("created_by").references(() => users.id),
  ...timestamps, ...softDelete,
}, (t) => [
  uniqueIndex("products_sku_uq").on(t.businessId, t.sku).where(notDeleted),
  index("products_business_name_idx").on(t.businessId, t.name),
]);

export const productLocations = pgTable("product_locations", {
  productId: fk("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  locationId: fk("location_id").notNull().references(() => locations.id, { onDelete: "cascade" }),
  reorderLevel: numeric("reorder_level", qty),
  reorderQuantity: numeric("reorder_quantity", qty),
}, (t) => [primaryKey({ columns: [t.productId, t.locationId] })]);

export const productImages = pgTable("product_images", {
  id: id(),
  productId: fk("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  storageKey: text("storage_key").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
});

// Every product has ≥1 variation; single products have one named DEFAULT (hidden in UI).
export const variations = pgTable("variations", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  productId: fk("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  name: text("name").notNull().default("DEFAULT"),
  sku: text("sku").notNull(),
  attributeValues: jsonb("attribute_values").notNull().default(sql`'{}'::jsonb`).$type<Record<string, string>>(),
  purchasePriceExc: numeric("purchase_price_exc", money).notNull().default("0"),
  purchasePriceInc: numeric("purchase_price_inc", money).notNull().default("0"),
  // derived from the prices, so it can be any size (cost 0.30, price 999 = 285,000 %): money-sized, not pct (max 999.9999)
  profitPercent: numeric("profit_percent", money).notNull().default("0"),
  sellPriceExc: numeric("sell_price_exc", money).notNull().default("0"),
  sellPriceInc: numeric("sell_price_inc", money).notNull().default("0"),
  // A variant of the product's core item (e.g. "Broiler" → "Alpha", "Shawai"): sold as "Broiler - Alpha". By default it
  // follows the core's prices (copied on every price change — services/variants.ts) and sells from the core's stock.
  baseVariationId: fk("base_variation_id"),            // self ref, no .references()
  ownPrice: boolean("own_price").notNull().default(true),
  ownStock: boolean("own_stock").notNull().default(true),
  isFeatured: boolean("is_featured").notNull().default(false), // ★ Featured tab on the POS (core item or variant)
  comboItems: jsonb("combo_items").$type<Array<{ variationId: number; quantity: number }>>(),
  barcode: text("barcode"),
  /** docs/35: the item's code on the label scales (PLU), digits only; the scale prints it inside its barcode */
  scalePlu: text("scale_plu"),
  isActive: boolean("is_active").notNull().default(true),
  ...timestamps, ...softDelete,
}, (t) => [
  // one item per scale code in a shop: a scale label must name exactly one item
  uniqueIndex("variations_scale_plu_uq").on(t.businessId, t.scalePlu).where(sql`deleted_at is null and scale_plu is not null`),
  uniqueIndex("variations_sku_uq").on(t.businessId, t.sku).where(notDeleted),
  index("variations_product_idx").on(t.productId),
  index("variations_base_idx").on(t.baseVariationId).where(sql`base_variation_id is not null`),
  // one product per barcode in a shop: a scan must find exactly one item (services/labels.ts assertBarcodeFree)
  uniqueIndex("variations_barcode_uq").on(t.businessId, t.barcode).where(sql`deleted_at is null and barcode is not null and barcode <> ''`),
  // a scan on a bill line (line-scan.ts): the SKU any case, and a scale label's item code without its leading zeros —
  // the expressions must stay the same as the query's, or Postgres reads every variation of the shop
  index("variations_sku_lower_idx").on(t.businessId, sql`lower(${t.sku})`).where(notDeleted),
  index("variations_sku_stripped_idx").on(t.businessId, sql`lower(regexp_replace(coalesce(${t.sku}, ''), '^0+(?=.)', ''))`).where(notDeleted),
  index("variations_barcode_stripped_idx").on(t.businessId, sql`lower(regexp_replace(coalesce(${t.barcode}, ''), '^0+(?=.)', ''))`).where(notDeleted),
]);

export const variationPrices = pgTable("variation_prices", {
  variationId: fk("variation_id").notNull().references(() => variations.id, { onDelete: "cascade" }),
  priceGroupId: fk("price_group_id").notNull().references(() => priceGroups.id, { onDelete: "cascade" }),
  priceType: text("price_type").notNull().default("fixed"),   // fixed (inc tax) | percentage (off default)
  value: numeric("value", money).notNull(),
}, (t) => [primaryKey({ columns: [t.variationId, t.priceGroupId] })]);

export const productRacks = pgTable("product_racks", {
  productId: fk("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  locationId: fk("location_id").notNull().references(() => locations.id, { onDelete: "cascade" }),
  rack: text("rack"), rowNo: text("row_no"), position: text("position"),
}, (t) => [primaryKey({ columns: [t.productId, t.locationId] })]);

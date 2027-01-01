import { pgTable, text, boolean, integer, numeric, jsonb, date, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps, softDelete, money, pct, qty } from "./_shared";
import { businesses, locations } from "./tenant";

const tenant = { id: id(), businessId: fk("business_id").notNull().references(() => businesses.id) };
const notDeleted = sql`deleted_at is null`;

// ---------- Dynamic tax (modules/tax-and-invoice-templates.md Part 1) ----------
export const taxComponents = pgTable("tax_components", {
  ...tenant,
  code: text("code").notNull(),            // CGST | SGST | IGST | CESS | VAT | custom
  name: text("name").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  ...softDelete,
}, (t) => [uniqueIndex("tax_components_code_uq").on(t.businessId, t.code).where(notDeleted)]);

export const taxCategories = pgTable("tax_categories", {
  ...tenant,
  name: text("name").notNull(),            // 'GST 18%', 'Exempt'
  nominalRate: numeric("nominal_rate", pct).notNull().default("0"),
  isActive: boolean("is_active").notNull().default(true),
  ...softDelete,
}, (t) => [uniqueIndex("tax_categories_name_uq").on(t.businessId, t.name).where(notDeleted)]);

export const taxRules = pgTable("tax_rules", {
  ...tenant,
  taxCategoryId: fk("tax_category_id").notNull().references(() => taxCategories.id, { onDelete: "cascade" }),
  name: text("name"),
  supplyType: text("supply_type"),         // intra_state | inter_state | export | sez | null=any
  customerType: text("customer_type"),     // registered | unregistered | null=any
  locationId: fk("location_id").references(() => locations.id),
  effectiveFrom: date("effective_from").notNull().default("1900-01-01"),
  effectiveTo: date("effective_to"),
  priority: integer("priority").notNull().default(0),
  components: jsonb("components").notNull().$type<Array<{ component: string; rate: number }>>(),
  isActive: boolean("is_active").notNull().default(true),
}, (t) => [index("tax_rules_lookup_idx").on(t.businessId, t.taxCategoryId, t.effectiveFrom)]);

// ---------- Units, brands, categories ----------
export const units = pgTable("units", {
  ...tenant,
  name: text("name").notNull(),
  shortName: text("short_name").notNull(),
  allowDecimal: boolean("allow_decimal").notNull().default(false),
  baseUnitId: fk("base_unit_id"),
  baseUnitMultiplier: numeric("base_unit_multiplier", qty),
  ...timestamps, ...softDelete,
}, (t) => [uniqueIndex("units_short_name_uq").on(t.businessId, t.shortName).where(notDeleted)]);

export const brands = pgTable("brands", {
  ...tenant,
  name: text("name").notNull(),
  description: text("description"),
  ...timestamps, ...softDelete,
}, (t) => [uniqueIndex("brands_name_uq").on(t.businessId, t.name).where(notDeleted)]);

/** Models of a brand, as kept before 0110. Repairs have their own list now (repair_models, copied from here); kept for PCs on an older version. */
export const brandModels = pgTable("brand_models", {
  ...tenant,
  brandId: fk("brand_id").notNull().references(() => brands.id),
  name: text("name").notNull(),
  ...timestamps, ...softDelete,
}, (t) => [uniqueIndex("brand_models_name_uq").on(t.brandId, t.name).where(notDeleted), index("brand_models_business_idx").on(t.businessId)]);

export const categories = pgTable("categories", {
  ...tenant,
  parentId: fk("parent_id"),
  name: text("name").notNull(),
  code: text("code"),
  description: text("description"),
  sortOrder: integer("sort_order").notNull().default(0),
  requiresProcessing: boolean("requires_processing"),     // default for products (null = not set)
  processingType: text("processing_type"),
  processingStationId: fk("processing_station_id"),
  ...timestamps, ...softDelete,
}, (t) => [uniqueIndex("categories_name_uq").on(t.businessId, sql`coalesce(${t.parentId},0)`, t.name).where(notDeleted)]);

// ---------- Pricing groups & customer groups ----------
export const priceGroups = pgTable("price_groups", {
  ...tenant,
  name: text("name").notNull(),
  description: text("description"),
  isActive: boolean("is_active").notNull().default(true),
  ...timestamps, ...softDelete,
}, (t) => [uniqueIndex("price_groups_name_uq").on(t.businessId, t.name).where(notDeleted)]);

export const customerGroups = pgTable("customer_groups", {
  ...tenant,
  name: text("name").notNull(),
  discountPercent: numeric("discount_percent", pct).notNull().default("0"),
  priceGroupId: fk("price_group_id").references(() => priceGroups.id),
  ...timestamps, ...softDelete,
}, (t) => [uniqueIndex("customer_groups_name_uq").on(t.businessId, t.name).where(notDeleted)]);

// ---------- Payment methods & accounts (modules/payments.md §1–2) ----------
export const accountTypes = pgTable("account_types", {
  ...tenant,
  parentId: fk("parent_id"),
  name: text("name").notNull(),
  ...softDelete,
});

export const paymentMethods = pgTable("payment_methods", {
  ...tenant,
  name: text("name").notNull(),
  code: text("code").notNull(),            // cash | card | upi | cheque | bank_transfer | credit | other | custom
  kind: text("kind").notNull().default("other"),
  isCash: boolean("is_cash").notNull().default(false),
  requiresReference: boolean("requires_reference").notNull().default(false),
  referenceLabel: text("reference_label"),
  allowedInPos: boolean("allowed_in_pos").notNull().default(true),
  allowedInPurchase: boolean("allowed_in_purchase").notNull().default(true),
  isSystem: boolean("is_system").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  defaultAccountId: fk("default_account_id").references(() => paymentAccounts.id),
  accountTypeId: fk("account_type_id").references(() => accountTypes.id),
  options: jsonb("options").notNull().default(sql`'{}'::jsonb`),
  ...softDelete,
}, (t) => [uniqueIndex("payment_methods_code_uq").on(t.businessId, t.code).where(notDeleted)]);

export const paymentAccounts = pgTable("payment_accounts", {
  ...tenant,
  locationId: fk("location_id").references(() => locations.id),
  name: text("name").notNull(),
  accountNumber: text("account_number"),
  bankName: text("bank_name"),
  ifsc: text("ifsc"),
  upiId: text("upi_id"),
  accountTypeId: fk("account_type_id").references(() => accountTypes.id),
  openingBalance: numeric("opening_balance", money).notNull().default("0"),
  openingDate: date("opening_date"),
  note: text("note"),
  isClosed: boolean("is_closed").notNull().default(false),
  createdBy: fk("created_by"),
  ...timestamps, ...softDelete,
});

export const expenseCategories = pgTable("expense_categories", {
  ...tenant,
  parentId: fk("parent_id"),
  name: text("name").notNull(),
  code: text("code"),
  accountingCode: text("accounting_code"),
  isActive: boolean("is_active").notNull().default(true),
  /** Shown as a button on Add expense; the rest sit under "More kinds". */
  isFavourite: boolean("is_favourite").notNull().default(false),
  ...softDelete,
});

export const warranties = pgTable("warranties", {
  ...tenant,
  name: text("name").notNull(),
  description: text("description"),
  duration: integer("duration").notNull(),
  durationUnit: text("duration_unit").notNull().default("months"),
  ...softDelete,
});

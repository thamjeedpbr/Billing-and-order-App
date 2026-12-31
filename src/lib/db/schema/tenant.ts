import { pgTable, text, boolean, smallint, integer, jsonb, timestamp, numeric, char, index, uniqueIndex, date } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps, softDelete, pct } from "./_shared";
import { countries } from "./countries";
import type { BranchTargets } from "../../branch-targets";
import type { BranchAccounts } from "../../payments/branch-accounts";

// docs/03 §1 — tenant
export const businesses = pgTable("businesses", {
  id: id(),
  name: text("name").notNull(),
  // docs/03 §2a: picking a country fills currency + time zone below as defaults (the business can still change them),
  // and decides the dialling code and rules for every mobile number. null = made before countries (treated as India).
  countryId: fk("country_id").references(() => countries.id),
  currencyCode: char("currency_code", { length: 3 }).notNull().default("INR"),
  currencySymbol: text("currency_symbol").notNull().default("₹"),
  currencyPlacement: text("currency_placement").notNull().default("before"),
  currencyPrecision: smallint("currency_precision").notNull().default(2),
  quantityPrecision: smallint("quantity_precision").notNull().default(2),
  timeZone: text("time_zone").notNull().default("Asia/Kolkata"),
  dateFormat: text("date_format").notNull().default("dd/MM/yyyy"),
  fyStartMonth: smallint("fy_start_month").notNull().default(4),
  taxLabel1: text("tax_label_1"),
  taxNumber1: text("tax_number_1"),
  taxLabel2: text("tax_label_2"),
  taxNumber2: text("tax_number_2"),
  sellPriceTax: text("sell_price_tax").notNull().default("inclusive"),
  defaultProfitPercent: numeric("default_profit_percent", pct).notNull().default("0"),
  costingMethod: text("costing_method").notNull().default("fifo"),
  skuPrefix: text("sku_prefix"),
  enableProductExpiry: boolean("enable_product_expiry").notNull().default(false),
  stopSellingBeforeDays: integer("stop_selling_before_days").notNull().default(0),
  transactionEditDays: integer("transaction_edit_days").notNull().default(30),
  // books closed up to and including this local date: nothing dated on or before it can be cancelled, edited or deleted
  booksLockedUntil: date("books_locked_until", { mode: "string" }),
  // <subdomain>.quikpair.com opens this business directly (docs/20 §3); control database
  subdomain: text("subdomain"),
  logoUrl: text("logo_url"),
  // module toggles + all jsonb settings (docs/03, modules/settings.md)
  // docs/25 §3.1: the kind of shop chosen at creation — a preset for modules and seed data, nothing reads it after that
  shopType: text("shop_type").notNull().default("general"),
  enabledModules: jsonb("enabled_modules").notNull().default(sql`'{}'::jsonb`).$type<Record<string, boolean>>(),
  settings: jsonb("settings").notNull().default(sql`'{}'::jsonb`).$type<Record<string, unknown>>(),
  isActive: boolean("is_active").notNull().default(true),
  ...timestamps,
}, (t) => [uniqueIndex("businesses_subdomain_uq").on(t.subdomain).where(sql`subdomain is not null`)]);

export const locations = pgTable("locations", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  code: text("code"),
  name: text("name").notNull(),
  addressLine1: text("address_line_1"),
  addressLine2: text("address_line_2"),
  city: text("city"),
  state: text("state"),
  stateCode: text("state_code"),
  country: text("country"),
  zipCode: text("zip_code"),
  mobile: text("mobile"),
  email: text("email"),
  website: text("website"),
  invoiceSchemeId: fk("invoice_scheme_id"),
  defaultPriceGroupId: fk("default_price_group_id"),
  defaultStationId: fk("default_station_id"),
  stationAutoBalance: boolean("station_auto_balance").notNull().default(false),
  /** modules/rental.md: units kept for rent live here; sales and the POS never take stock from it */
  isRentalFleet: boolean("is_rental_fleet").notNull().default(false),
  /** the branch's own payment accounts (lib/payments/branch-accounts.ts); empty = the master setup */
  defaultPaymentAccounts: jsonb("default_payment_accounts").$type<BranchAccounts>().notNull().default(sql`'{}'::jsonb`),
  receiptPrinter: jsonb("receipt_printer").notNull().default(sql`'{}'::jsonb`),
  /** Saudi Arabia: this shop's national address for ZATCA ({ street, building, district, city, postalZone, additional }); empty = the business's (services/zatca.ts) */
  zatcaAddress: jsonb("zatca_address").notNull().default(sql`'{}'::jsonb`),
  /** Super admin turned this shop off (docs/19 §14): no new bills in it. Set there only — the company's own "Active" is is_active. */
  switchedOff: boolean("switched_off").notNull().default(false),
  /** monthly targets (lib/branch-targets.ts): { from: { "2026-12": { sales: "850000" } }, only: { … } } */
  targets: jsonb("targets").$type<BranchTargets>().notNull().default(sql`'{}'::jsonb`),
  isActive: boolean("is_active").notNull().default(true),
  customFields: jsonb("custom_fields").notNull().default(sql`'{}'::jsonb`),
  ...timestamps,
  ...softDelete,
});

// docs/03 §8 — race-safe document numbering
export const numberSequences = pgTable("number_sequences", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").references(() => locations.id),
  docType: text("doc_type").notNull(),
  name: text("name").notNull(),
  prefix: text("prefix").notNull().default(""),
  pattern: text("pattern").notNull().default("{prefix}{seq}"),
  seqPadding: smallint("seq_padding").notNull().default(4),
  nextNumber: integer("next_number").notNull().default(1),
  resetPeriod: text("reset_period").notNull().default("never"), // never | yearly | fy | monthly | daily
  lastResetKey: text("last_reset_key"),
  isDefault: boolean("is_default").notNull().default(false),
}, (t) => [
  // One series per (business, location, doc type, name) — lets nextNumber()'s first-use insert `on conflict do nothing` instead of racing.
  uniqueIndex("number_sequences_series_uq").on(t.businessId, sql`coalesce(${t.locationId}, 0)`, t.docType, t.name),
]);

export const customFieldDefinitions = pgTable("custom_field_definitions", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  entity: text("entity").notNull(),
  key: text("key").notNull(),
  label: text("label").notNull(),
  fieldType: text("field_type").notNull().default("text"),
  options: jsonb("options"),
  isRequired: boolean("is_required").notNull().default(false),
  showOnInvoice: boolean("show_on_invoice").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
}, (t) => [uniqueIndex("custom_field_defs_uq").on(t.businessId, t.entity, t.key)]);

export const auditLogs = pgTable("audit_logs", {
  id: id(),
  businessId: fk("business_id").notNull(),
  userId: fk("user_id"),
  entity: text("entity").notNull(),
  entityId: fk("entity_id").notNull(),
  action: text("action").notNull(),
  changes: jsonb("changes"),
  ip: text("ip"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // Super admin's activity feeds read the newest rows: one business's, and the platform-wide one (platform-overview.ts)
  index("audit_logs_business_idx").on(t.businessId, t.createdAt, t.id),
  index("audit_logs_created_idx").on(t.createdAt, t.id),
  // the failure counters (KDS PIN tries, desktop sign-ins, licence activations) count recent rows of one entity under a
  // lock: this keeps that a short index range, not a scan of the business's whole trail
  index("audit_logs_entity_recent_idx").on(t.businessId, t.entity, t.entityId, t.action, t.createdAt),
]);

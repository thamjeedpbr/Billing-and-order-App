import { pgTable, text, boolean, integer, jsonb, smallint, char, index } from "drizzle-orm/pg-core";
import { id, timestamps } from "./_shared";
import type { PhoneRules } from "../../countries";

// docs/03 §2a — the country master: platform reference data (no business_id), the same rows with the same ids in every
// database (control, business, desktop). Filled by migration from src/lib/countries-data.ts; never per tenant.
export const countries = pgTable("countries", {
  id: id(),
  name: text("name").notNull().unique(),
  /** ISO 3166-1 alpha-2 (IN, AE) */
  code: char("code", { length: 2 }).notNull().unique(),
  /** dialling code without "+" (91, 971) */
  countryCode: text("country_code").notNull(),
  flagIcon: text("flag_icon"),
  /** rules for the national number: length | min_length + max_length, pattern (also the allowed leading digits), example */
  phoneValidation: jsonb("phone_validation").$type<PhoneRules>(),
  currencyCode: char("currency_code", { length: 3 }).notNull().default("INR"),
  currencySymbol: text("currency_symbol").notNull().default("₹"),
  currencyName: text("currency_name"),
  currencyDecimals: smallint("currency_decimals").notNull().default(2),
  currencyPosition: text("currency_position").notNull().default("before"),
  timeZone: text("time_zone").notNull().default("Asia/Kolkata"),
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
}, (t) => [index("countries_active_sort_idx").on(t.isActive, t.sortOrder)]);

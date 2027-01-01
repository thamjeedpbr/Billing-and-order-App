import { pgTable, text, boolean, numeric, date, timestamp, index, check, jsonb } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, money } from "./_shared";
import { businesses } from "./tenant";
import { users } from "./auth";
import { categories } from "./master";
import { contacts } from "./contacts";

// modules/loyalty.md — customer loyalty points. The base rate and the spending rules live in
// businesses.settings.loyalty; category rules are rows here. The points ledger is append-only and signed.
// There is no balance column: a customer's points = Σ loyalty_entries.points (a stored total would be overwritten
// between counters by sync — derived numbers are rebuilt, never synced, docs/18 §B3c).

export const LOYALTY_RULE_MODES = ["replace", "extra"] as const;
export type LoyaltyRuleMode = (typeof LOYALTY_RULE_MODES)[number];
export const LOYALTY_KINDS = ["earn", "redeem", "to_wallet", "adjust", "expire"] as const;
export type LoyaltyKind = (typeof LOYALTY_KINDS)[number];

/** Category rules. Never edited: a change stops the rule and adds a new one, so old bills keep their rates. */
export const loyaltyRules = pgTable("loyalty_rules", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  categoryId: fk("category_id").notNull().references(() => categories.id),
  /** set = the rule covers that sub-category only (beats a rule on its category) */
  subCategoryId: fk("sub_category_id").references(() => categories.id),
  /** `earnPoints` points for every `earnPer` spent; 0 points = the category earns nothing */
  earnPoints: numeric("earn_points", money).notNull(),
  earnPer: numeric("earn_per", money).notNull(),
  /** replace = instead of the base rate; extra = on top of it */
  mode: text("mode").notNull().default("replace").$type<LoyaltyRuleMode>(),
  validFrom: date("valid_from"),
  validTo: date("valid_to"),
  isActive: boolean("is_active").notNull().default(true),
  createdBy: fk("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
}, (t) => [
  index("loyalty_rules_business_idx").on(t.businessId, t.isActive),
  check("loyalty_rules_mode_chk", sql`mode in ('replace','extra')`),
  check("loyalty_rules_rate_chk", sql`earn_points >= 0 and earn_per > 0`),
  check("loyalty_rules_dates_chk", sql`valid_from is null or valid_to is null or valid_from <= valid_to`),
]);

/** What a bill's points were worked out with — kept on its entries so later rate changes never rewrite old bills. */
export type LoyaltySnapshot = {
  earnPoints: string; earnPer: string; count: "exc" | "inc"; rounding: "whole" | "2dp"; minBill: string; when: "billed" | "paid";
  rules: Array<{ id: number; categoryId: number; subCategoryId: number | null; earnPoints: string; earnPer: string; mode: LoyaltyRuleMode }>;
};

/** The points ledger. `points` is signed (+ in, − out). */
export const loyaltyEntries = pgTable("loyalty_entries", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  contactId: fk("contact_id").notNull().references(() => contacts.id),
  kind: text("kind").notNull().$type<LoyaltyKind>(),
  points: numeric("points", money).notNull(),
  /** money value of points spent or moved to the wallet (point value at the time) */
  value: numeric("value", money),
  /** document (a bill's earn deltas) | payment | manual */
  sourceType: text("source_type"),
  sourceId: fk("source_id"),
  /** earn rows: the base amount the points were counted on, and the rates used */
  baseAmount: numeric("base_amount", money),
  rateSnapshot: jsonb("rate_snapshot").$type<LoyaltySnapshot>(),
  entryDate: date("entry_date").notNull(),
  note: text("note"),
  createdBy: fk("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("loyalty_entries_contact_idx").on(t.businessId, t.contactId, t.entryDate),
  index("loyalty_entries_source_idx").on(t.businessId, t.sourceType, t.sourceId),
  check("loyalty_entries_kind_chk", sql`kind in ('earn','redeem','to_wallet','adjust','expire')`),
]);

import { pgTable, text, boolean, numeric, date, timestamp, index, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, money } from "./_shared";
import { businesses } from "./tenant";
import { users } from "./auth";
import { documents, payments } from "./documents";
import type { CommissionModule, CommissionBasis } from "../../commission-rules";
export { COMMISSION_MODULES, COMMISSION_BASES, COMMISSION_BASES_FOR, type CommissionModule, type CommissionBasis } from "../../commission-rules";

// modules/commissions.md — staff commissions. Rules say who earns what; entries are the signed ledger written inside the
// posting transaction (sync-to-target deltas); payouts are the money handed over (an expense + payment out).
// Pending for a person = Σ entries − Σ payouts.

export const commissionRules = pgTable("commission_rules", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  userId: fk("user_id").notNull().references(() => users.id),
  module: text("module").notNull().$type<CommissionModule>(),
  basis: text("basis").notNull().$type<CommissionBasis>(),
  rateType: text("rate_type").notNull().$type<"percentage" | "fixed">(),
  rate: numeric("rate", { precision: 12, scale: 4 }).notNull(),
  /** sale rules only: earns on the used (second-hand) items of the bill alone (products.is_used) — a person may hold
   *  one of these beside their ordinary sale rule */
  usedOnly: boolean("used_only").notNull().default(false),
  /** rules are never edited or deleted: a change deactivates the old rule and adds a new one */
  isActive: boolean("is_active").notNull().default(true),
  createdBy: fk("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
}, (t) => [
  index("commission_rules_user_idx").on(t.businessId, t.userId),
  check("commission_rules_module_chk", sql`module in ('sale','repair','rental')`),
  check("commission_rules_basis_chk", sql`basis in ('order_total','bill_total','profit','labour','order_paid')`),
  check("commission_rules_rate_type_chk", sql`rate_type in ('percentage','fixed')`),
  check("commission_rules_rate_chk", sql`rate >= 0`),
]);

export const commissionEntries = pgTable("commission_entries", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  userId: fk("user_id").notNull().references(() => users.id),
  ruleId: fk("rule_id").notNull().references(() => commissionRules.id),
  // snapshot of the rule, so a later rule change never rewrites history
  module: text("module").notNull(),
  basis: text("basis").notNull(),
  rateType: text("rate_type").notNull(),
  rate: numeric("rate", { precision: 12, scale: 4 }).notNull(),
  sourceType: text("source_type").notNull().default("document"),
  /** the bill; empty only on an entry a shop PC with an older app sent without saying which bill (sync/meta.ts TYPED_REFS) */
  sourceId: fk("source_id"),
  /** the base this delta was worked out on (the new target base) and the signed amount it adds */
  baseAmount: numeric("base_amount", money).notNull(),
  amount: numeric("amount", money).notNull(),
  entryDate: date("entry_date").notNull(),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("commission_entries_user_date_idx").on(t.businessId, t.userId, t.entryDate),
  index("commission_entries_source_idx").on(t.businessId, t.sourceType, t.sourceId),
]);

export const commissionPayouts = pgTable("commission_payouts", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  userId: fk("user_id").notNull().references(() => users.id),
  /** a payout whose expense document is cancelled no longer counts (the queries join it) */
  amount: numeric("amount", money).notNull(),
  paidOn: date("paid_on").notNull(),
  expenseDocumentId: fk("expense_document_id").references(() => documents.id),
  paymentId: fk("payment_id").references(() => payments.id),
  periodFrom: date("period_from"),
  periodTo: date("period_to"),
  note: text("note"),
  createdBy: fk("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("commission_payouts_user_idx").on(t.businessId, t.userId, t.paidOn),
  check("commission_payouts_amount_chk", sql`amount > 0`),
]);

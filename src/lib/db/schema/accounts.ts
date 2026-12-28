import { pgTable, text, numeric, timestamp, integer, date, uniqueIndex, index, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps, softDelete, money } from "./_shared";
import { businesses, locations } from "./tenant";
import { users } from "./auth";
import { documents } from "./documents";

/**
 * modules/accounting.md — the books are derived (services/gl.ts) from documents, payments and these journals;
 * only ledgers that no master stands for (capital, drawings, loans, fixed assets, other income…) are stored here.
 */
export const ledgers = pgTable("ledgers", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  name: text("name").notNull(),
  groupKey: text("group_key").notNull(),                       // lib/accounts/chart.ts GROUPS
  openingBalance: numeric("opening_balance", money).notNull().default("0"),
  openingDc: text("opening_dc").notNull().default("dr"),     // dr | cr
  note: text("note"),
  ...timestamps, ...softDelete,
}, (t) => [uniqueIndex("ledgers_name_uq").on(t.businessId, sql`lower(${t.name})`).where(sql`deleted_at is null`)]);

/** Journal voucher (JV-{fy}-{seq}): rows of debit ledger · credit ledger · amount, SherAcc style — each row balances. */
export const journals = pgTable("journals", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").references(() => locations.id),
  docNo: text("doc_no").notNull(),
  journalDate: timestamp("journal_date", { withTimezone: true }).notNull(),
  narration: text("narration"),
  total: numeric("total", money).notNull(),
  createdBy: fk("created_by").notNull().references(() => users.id),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [uniqueIndex("journals_docno_uq").on(t.businessId, t.docNo), index("journals_date_idx").on(t.businessId, t.journalDate)]);

export const journalLines = pgTable("journal_lines", {
  id: id(),
  journalId: fk("journal_id").notNull().references(() => journals.id, { onDelete: "cascade" }),
  lineNo: integer("line_no").notNull(),
  drKey: text("dr_key").notNull(),                            // ledger keys (lib/accounts/chart.ts)
  crKey: text("cr_key").notNull(),
  amount: numeric("amount", money).notNull(),
  narration: text("narration"),
}, (t) => [
  index("journal_lines_journal_idx").on(t.journalId),
  index("journal_lines_dr_idx").on(t.drKey), index("journal_lines_cr_idx").on(t.crKey),
  check("journal_lines_amount_chk", sql`amount > 0`), check("journal_lines_sides_chk", sql`dr_key <> cr_key`),
]);

/**
 * A shop asset and how it loses value (modules/accounting.md §Fixed assets). One bought with Expenses › Buy an asset
 * follows its expense document (services/fixed-assets.ts); an older one has none — its cost is in the books already.
 */
export const fixedAssets = pgTable("fixed_assets", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  documentId: fk("document_id").references(() => documents.id),
  ledgerId: fk("ledger_id").notNull().references(() => ledgers.id), // a ledger under Fixed Assets
  name: text("name").notNull(),
  cost: numeric("cost", money).notNull(),
  inUseFrom: date("in_use_from").notNull(),
  method: text("method"),                                      // none | straight | reducing; null = not chosen yet
  lifeYears: numeric("life_years", { precision: 7, scale: 2 }), // straight
  yearlyRate: numeric("yearly_rate", { precision: 7, scale: 4 }), // reducing, % a year
  scrapValue: numeric("scrap_value", money).notNull().default("0"),
  /** charged before the app took over, up to and including `openingUpto` */
  openingDepreciation: numeric("opening_depreciation", money).notNull().default("0"),
  openingUpto: date("opening_upto"),
  createdBy: fk("created_by").notNull().references(() => users.id),
  ...timestamps, ...softDelete,
}, (t) => [
  uniqueIndex("fixed_assets_document_uq").on(t.documentId), index("fixed_assets_business_idx").on(t.businessId), index("fixed_assets_ledger_idx").on(t.ledgerId),
  check("fixed_assets_method_chk", sql`method is null or method = 'none' or (method = 'straight' and life_years > 0) or (method = 'reducing' and yearly_rate > 0 and yearly_rate <= 100)`),
  check("fixed_assets_amounts_chk", sql`cost > 0 and scrap_value >= 0 and opening_depreciation >= 0`),
]);

/** One asset's depreciation for one month, and the journal that posted it. Taken back = a reversing journal, never a delete. */
export const depreciationEntries = pgTable("depreciation_entries", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  assetId: fk("asset_id").notNull().references(() => fixedAssets.id),
  month: date("month").notNull(),                              // its first day
  amount: numeric("amount", money).notNull(),
  journalId: fk("journal_id").notNull().references(() => journals.id),
  reversalJournalId: fk("reversal_journal_id").references(() => journals.id),
  ...timestamps,
}, (t) => [
  uniqueIndex("depreciation_entries_month_uq").on(t.assetId, t.month).where(sql`reversal_journal_id is null`),
  index("depreciation_entries_business_idx").on(t.businessId), index("depreciation_entries_journal_idx").on(t.journalId),
  check("depreciation_entries_amount_chk", sql`amount > 0`),
]);

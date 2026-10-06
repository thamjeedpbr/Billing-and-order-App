import { pgTable, text, numeric, timestamp, integer, uniqueIndex, index, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps, softDelete, money } from "./_shared";
import { businesses, locations } from "./tenant";
import { users } from "./auth";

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

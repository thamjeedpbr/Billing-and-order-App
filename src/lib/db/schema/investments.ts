import { pgTable, text, numeric, timestamp, index, uniqueIndex, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, money, pct } from "./_shared";
import { businesses } from "./tenant";
import { users } from "./auth";
import { contacts } from "./contacts";

// modules/investments.md — investors put money in their wallet; part of it can be locked for investments (Phase 1).
// The wallet itself stays the contact's advances (customer-balance.ts walletBalance); `locked_amount` is how much of it
// is kept back from the investor's own bills and withdrawals. `investor_entries` is the investor's append-only log
// (lock / unlock now; invest, capital_return, profit, loss with deals in Phase 2–3) — the investment statement reads it.

export const INVESTOR_STATUSES = ["active", "paused"] as const;
export type InvestorStatus = (typeof INVESTOR_STATUSES)[number];
export const INVESTOR_ENTRY_KINDS = ["lock", "unlock"] as const;
export type InvestorEntryKind = (typeof INVESTOR_ENTRY_KINDS)[number];

export const investors = pgTable("investors", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  contactId: fk("contact_id").notNull().references(() => contacts.id),
  /** the investor's share of the profit their money earns, % — the default for each deal (changeable per deal) */
  defaultSharePct: numeric("default_share_pct", pct).notNull().default("0"),
  status: text("status").notNull().default("active").$type<InvestorStatus>(),
  /** part of the wallet kept for investments: not spent on their own bills, not withdrawn */
  lockedAmount: numeric("locked_amount", money).notNull().default("0"),
  note: text("note"),
  createdBy: fk("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("investors_contact_uq").on(t.businessId, t.contactId),
  check("investors_status_chk", sql`status in ('active','paused')`),
  check("investors_share_chk", sql`default_share_pct >= 0 and default_share_pct <= 100`),
  check("investors_locked_chk", sql`locked_amount >= 0`),
]);

export const investorEntries = pgTable("investor_entries", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  investorId: fk("investor_id").notNull().references(() => investors.id),
  kind: text("kind").notNull().$type<InvestorEntryKind>(),
  amount: numeric("amount", money).notNull(),
  /** locked amount after this entry (a running figure the statement shows) */
  lockedAfter: numeric("locked_after", money).notNull(),
  note: text("note"),
  createdBy: fk("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("investor_entries_investor_idx").on(t.investorId, t.createdAt),
  check("investor_entries_kind_chk", sql`kind in ('lock','unlock')`),
  check("investor_entries_amount_chk", sql`amount > 0`),
]);

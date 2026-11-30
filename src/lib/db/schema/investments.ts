import { pgTable, text, numeric, timestamp, index, uniqueIndex, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, money, pct, qty } from "./_shared";
import { businesses } from "./tenant";
import { users } from "./auth";
import { contacts } from "./contacts";
import { documents, payments } from "./documents";

// modules/investments.md — investors put money in their wallet; part of it can be locked for investments (Phase 1).
// The wallet itself stays the contact's advances (customer-balance.ts walletBalance); `locked_amount` is how much of it
// is kept back from the investor's own bills and withdrawals. `investor_entries` is the investor's append-only log
// (lock / unlock now; invest, capital_return, profit, loss with deals in Phase 2–3) — the investment statement reads it.

export const INVESTOR_STATUSES = ["active", "paused"] as const;
export type InvestorStatus = (typeof INVESTOR_STATUSES)[number];
/** lock / unlock: wallet ⇄ locked. invest: into a deal (from locked first, then free). capital_return: back out of a
 *  deal. profit: their share of a settled deal's profit, paid into the wallet. payout: capital + profit handed to the
 *  investor at settlement (a wallet refund payment, ref_type 'investment_deal'). */
export const INVESTOR_ENTRY_KINDS = ["lock", "unlock", "invest", "capital_return", "profit", "payout"] as const;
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
  /** Phase 2: wallet money now in open deals (it paid for stock). Still theirs, still in the wallet total, never spendable */
  investedAmount: numeric("invested_amount", money).notNull().default("0"),
  note: text("note"),
  /** Phase 5: the read-only investment statement link (`/iv/<token>`, `<businessId>-<ulid>`); null until shared, rotating replaces it */
  publicToken: text("public_token"),
  createdBy: fk("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("investors_contact_uq").on(t.businessId, t.contactId),
  uniqueIndex("investors_token_uq").on(t.publicToken),
  check("investors_status_chk", sql`status in ('active','paused')`),
  check("investors_share_chk", sql`default_share_pct >= 0 and default_share_pct <= 100`),
  check("investors_locked_chk", sql`locked_amount >= 0`),
  check("investors_invested_chk", sql`invested_amount >= 0`),
]);

export const investorEntries = pgTable("investor_entries", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  investorId: fk("investor_id").notNull().references(() => investors.id),
  kind: text("kind").notNull().$type<InvestorEntryKind>(),
  amount: numeric("amount", money).notNull(),
  /** locked amount after this entry (a running figure the statement shows) */
  lockedAfter: numeric("locked_after", money).notNull(),
  /** invest / capital_return: the deal */
  dealId: fk("deal_id").references(() => investmentDeals.id),
  note: text("note"),
  createdBy: fk("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("investor_entries_investor_idx").on(t.investorId, t.createdAt),
  check("investor_entries_kind_chk", sql`kind in ('lock','unlock','invest','capital_return','profit','payout')`),
  check("investor_entries_amount_chk", sql`amount > 0`),
]);

// modules/investments.md Phase 2 — "Pay with investors" on a purchase: one numbered deal per purchase, one stake per
// investor. The investors' part is a real supplier payment (`payment_id`) from the account that holds their funds; their
// wallet total does not move (the money is still theirs), only `investors.invested_amount` does. The batches the purchase
// brings in are its stock_layers (source_document_id = purchase_id): each one is shared by the stakes as amount / total.

export const DEAL_STATUSES = ["open", "settled", "cancelled"] as const;
export type DealStatus = (typeof DEAL_STATUSES)[number];

export const investmentDeals = pgTable("investment_deals", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  dealNo: text("deal_no").notNull(),
  purchaseId: fk("purchase_id").notNull().references(() => documents.id),
  /** the investors' money in this deal (sum of the stakes) */
  investorTotal: numeric("investor_total", money).notNull(),
  /** the supplier payment for the investors' part */
  paymentId: fk("payment_id").references(() => payments.id),
  status: text("status").notNull().default("open").$type<DealStatus>(),
  note: text("note"),
  // Phase 3: the figures at settlement, frozen (until then they are worked out live from the sales of its batches)
  settledUnits: numeric("settled_units", qty),
  settledCost: numeric("settled_cost", money),
  settledSales: numeric("settled_sales", money),
  settledProfit: numeric("settled_profit", money),
  ownerProfit: numeric("owner_profit", money),
  createdBy: fk("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  settledAt: timestamp("settled_at", { withTimezone: true }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("investment_deals_no_uq").on(t.businessId, t.dealNo),
  // one live deal per purchase (an undone one may be followed by a new one)
  uniqueIndex("investment_deals_purchase_uq").on(t.purchaseId).where(sql`status <> 'cancelled'`),
  check("investment_deals_status_chk", sql`status in ('open','settled','cancelled')`),
  check("investment_deals_total_chk", sql`investor_total > 0`),
]);

export const investmentStakes = pgTable("investment_stakes", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  dealId: fk("deal_id").notNull().references(() => investmentDeals.id),
  investorId: fk("investor_id").notNull().references(() => investors.id),
  amount: numeric("amount", money).notNull(),
  /** the investor's share of this deal's profit, % (their default unless changed for this deal) */
  sharePct: numeric("share_pct", pct).notNull(),
  /** how much of `amount` came out of the locked part (the rest was free) — an undo puts it back there */
  fromLocked: numeric("from_locked", money).notNull().default("0"),
  /** Phase 3, at settlement: their profit paid into the wallet, the wallet payment and the expense that books it */
  profitAmount: numeric("profit_amount", money).notNull().default("0"),
  profitPaymentId: fk("profit_payment_id").references(() => payments.id),
  profitExpenseId: fk("profit_expense_id").references(() => documents.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("investment_stakes_uq").on(t.dealId, t.investorId),
  index("investment_stakes_investor_idx").on(t.investorId),
  check("investment_stakes_amount_chk", sql`amount > 0`),
  check("investment_stakes_share_chk", sql`share_pct >= 0 and share_pct <= 100`),
]);

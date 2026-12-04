import { pgTable, text, integer, timestamp, boolean, jsonb, numeric, index, uniqueIndex, primaryKey } from "drizzle-orm/pg-core";
import { id, fk, money, timestamps } from "./_shared";

/**
 * docs/37 §12 — UAE e-invoicing providers, chosen per company by Super admin like "Where the data lives".
 *
 * All four are **control** tables (CONTROL_ONLY in tenant-move): Super admin keeps the provider list, our own provider
 * accounts and each company's choice here, and the webhook `/api/uae-einv/hook/<account public_id>` finds the company
 * through them before any business database is opened. Keys are sealed (lib/db/secret-box). The bills and their
 * status stay in the business's own database.
 */

/** The catalogue of accredited providers (the Ministry's list of 91 + a practice provider). Pure data: no deploy to add or fix one. */
export const einvProviders = pgTable("einv_providers", {
  id: id(),
  code: text("code").notNull(),                        // stable slug: "acube", "docflow", "mof-61"
  name: text("name").notNull(),
  mofNo: integer("mof_no"),                            // number on the Ministry's list; null = not on it (practice provider)
  // built_in = an adapter in code · setup = works with the generic set-up below · not_supported · unchecked · test
  support: text("support").notNull().default("unchecked"),
  // generic | sandbox | acube | qvalia | wafeq | flick — which code talks to it (lib/uae/providers)
  adapter: text("adapter").notNull().default("generic"),
  kind: text("kind"),                                  // API platform / ERP vendor / consultancy … (survey, docs/37 §6.6)
  genericConfig: jsonb("generic_config").$type<Record<string, unknown>>(), // addresses, sign-in, paths, status words (no secrets)
  companyFields: jsonb("company_fields").$type<Array<{ key: string; label: string; secret?: boolean }>>(),
  docsUrl: text("docs_url"),
  notes: text("notes"),
  enabled: boolean("enabled").notNull().default(true),
  updatedBy: integer("updated_by"),
  ...timestamps,
}, (t) => [uniqueIndex("einv_providers_code_uq").on(t.code)]);

/** A connection to one provider: ours (owner = platform, many companies) or a company's own contract (owner = business). */
export const einvAccounts = pgTable("einv_accounts", {
  id: id(),
  publicId: text("public_id").notNull(),               // random, in the webhook URL
  owner: text("owner").notNull(),                      // platform | business
  businessId: fk("business_id"),                       // the company, for owner = business; no FK (docs/20)
  providerId: fk("provider_id").notNull(),
  env: text("env").notNull().default("test"),          // test | live
  label: text("label").notNull(),
  // the provider's keys as JSON, sealed; for generic providers also the company's own overrides of the set-up
  credentialsSealed: text("credentials_sealed"),
  settings: jsonb("settings").$type<Record<string, unknown>>(), // non-secret per-account values (participant id, user name …)
  accessTokenSealed: text("access_token_sealed"),
  tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
  webhookSecretSealed: text("webhook_secret_sealed"),
  partnerRef: text("partner_ref"),
  allowanceMonth: integer("allowance_month"),          // messages included per month (null = pay per message)
  warnPct: integer("warn_pct").notNull().default(80),
  status: text("status").notNull().default("new"),     // new | connected | failing | off
  lastOkAt: timestamp("last_ok_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdBy: integer("created_by"),
  ...timestamps,
}, (t) => [
  uniqueIndex("einv_accounts_public_uq").on(t.publicId),
  index("einv_accounts_business_idx").on(t.businessId),
]);

/** Where one company's e-invoices go — one row per UAE company. */
export const einvAssignments = pgTable("einv_assignments", {
  businessId: fk("business_id").primaryKey(),          // no FK: the business row lives in its own database
  mode: text("mode").notNull().default("off"),         // quikpair | own | off
  accountId: fk("account_id"),
  previousAccountId: fk("previous_account_id"),        // bills already sent keep checking status here
  providerCompanyRef: text("provider_company_ref"),    // sub-account / legal-entity id at the provider (our accounts)
  keysBy: text("keys_by").notNull().default("admin"),  // admin | company — who enters an own provider's keys
  lockedByAdmin: boolean("locked_by_admin").notNull().default(false),
  // charges for Quikpair's provider (docs/37 §12.6) — an own provider is never charged by us
  billing: text("billing").notNull().default("included"), // included (bills included, extras charged) | per_bill (every bill) | none
  pricePerBill: numeric("price_per_bill", money),      // AED per extra bill (per bill on "per_bill"); null = 0
  billsIncluded: integer("bills_included"),            // per period; null = none
  billsPer: text("bills_per").notNull().default("month"), // month | year
  overLimit: text("over_limit").notNull().default("charge"), // charge (keep sending) | hold (stop until bills are added)
  warnPct: integer("warn_pct").notNull().default(80),
  revenueGroup: text("revenue_group"),                 // large (≥ AED 50M, 1 Jan 2027) | small (1 Jul 2027) | government (1 Oct 2027)
  participantId: text("participant_id"),               // 0235:<TIN>
  registration: text("registration").notNull().default("none"), // none | pending_emaratax | registered
  autoSend: boolean("auto_send").notNull().default(true),
  receive: boolean("receive").notNull().default(false),
  assignedBy: integer("assigned_by"),
  ...timestamps,
}, (t) => [index("einv_assignments_account_idx").on(t.accountId)]);

/** Messages per company per month, counted from the business databases (billing and allowance warnings). */
export const einvUsage = pgTable("einv_usage", {
  businessId: fk("business_id").notNull(),
  month: text("month").notNull(),                      // 2027-01
  accountId: fk("account_id"),
  sent: integer("sent").notNull().default(0),
  received: integer("received").notNull().default(0),
  refused: integer("refused").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
}, (t) => [primaryKey({ columns: [t.businessId, t.month] })]);

/**
 * docs/37 §12.6 — what Super admin recorded for one company's e-invoice charges: a pack of bills added to a period
 * (bills > 0, paid with it) or a payment for extra bills (bills = 0). Control only.
 */
export const einvPayments = pgTable("einv_payments", {
  id: id(),
  businessId: fk("business_id").notNull(),
  period: text("period").notNull(),                    // 2026-12 (month) or 2026 (year) — the period the bills count in
  bills: integer("bills").notNull().default(0),
  amount: numeric("amount", money).notNull().default("0"),
  method: text("method").notNull(),                    // cash | bank | card | upi | other
  reference: text("reference"),
  note: text("note"),
  paidAt: timestamp("paid_at", { withTimezone: true }).notNull().defaultNow(),
  recordedBy: integer("recorded_by"),
  ...timestamps,
}, (t) => [index("einv_payments_business_idx").on(t.businessId, t.period)]);

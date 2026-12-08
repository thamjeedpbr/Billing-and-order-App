import { pgTable, text, boolean, integer, bigint, jsonb, timestamp, numeric, index, uniqueIndex, uuid, primaryKey } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, money, timestamps } from "./_shared";
import { businesses } from "./tenant";
import { users } from "./auth";
import { countries } from "./countries";
import type { ModuleOverrides } from "../../modules/registry";

// docs/19 — platform (SaaS) tables, managed by the super admin. Plans are global; a subscription belongs to one business.

export type PlanFeatures = {
  /** optional modules the plan includes (kitchen, manufacturing, lanes, delivery, printer, commissions); absent = all */
  modules?: string[];
  maxUsers?: number | null;
  maxLocations?: number | null;
};

export const plans = pgTable("plans", {
  id: id(),
  name: text("name").notNull(),
  description: text("description"),
  // country-specific pricing (like Quikpair): a plan for one country's businesses; null = offered everywhere
  countryId: fk("country_id").references(() => countries.id),
  // per_business: subscription with PCs included · per_device: subscription per PC · one_time: pay once per PC
  pricingStyle: text("pricing_style").notNull().default("per_business"),
  price: numeric("price", money).notNull().default("0"),
  currency: text("currency").notNull().default("INR"),
  // monthly | quarterly | yearly | none (one-time)
  period: text("period").notNull().default("monthly"),
  devicesIncluded: integer("devices_included").notNull().default(1),
  extraDevicePrice: numeric("extra_device_price", money).notNull().default("0"),
  maxDevices: integer("max_devices"),
  // cloud | offline_hub | hub_sync | per_pc (docs/18 §0)
  setups: jsonb("setups").notNull().default(sql`'["cloud"]'::jsonb`).$type<string[]>(),
  features: jsonb("features").notNull().default(sql`'{}'::jsonb`).$type<PlanFeatures>(),
  trialDays: integer("trial_days").notNull().default(0),
  // desktop licences (L2): check in every N days, then grace days, then read-only
  checkinDays: integer("checkin_days").notNull().default(30),
  graceDays: integer("grace_days").notNull().default(15),
  offlineLicenceDays: integer("offline_licence_days").notNull().default(365),
  // one-time plans: months of updates included
  updatesMonths: integer("updates_months"),
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
});

export const subscriptions = pgTable("subscriptions", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  planId: fk("plan_id").notNull().references(() => plans.id),
  // trial | active | suspended | cancelled — past due / expired are worked out from the dates (lib/platform/subscription.ts)
  status: text("status").notNull().default("active"),
  periodStart: timestamp("period_start", { withTimezone: true }).notNull().defaultNow(),
  periodEnd: timestamp("period_end", { withTimezone: true }),          // null = no end (one-time plans)
  devicesAllowed: integer("devices_allowed").notNull().default(1),
  updatesUntil: timestamp("updates_until", { withTimezone: true }),
  // this company's own changes to its plan's modules (lib/modules/registry.ts allowedModules, docs/19 §13)
  // this company's own price and billing period (null = the plan's), e.g. a yearly discount (companyPrice, docs/19 §3)
  customPrice: numeric("custom_price", money),
  customPeriod: text("custom_period"),          // monthly | quarterly | yearly — subscription plans only
  priceNote: text("price_note"),                // why: "10% off yearly", "launch offer"
  moduleOverrides: jsonb("module_overrides").notNull().default(sql`'{}'::jsonb`).$type<ModuleOverrides>(),
  notes: text("notes"),
  ...timestamps,
}, (t) => [uniqueIndex("subscriptions_business_uq").on(t.businessId)]);

export const subscriptionPayments = pgTable("subscription_payments", {
  id: id(),
  subscriptionId: fk("subscription_id").notNull().references(() => subscriptions.id),
  amount: numeric("amount", money).notNull(),
  method: text("method").notNull(),                 // cash | upi | bank | card | other
  reference: text("reference"),
  paidAt: timestamp("paid_at", { withTimezone: true }).notNull(),
  periods: integer("periods").notNull().default(1), // plan periods this payment adds
  periodEndBefore: timestamp("period_end_before", { withTimezone: true }),
  periodEndAfter: timestamp("period_end_after", { withTimezone: true }),
  note: text("note"),
  recordedBy: fk("recorded_by").notNull().references(() => users.id),
  ...timestamps,
}, (t) => [index("subscription_payments_sub_idx").on(t.subscriptionId, t.paidAt)]);

// docs/20 — where each business's data lives. Control database only. No row = the business is in this (control)
// database, as every business was before the split.
export const tenantDatabases = pgTable("tenant_databases", {
  businessId: fk("business_id").primaryKey().references(() => businesses.id),
  // cloud: its own PostgreSQL (address below) · offline: desktop PCs only, no cloud database
  kind: text("kind").notNull(),
  urlSealed: text("url_sealed"),          // lib/db/secret-box.ts — never stored or shown in clear
  directUrlSealed: text("direct_url_sealed"), // for migrations, when `url` goes through a pooler
  // Setup D (docs/24 §2): the restricted login the PCs use to work straight on this database — never the owner's
  deviceUrlSealed: text("device_url_sealed"),
  deviceHost: text("device_host"),
  host: text("host"),                     // shown to the super admin (no credentials)
  // provisioning | ready | failed | needs_attention (a migration failed)
  status: text("status").notNull().default("provisioning"),
  schemaVersion: integer("schema_version").notNull().default(0),
  // lib/db/migrate.ts CUSTOM_SQL_HASH of the custom SQL last applied (null = before this was kept): a change re-runs it
  customSqlHash: text("custom_sql_hash"),
  lastError: text("last_error"),
  ...timestamps,
});

// docs/29 — a separate database for the system log (audit_logs): one per business, optional; business_id 0 = the
// platform's own log (super admin actions, platform events). No row = the log stays in the main database. Control only.
export const logDatabases = pgTable("log_databases", {
  businessId: fk("business_id").primaryKey(),       // no FK: 0 is the platform, not a business
  urlSealed: text("url_sealed").notNull(),          // lib/db/secret-box.ts — never stored or shown in clear
  host: text("host"),                               // shown to the super admin (no credentials)
  // provisioning | ready | failed | needs_attention (a log migration failed) | stopped (new lines go back to the main database)
  status: text("status").notNull().default("provisioning"),
  schemaVersion: integer("schema_version").notNull().default(0),
  lastError: text("last_error"),
  lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
  // §5a: trim the oldest months above this size; never inside the last keep_days; export a month before dropping it
  limitMb: integer("limit_mb"),
  keepDays: integer("keep_days").notNull().default(90),
  exportBeforeTrim: boolean("export_before_trim").notNull().default(true),
  // the nightly size check (§5a): its size then, and "full" = the keep_days window alone is over the limit
  sizeBytes: bigint("size_bytes", { mode: "number" }),
  sizeCheckedAt: timestamp("size_checked_at", { withTimezone: true }),
  full: boolean("full").notNull().default(false),
  // the newest line in it, and the lines waiting for it in its main database's outbox — noted by the cron tick (§5)
  lastWriteAt: timestamp("last_write_at", { withTimezone: true }),
  waiting: integer("waiting").notNull().default(0),
  // a change of address to a new, empty database: the old one (sealed) whose lines are still being copied across,
  // and how far the copy got (created_at, id of the last line copied). Cleared once everything is across (§5).
  copyFromSealed: text("copy_from_sealed"),
  copyFromHost: text("copy_from_host"),
  copyCursor: jsonb("copy_cursor").$type<{ at: string; id: number } | null>(),
  copyCopied: integer("copy_copied").notNull().default(0),
  ...timestamps,
});

// docs/29 §5a — each business's main database against its limit (0 = the control database itself). The nightly size
// check fills the sizes; the limits are set in Super admin (null = the platform default). Control only.
export const databaseSizes = pgTable("database_sizes", {
  businessId: fk("business_id").primaryKey(),        // no FK: 0 is the control database
  mainBytes: bigint("main_bytes", { mode: "number" }),
  mainEstimated: boolean("main_estimated").notNull().default(false), // kept in the control database: its share, estimated
  logBytes: bigint("log_bytes", { mode: "number" }), // its system log lines still in the main database
  limitMb: integer("limit_mb"),                      // main database limit; null = platform default
  logLimitMb: integer("log_limit_mb"),               // the log lines in the main database (no log database); null = default
  checkedAt: timestamp("checked_at", { withTimezone: true }),
  lastTrim: jsonb("last_trim").$type<{ at: string; lines: number; bytes: number; before: string } | null>(),
  ...timestamps,
});

// docs/20 §2 — which business a login belongs to, read before the business's own database is opened. No row = the
// login's user lives in this (control) database (super admins, businesses not moved yet).
export const loginDirectory = pgTable("login_directory", {
  authUserId: uuid("auth_user_id").primaryKey(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("login_directory_business_idx").on(t.businessId)]);

// docs/19 §1, §4–5 — desktop PCs, activation keys and the licences issued to them. Control database only.
export const devices = pgTable("devices", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  machineHash: text("machine_hash").notNull(),        // sha256 of the PC's hardware id — never the id itself
  name: text("name"),                                 // the PC's name, as it reported itself
  nodeCode: text("node_code"),                        // S1, S2 … (docs/18 §3) — bill series of this PC
  tokenHash: text("token_hash").notNull(),            // sha256 of the device token the PC renews with
  appVersion: text("app_version"),
  platform: text("platform"),
  activatedVia: text("activated_via").notNull(),      // login | key | offline
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  // cloud sync (docs/18 §0 "Changing setup"): when it last synced, and what the PC said at the end of its last run —
  // whether bills were still waiting to go up and whether it shares on the shop Wi-Fi (hub). Null = never said (older app)
  syncAt: timestamp("sync_at", { withTimezone: true }),
  syncPending: boolean("sync_pending"),
  syncReportAt: timestamp("sync_report_at", { withTimezone: true }),
  isHub: boolean("is_hub"),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex("devices_machine_uq").on(t.businessId, t.machineHash).where(sql`revoked_at is null`),
  uniqueIndex("devices_token_uq").on(t.tokenHash),
]);

export const activationKeys = pgTable("activation_keys", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  keyHash: text("key_hash").notNull(),                // sha256 of BOAPP-XXXX-XXXX-XXXX — shown once when made
  hint: text("hint").notNull(),                       // last 4 characters, to tell keys apart
  usesAllowed: integer("uses_allowed").notNull().default(1),
  uses: integer("uses").notNull().default(0),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  note: text("note"),
  createdBy: fk("created_by").references(() => users.id),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [uniqueIndex("activation_keys_hash_uq").on(t.keyHash)]);

export const licences = pgTable("licences", {
  id: id(),
  deviceId: fk("device_id").notNull().references(() => devices.id),
  payload: jsonb("payload").notNull().$type<Record<string, unknown>>(),
  issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
  renewBy: timestamp("renew_by", { withTimezone: true }).notNull(),
  graceUntil: timestamp("grace_until", { withTimezone: true }).notNull(),
}, (t) => [index("licences_device_idx").on(t.deviceId, t.issuedAt)]);

// docs/27 §7e — platform-wide integration settings the super admin sets in Super admin › Integrations instead of Worker
// secrets (the WhatsApp sign-in number and its webhook). Control database only. Secrets are sealed (lib/db/secret-box);
// a key with no row falls back to the server's environment variable (lib/platform-settings.ts).
export const platformSettings = pgTable("platform_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  isSecret: boolean("is_secret").notNull().default(false),
  updatedBy: integer("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// docs/12 §6b — where files (pictures, attachments, exports) are kept. business_id 0 = the platform's default, set in
// Super admin › Storage; a business's own row (Settings › Storage) wins for its files. No row at all = the built-in
// Supabase Storage of the server's project. Control database only.
export const storageConfigs = pgTable("storage_configs", {
  businessId: fk("business_id").primaryKey(),       // no FK: 0 is the platform
  // supabase = the server's own Supabase project · s3 = any S3-compatible store (R2, AWS S3, Supabase S3, B2, Wasabi…)
  provider: text("provider").notNull(),
  preset: text("preset"),                           // r2 | aws | supabase | b2 | wasabi | spaces | other — for the screen
  endpoint: text("endpoint"),                       // https://<account>.r2.cloudflarestorage.com
  region: text("region"),
  bucket: text("bucket"),
  accessKeyId: text("access_key_id"),
  secretSealed: text("secret_sealed"),              // lib/db/secret-box.ts — never stored or shown in clear
  pathStyle: boolean("path_style").notNull().default(true),
  // the store files were in before the last change (sealed JSON): read from it until the copy is done, then cleared
  previousSealed: text("previous_sealed"),
  // idle | copying | failed (the copy of files from the previous store)
  copyStatus: text("copy_status").notNull().default("idle"),
  copyCopied: integer("copy_copied").notNull().default(0),
  copyError: text("copy_error"),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  lastError: text("last_error"),
  // docs/31 §A2: set up by Super admin › business › Storage & backup — the business sees it, read only
  lockedByAdmin: boolean("locked_by_admin").notNull().default(false),
  updatedBy: integer("updated_by"),
  ...timestamps,
});

// docs/12 §6c — daily backups of each business's data. business_id 0 = the platform's defaults (Super admin › Storage ›
// Daily backups); a business's own row (Settings › Backups) sets how long its copies are kept. Control database only.
export const backupSettings = pgTable("backup_settings", {
  businessId: fk("business_id").primaryKey(),       // no FK: 0 is the platform
  enabled: boolean("enabled").notNull().default(true), // the platform's row: daily backups on for everyone
  keepDays: integer("keep_days"),                   // null = the platform's default
  // docs/31 §A2 — set by Super admin only. Local time of day in the business's time zone ('02:00'); null = the default
  runAt: text("run_at"),
  // the first good copy of each month is kept this many months past keep_days; null = the platform's default (0 = none)
  keepMonthly: integer("keep_monthly"),
  updatedBy: integer("updated_by"),
  ...timestamps,
});

// Each backup made: the file is in the business's store (lib/files), bucket exports, key <business>/backups/…
export const backupRuns = pgTable("backup_runs", {
  id: id(),
  businessId: fk("business_id").notNull(),
  key: text("key"),
  bytes: bigint("bytes", { mode: "number" }),
  status: text("status").notNull(),                 // running | ok | failed | deleted
  error: text("error"),
  manual: boolean("manual").notNull().default(false),
  // docs/31 §A2 — which destination (backup_targets.slot) and which store it was (lib/files/backup-store.ts targetRef):
  // a run made in a store that has since been replaced is never deleted from, or read from, the new one
  target: text("target").notNull().default("primary"),
  targetRef: text("target_ref"),
  encrypted: boolean("encrypted").notNull().default(false),
  sha256: text("sha256"),                            // of the .gz before encryption
  counts: jsonb("counts").$type<Record<string, number>>(), // rows per table when it was made
  checkedAt: timestamp("checked_at", { withTimezone: true }),
  checkOk: boolean("check_ok"),
  checkNote: text("check_note"),
  createdBy: integer("created_by"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => [index("backup_runs_business_idx").on(t.businessId, t.startedAt)]);

// docs/31 §A2 — where a business's backups go, set by Super admin. No row for 'primary' = the business's file store
// (today's behaviour); a 'secondary' row = a second copy of every backup. Control database only.
export const backupTargets = pgTable("backup_targets", {
  businessId: fk("business_id").notNull(),          // no FK, like storage_configs
  slot: text("slot").notNull(),                     // primary | secondary
  mode: text("mode").notNull(),                     // files = the business's file store · s3 = a store of its own
  preset: text("preset"),
  endpoint: text("endpoint"),
  region: text("region"),
  bucket: text("bucket"),
  prefix: text("prefix"),                           // folder inside the bucket, '' or 'quikpair/'
  accessKeyId: text("access_key_id"),
  secretSealed: text("secret_sealed"),
  pathStyle: boolean("path_style").notNull().default(true),
  passphraseSealed: text("passphrase_sealed"),      // null = not encrypted (lib/files/backup-crypt.ts)
  lastOkAt: timestamp("last_ok_at", { withTimezone: true }),
  lastError: text("last_error"),
  updatedBy: integer("updated_by"),
  ...timestamps,
}, (t) => [primaryKey({ columns: [t.businessId, t.slot] })]);

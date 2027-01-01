import { pgTable, text, integer, bigint, boolean, index, uniqueIndex, timestamp } from "drizzle-orm/pg-core";
import { id, fk, timestamps } from "./_shared";
import { businesses } from "./tenant";

/**
 * docs/38 — a shop PC's backups copied off the PC (Google Drive, Supabase, an S3-compatible store, a folder). All four tables live only
 * on the PC's own database (LOCAL_TABLES, never synced): the places hold sealed keys of that PC, and the files are on
 * its disk. The website's own backups are backup_settings / backup_targets / backup_runs (docs/31).
 */

/** When the PC backs up, and the passphrase that locks the copies off the PC. One row per business. */
export const pcBackupSettings = pgTable("pc_backup_settings", {
  businessId: fk("business_id").primaryKey().references(() => businesses.id),
  runAt: text("run_at"),                                   // 'HH:MM' in the business's time zone; null = once a day (any time)
  runAt2: text("run_at_2"),                                // an optional second time
  onQuit: boolean("on_quit").notNull().default(false),     // also when the app is closed (at most once an hour)
  passphraseSealed: text("passphrase_sealed"),             // null = copies are not locked (secret-box, this PC's key)
  passphraseSetAt: timestamp("passphrase_set_at", { withTimezone: true }),
  /** a Google Drive sign-in under way (sealed JSON: state, PKCE verifier, then the result) — services/pc-backup.ts */
  gdrivePending: text("gdrive_pending"),
  updatedBy: integer("updated_by"),
  ...timestamps,
});

/** A place off the PC that every backup is copied to (at most two). */
export const pcBackupPlaces = pgTable("pc_backup_places", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  slot: integer("slot").notNull(),                         // 1 | 2
  kind: text("kind").notNull().$type<"supabase" | "s3" | "folder" | "gdrive">(),
  preset: text("preset"),                                  // lib/files/presets.ts key (s3; 'supabase' for Supabase)
  endpoint: text("endpoint"),
  region: text("region"),
  bucket: text("bucket"),
  prefix: text("prefix"),                                  // folder inside the bucket
  accessKeyId: text("access_key_id"),
  secretSealed: text("secret_sealed"),                     // s3 / supabase: the secret key; gdrive: the refresh token
  pathStyle: boolean("path_style").notNull().default(true),
  folderPath: text("folder_path"),                         // kind 'folder'
  gdriveAccount: text("gdrive_account"),                   // kind 'gdrive': the Google account (email)
  gdriveFolderId: text("gdrive_folder_id"),                // the app's folder "Quikpair backups / <business>"
  gdriveFolderName: text("gdrive_folder_name"),
  quotaUsed: bigint("quota_used", { mode: "number" }),      // the account's space, read after each copy
  quotaLimit: bigint("quota_limit", { mode: "number" }),
  keepDays: integer("keep_days").notNull().default(30),
  keepMonthly: integer("keep_monthly").notNull().default(12),
  lastOkAt: timestamp("last_ok_at", { withTimezone: true }),
  lastTryAt: timestamp("last_try_at", { withTimezone: true }),
  lastError: text("last_error"),
  updatedBy: integer("updated_by"),
  ...timestamps,
}, (t) => [uniqueIndex("pc_backup_places_slot_uq").on(t.businessId, t.slot)]);

/** A backup file the desktop shell made in the PC's backup folder. */
export const pcBackupFiles = pgTable("pc_backup_files", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  name: text("name").notNull(),
  path: text("path").notNull(),
  bytes: bigint("bytes", { mode: "number" }).notNull(),
  sha256: text("sha256").notNull(),
  kind: text("kind").notNull().$type<"daily" | "manual" | "quit" | "restore">(),
  madeAt: timestamp("made_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("pc_backup_files_made_idx").on(t.businessId, t.madeAt)]);

/** One file's copy in one place: waiting (for the internet, or its turn) → ok, or failed (the store said no). */
export const pcBackupCopies = pgTable("pc_backup_copies", {
  id: id(),
  fileId: fk("file_id").notNull().references(() => pcBackupFiles.id, { onDelete: "cascade" }),
  placeId: fk("place_id").notNull().references(() => pcBackupPlaces.id, { onDelete: "cascade" }),
  status: text("status").notNull().$type<"waiting" | "uploading" | "ok" | "failed" | "skipped" | "deleted">(),
  offline: boolean("offline").notNull().default(false),    // the last try couldn't reach the place (no internet, USB out)
  key: text("key"),                                        // name in the store / folder
  bytes: bigint("bytes", { mode: "number" }),
  encrypted: boolean("encrypted").notNull().default(false),
  attempts: integer("attempts").notNull().default(0),
  nextTryAt: timestamp("next_try_at", { withTimezone: true }),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  doneAt: timestamp("done_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("pc_backup_copies_place_idx").on(t.placeId, t.status), index("pc_backup_copies_file_idx").on(t.fileId)]);

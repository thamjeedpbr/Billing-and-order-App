import { pgTable, text, integer, jsonb, timestamp, index, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk } from "./_shared";

/**
 * docs/29 §3 — log lines waiting for a log database that couldn't be reached (or wasn't ready). In every main
 * database; the cron mover (lib/db/log.ts moveWaitingLogs) copies them across and removes them. `ref` makes the move
 * safe to repeat: the log database ignores a ref it already has.
 */
export const logOutbox = pgTable("log_outbox", {
  id: id(),
  targetBusinessId: fk("target_business_id").notNull(), // whose log database: a business, or 0 = the platform's
  ref: uuid("ref").notNull().default(sql`gen_random_uuid()`),
  businessId: fk("business_id").notNull(),
  userId: fk("user_id"),
  entity: text("entity").notNull(),
  entityId: fk("entity_id").notNull(),
  action: text("action").notNull(),
  changes: jsonb("changes"),
  ip: text("ip"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
}, (t) => [index("log_outbox_target_idx").on(t.targetBusinessId, t.id)]);

/**
 * docs/29 §3 — tries that a security check counts under a lock (wrong KDS PINs, failed desktop sign-ins, licence
 * activations). They stay in the main database, next to the check, wherever the system log goes.
 */
export const securityAttempts = pgTable("security_attempts", {
  id: id(),
  businessId: fk("business_id").notNull(),
  entity: text("entity").notNull(),        // kitchen_station | desktop_login | licence_activation
  entityId: fk("entity_id").notNull(),
  subject: text("subject"),                // what was tried, when the count is per name (the login of a desktop sign-in)
  ip: text("ip"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("security_attempts_recent_idx").on(t.businessId, t.entity, t.entityId, t.createdAt)]);

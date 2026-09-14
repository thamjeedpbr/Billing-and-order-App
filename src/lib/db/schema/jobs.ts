import { pgTable, text, jsonb, integer, smallint, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk } from "./_shared";

// docs/12 — Laravel-style jobs table; light runner = Cloudflare cron, heavy runner = Supabase Edge Function
export const jobs = pgTable("jobs", {
  id: id(),
  businessId: fk("business_id"),
  kind: text("kind").notNull(),
  class: text("class").notNull().default("heavy"), // light | heavy
  payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`).$type<Record<string, unknown>>(),
  progress: jsonb("progress").notNull().default(sql`'{}'::jsonb`).$type<Record<string, unknown>>(),
  status: text("status").notNull().default("queued"), // queued | running | done | failed | cancelled
  priority: smallint("priority").notNull().default(5),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3),
  runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
  lockedAt: timestamp("locked_at", { withTimezone: true }),
  lockedBy: text("locked_by"),
  lastError: text("last_error"),
  result: jsonb("result"),
  idempotencyKey: text("idempotency_key"),
  createdBy: fk("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => [
  index("jobs_claim_idx").on(t.class, t.priority, t.runAfter).where(sql`status = 'queued'`),
  uniqueIndex("jobs_idem_uq").on(t.idempotencyKey).where(sql`idempotency_key is not null`),
]);

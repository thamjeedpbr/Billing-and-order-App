import { pgTable, text, boolean, integer, jsonb, date, timestamp, uniqueIndex, index, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps } from "./_shared";
import { businesses, locations } from "./tenant";
import { users } from "./auth";
import { contacts } from "./contacts";

// docs/30 §3 — Feedback (optional module `feedback`): one row per request for feedback on a repair, a rental, a used
// device sold or an ordinary bill. The link (`/f/<token>`) is made when it is asked for; the customer's answer is kept
// on the same row; low ratings open a follow-up that staff work through (`feedback_follow_ups`).
export const FEEDBACK_SOURCES = ["repair", "rental", "used_device", "sale"] as const;
export type FeedbackSource = (typeof FEEDBACK_SOURCES)[number];
export const FOLLOW_UP_STATES = ["none", "open", "closed"] as const;

export const feedback = pgTable("feedback", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").references(() => locations.id),
  source: text("source").$type<FeedbackSource>().notNull(),
  /** repair_jobs.id / rental_orders.id / product_serials.id (used device) / documents.id (sale) */
  sourceId: fk("source_id").notNull(),
  /** "JOB-26-0412 · iPhone 12" — what the customer is rating, kept as it was */
  subject: text("subject").notNull(),
  contactId: fk("contact_id").references(() => contacts.id),
  /** the technician / salesperson at the time (staff ratings) */
  staffUserId: fk("staff_user_id").references(() => users.id),
  /** `<businessId>-<random>`: the public link /f/<token> */
  token: text("token").notNull(),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  requestedBy: fk("requested_by").references(() => users.id),
  /** how it went out: whatsapp (Cloud API), link (copied / click-to-chat) */
  channel: text("channel"),
  // ── the answer ──
  rating: integer("rating"),
  /** star questions: { quality: 5, on_time: 3 } */
  aspects: jsonb("aspects").$type<Record<string, number>>().notNull().default(sql`'{}'::jsonb`),
  /** the questions as they were asked (labels can change later) */
  questions: jsonb("questions").$type<Array<{ key: string; label: string }>>().notNull().default(sql`'[]'::jsonb`),
  comment: text("comment"),
  recommend: boolean("recommend"),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  editedAt: timestamp("edited_at", { withTimezone: true }),
  editUntil: timestamp("edit_until", { withTimezone: true }),
  /** opened the Google review button */
  googleClickedAt: timestamp("google_clicked_at", { withTimezone: true }),
  // ── follow-up ──
  followUp: text("follow_up").notNull().default("none"),
  followUpUserId: fk("follow_up_user_id").references(() => users.id),
  followUpDue: date("follow_up_due"),
  ...timestamps,
}, (t) => [
  uniqueIndex("feedback_token_uq").on(t.token),
  uniqueIndex("feedback_source_uq").on(t.businessId, t.source, t.sourceId),
  index("feedback_list_idx").on(t.businessId, t.submittedAt),
  index("feedback_follow_idx").on(t.businessId, t.followUp, t.followUpDue),
  check("feedback_rating_ck", sql`${t.rating} is null or ${t.rating} between 1 and 5`),
  check("feedback_source_ck", sql`${t.source} in ('repair', 'rental', 'used_device', 'sale')`),
  check("feedback_follow_ck", sql`${t.followUp} in ('none', 'open', 'closed')`),
]);

/** What staff did about a rating: opened, call, whatsapp, note, closed, reopened. */
export const feedbackFollowUps = pgTable("feedback_follow_ups", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  feedbackId: fk("feedback_id").notNull().references(() => feedback.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  note: text("note"),
  nextAt: date("next_at"),
  userId: fk("user_id").references(() => users.id),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("feedback_follow_ups_idx").on(t.feedbackId, t.at)]);

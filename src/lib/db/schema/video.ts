import { pgTable, text, boolean, integer, bigint, timestamp, index, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps } from "./_shared";
import { businesses } from "./tenant";
import { users } from "./auth";

// docs/30 §4 — Video evidence (optional module `video_evidence`): a recording of a device's state on a repair job, a
// used device (bought / sold) or a rental (hand over / return). Kept on YouTube (unlisted, the shop's own channel or
// the platform's), or in the file store when YouTube isn't connected.
export const VIDEO_ENTITIES = ["repair_job", "used_device", "rental"] as const;
export type VideoEntity = (typeof VIDEO_ENTITIES)[number];
export const VIDEO_STATUSES = ["uploading", "ready", "failed", "deleted"] as const;
export type VideoStatus = (typeof VIDEO_STATUSES)[number];

export const videoEvidence = pgTable("video_evidence", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  entity: text("entity").$type<VideoEntity>().notNull(),
  /** repair_jobs.id / product_serials.id / rental_orders.id */
  entityId: fk("entity_id").notNull(),
  /** intake, work, qc, delivery · buy, sell · handover, return · other */
  stage: text("stage").notNull(),
  title: text("title").notNull(),
  /** youtube (platform or own channel) | storage (file store) */
  provider: text("provider").$type<"youtube" | "storage">().notNull(),
  /** own | platform — whose YouTube channel (provider youtube) */
  channel: text("channel"),
  youtubeId: text("youtube_id"),
  storageKey: text("storage_key"),
  contentType: text("content_type"),
  sizeBytes: bigint("size_bytes", { mode: "number" }),
  durationSec: integer("duration_sec"),
  status: text("status").$type<VideoStatus>().notNull().default("uploading"),
  /** shown on the customer's tracking / rental / buy-slip page */
  showCustomer: boolean("show_customer").notNull().default(false),
  error: text("error"),
  recordedBy: fk("recorded_by").references(() => users.id),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  ...timestamps,
}, (t) => [
  index("video_evidence_entity_idx").on(t.businessId, t.entity, t.entityId),
  index("video_evidence_day_idx").on(t.businessId, t.recordedAt),
  check("video_evidence_entity_ck", sql`${t.entity} in ('repair_job', 'used_device', 'rental')`),
  check("video_evidence_status_ck", sql`${t.status} in ('uploading', 'ready', 'failed', 'deleted')`),
  check("video_evidence_provider_ck", sql`${t.provider} in ('youtube', 'storage')`),
]);

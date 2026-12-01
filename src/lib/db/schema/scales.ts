import { pgTable, text, boolean, integer, jsonb, index, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps, softDelete } from "./_shared";
import { businesses, locations } from "./tenant";
import { priceGroups } from "./master";
import type { ScaleDeviceSettings } from "@/lib/scales/types";

/**
 * docs/35 — Weighing scales (optional module `scales`). One row per label scale in a shop. How items reach it:
 *   file   — nobody connects: staff download the export file and import it in the scale's own software
 *   folder — the shop PC (desktop app / print agent) writes the file into a folder the scale's software reads
 *   tcp    — the shop PC sends the items straight to the scale over the network, as lines built from a template
 */
export const scaleDevices = pgTable("scale_devices", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").notNull().references(() => locations.id),
  name: text("name").notNull(),
  section: text("section"),                                  // Vegetables, Meat counter… (just a label)
  brand: text("brand"),
  model: text("model"),
  connection: text("connection").notNull().default("file").$type<"file" | "folder" | "tcp">(),
  ipAddress: text("ip_address"),
  port: integer("port"),
  folderPath: text("folder_path"),
  /** prices from this price group (else the item's selling price) */
  priceGroupId: fk("price_group_id").references(() => priceGroups.id),
  /** only these categories go to this scale (empty = every scale item) */
  categoryIds: jsonb("category_ids").notNull().default(sql`'[]'::jsonb`).$type<number[]>(),
  settings: jsonb("settings").notNull().default(sql`'{}'::jsonb`).$type<ScaleDeviceSettings>(),
  isActive: boolean("is_active").notNull().default(true),
  lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
  lastStatus: text("last_status"),                           // sent | failed | tested | test_failed
  lastError: text("last_error"),
  /** what the scale holds since the last good send: scale code → item fingerprint (lib/scales/items.ts) */
  sentSnapshot: jsonb("sent_snapshot").notNull().default(sql`'{}'::jsonb`).$type<Record<string, string>>(),
  ...timestamps,
  ...softDelete,
}, (t) => [index("scale_devices_business_idx").on(t.businessId, t.locationId)]);

/**
 * A send to a scale, collected by the shop PC like a print job (kept on the node that made it, like print_jobs).
 * `payload`: what the PC does — lines to send over TCP, or a file to write — already built on the server.
 */
export const scaleJobs = pgTable("scale_jobs", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").notNull().references(() => locations.id),
  scaleId: fk("scale_id").notNull().references(() => scaleDevices.id),
  kind: text("kind").notNull().$type<"send" | "test">(),
  mode: text("mode").notNull().default("all").$type<"all" | "changes">(),
  payload: jsonb("payload").notNull().$type<ScaleJobPayload>(),
  itemCount: integer("item_count").notNull().default(0),
  /** the fingerprints this send puts on the scale; written to scale_devices.sent_snapshot when it succeeds */
  snapshot: jsonb("snapshot").notNull().default(sql`'{}'::jsonb`).$type<Record<string, string>>(),
  status: text("status").notNull().default("queued"),        // queued | sent | done | failed | cancelled
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  reply: text("reply"),                                      // what the scale answered (hex / text), for the log
  createdBy: fk("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  doneAt: timestamp("done_at", { withTimezone: true }),
}, (t) => [
  index("scale_jobs_status_idx").on(t.businessId, t.status, t.id).where(sql`status in ('queued','sent','failed')`),
  index("scale_jobs_scale_idx").on(t.scaleId, t.id),
]);

export type ScaleJobPayload =
  | { connection: "tcp"; ip: string; port: number; frames: string[] /* base64 */; waitReply: boolean; replyTimeoutMs: number; delayMs: number }
  | { connection: "folder"; folder: string; fileName: string; data: string /* base64 */ };

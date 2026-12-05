import { pgTable, text, integer, bigint, real, index, uniqueIndex, timestamp } from "drizzle-orm/pg-core";
import { id, fk } from "./_shared";
import { businesses } from "./tenant";

/**
 * docs/18 §7h — the shop PC (hub) dashboard. Both tables live only on the shop PC's database (LOCAL_TABLES, never synced):
 * they describe that PC and the devices on its Wi-Fi, nothing the website or another PC needs.
 */

/** A counter PC, tablet, phone or TV that has opened this shop PC. */
export const hubDevices = pgTable("hub_devices", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  deviceKey: text("device_key").notNull(),                 // the device's public id (desktop app / Android app / browser cookie)
  secretHash: text("secret_hash").notNull(),               // sha256 of the secret it sends with the id
  name: text("name").notNull(),
  kind: text("kind").notNull().$type<"pc" | "tablet" | "browser">(),
  via: text("via").notNull().$type<"desktop" | "android" | "cookie">(),
  userAgent: text("user_agent"),
  appVersion: text("app_version"),
  ip: text("ip"),
  status: text("status").notNull().$type<"pending" | "active" | "off">(),
  offReason: text("off_reason"),
  offAt: timestamp("off_at", { withTimezone: true }),
  offBy: text("off_by"),                                   // the name of who turned it off (shown on the list)
  lastAuthUserId: text("last_auth_user_id"),               // who was signed in on its last request
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("hub_devices_key_uq").on(t.businessId, t.deviceKey),
  index("hub_devices_seen_idx").on(t.businessId, t.lastSeenAt),
]);

/** One sample a minute of how the shop PC is doing (kept 7 days). */
export const hubMetrics = pgTable("hub_metrics", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  cpuPct: real("cpu_pct").notNull(),
  memUsed: bigint("mem_used", { mode: "number" }).notNull(),
  memTotal: bigint("mem_total", { mode: "number" }).notNull(),
  diskFree: bigint("disk_free", { mode: "number" }),
  diskTotal: bigint("disk_total", { mode: "number" }),
  appRss: bigint("app_rss", { mode: "number" }).notNull(),
  dbBytes: bigint("db_bytes", { mode: "number" }),
  devicesOnline: integer("devices_online").notNull(),
}, (t) => [index("hub_metrics_at_idx").on(t.businessId, t.at)]);

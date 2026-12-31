import { pgTable, text, timestamp, index, uniqueIndex, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps } from "./_shared";
import { businesses } from "./tenant";
import { users } from "./auth";
import { contacts } from "./contacts";
import { documents } from "./documents";

// docs/41 §8, §10 — phones that ordered from a table's code, and phones that asked for messages. Website only
// (LOCAL_TABLES): a shop PC never sends to a phone.

/** A guest's phone at one shop: known by an id its browser made, from its first order on. */
export const guestDevices = pgTable("guest_devices", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  /** made by the phone, unguessable; also in documents.meta.online.deviceId */
  deviceKey: text("device_key").notNull(),
  /** the customer, when a phone number was given */
  contactId: fk("contact_id").references(() => contacts.id, { onDelete: "set null" }),
  name: text("name"),
  phone: text("phone"),
  platform: text("platform"),
  browser: text("browser"),
  lastOrderAt: timestamp("last_order_at", { withTimezone: true }).notNull().defaultNow(),
  ...timestamps,
}, (t) => [uniqueIndex("guest_devices_uq").on(t.businessId, t.deviceKey), index("guest_devices_recent_idx").on(t.businessId, t.lastOrderAt)]);

/** Where to send a message: a guest's phone, or a staff member's phone or computer. */
export const pushSubscriptions = pgTable("push_subscriptions", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  guestDeviceId: fk("guest_device_id").references(() => guestDevices.id, { onDelete: "cascade" }),
  userId: fk("user_id").references(() => users.id, { onDelete: "cascade" }),
  endpoint: text("endpoint").notNull(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  ...timestamps,
}, (t) => [uniqueIndex("push_subscriptions_uq").on(t.businessId, t.endpoint), index("push_subscriptions_guest_idx").on(t.guestDeviceId), index("push_subscriptions_user_idx").on(t.userId),
  check("push_subscriptions_one_owner", sql`(${t.guestDeviceId} is null) <> (${t.userId} is null)`)]);

/** What was already told about an order, so nobody hears it twice: `guest:accepted`, `staff:<subscription>`. Pruned after 3 days. */
export const orderPushes = pgTable("order_pushes", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  documentId: fk("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  what: text("what").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("order_pushes_uq").on(t.documentId, t.what), index("order_pushes_old_idx").on(t.createdAt)]);

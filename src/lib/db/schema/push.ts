import { pgTable, text, timestamp, index, uniqueIndex, check, integer, jsonb, boolean } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps } from "./_shared";
import { businesses } from "./tenant";
import { users } from "./auth";
import { contacts } from "./contacts";
import { documents } from "./documents";
import { repairStatusEvents } from "./shop-modules";
import type { Audience } from "@/lib/qr-menu/offers";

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
  /** agreed to offers: when, and the words they agreed to; stopped = never sent one again until they agree anew */
  offersAt: timestamp("offers_at", { withTimezone: true }),
  offersText: text("offers_text"),
  offersStoppedAt: timestamp("offers_stopped_at", { withTimezone: true }),
  /** at most one offer a day */
  lastOfferAt: timestamp("last_offer_at", { withTimezone: true }),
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
  /** what a staff member hears of on this device: new orders, their repair jobs. A guest's row doesn't use these. */
  orders: boolean("orders").notNull().default(true),
  repairs: boolean("repairs").notNull().default(false),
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

/** modules/repair.md §Phone alerts — which device was told of which change of a job (given to a technician, ready). Pruned after 3 days. */
export const repairPushes = pgTable("repair_pushes", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  eventId: fk("event_id").notNull().references(() => repairStatusEvents.id, { onDelete: "cascade" }),
  subscriptionId: fk("subscription_id").notNull().references(() => pushSubscriptions.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("repair_pushes_uq").on(t.eventId, t.subscriptionId), index("repair_pushes_sub_idx").on(t.subscriptionId), index("repair_pushes_old_idx").on(t.createdAt)]);

/** docs/41 §8 — an offer sent to the guests who agreed to get them. */
export const pushCampaigns = pgTable("push_campaigns", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  title: text("title").notNull(),
  body: text("body").notNull(),
  imageKey: text("image_key"),
  audience: jsonb("audience").$type<Audience>().notNull(),
  sendAt: timestamp("send_at", { withTimezone: true }).notNull(),
  /** waiting · sending · sent · cancelled · missed (the website was down when it was due) */
  status: text("status").notNull().default("waiting"),
  sent: integer("sent").notNull().default(0),
  failed: integer("failed").notNull().default(0),
  /** not sent: these had an offer that day */
  held: integer("held").notNull().default(0),
  opened: integer("opened").notNull().default(0),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  createdBy: fk("created_by").references(() => users.id, { onDelete: "set null" }),
  ...timestamps,
}, (t) => [index("push_campaigns_recent_idx").on(t.businessId, t.sendAt),
  check("push_campaigns_status", sql`${t.status} in ('waiting', 'sending', 'sent', 'cancelled', 'missed')`)]);

/** One offer to one phone: written before it is sent, so nobody gets it twice. Pruned after 60 days. */
export const offerSends = pgTable("offer_sends", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  campaignId: fk("campaign_id").notNull().references(() => pushCampaigns.id, { onDelete: "cascade" }),
  guestDeviceId: fk("guest_device_id").references(() => guestDevices.id, { onDelete: "set null" }),
  /** unguessable: the message carries it back when it is opened, or to stop offers */
  key: text("key").notNull(),
  /** sent · failed · gone · held */
  result: text("result"),
  openedAt: timestamp("opened_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("offer_sends_uq").on(t.campaignId, t.guestDeviceId), uniqueIndex("offer_sends_key_uq").on(t.key), index("offer_sends_guest_idx").on(t.guestDeviceId), index("offer_sends_old_idx").on(t.createdAt)]);

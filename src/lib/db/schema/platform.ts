import { pgTable, text, boolean, integer, jsonb, timestamp, numeric, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, money, timestamps } from "./_shared";
import { businesses } from "./tenant";
import { users } from "./auth";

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

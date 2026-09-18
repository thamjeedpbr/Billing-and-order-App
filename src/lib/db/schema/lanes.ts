import { pgTable, text, boolean, integer, numeric, jsonb, date, timestamp, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps, softDelete } from "./_shared";
import { businesses, locations } from "./tenant";
import { users } from "./auth";
import { contacts } from "./contacts";
import { priceGroups } from "./master";

// modules/lanes-field-sales.md — van sales / delivery / collection routes.
// A lane is a named round of customers (stops) worked by one or more reps; a trip is one execution of it on a date.
const notDeleted = sql`deleted_at is null`;

export const lanes = pgTable("lanes", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").references(() => locations.id),
  code: text("code"),
  name: text("name").notNull(),
  description: text("description"),
  status: text("status").notNull().default("active"),        // active | inactive
  color: text("color"),                                      // map pin / badge colour
  priceGroupId: fk("price_group_id").references(() => priceGroups.id),  // wholesale beat vs retail beat
  schedule: jsonb("schedule").$type<{ days?: number[]; everyNDays?: number }>(),
  createdBy: fk("created_by").references(() => users.id),
  ...timestamps,
  ...softDelete,
}, (t) => [
  uniqueIndex("lanes_code_uq").on(t.businessId, t.code).where(sql`deleted_at is null and code is not null`),
  index("lanes_business_status_idx").on(t.businessId, t.status),
]);

/** Which reps work a lane. `isDefault` = that rep's own default lane (at most one per user). */
export const laneReps = pgTable("lane_reps", {
  laneId: fk("lane_id").notNull().references(() => lanes.id, { onDelete: "cascade" }),
  userId: fk("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  isDefault: boolean("is_default").notNull().default(false),
}, (t) => [
  uniqueIndex("lane_reps_pk").on(t.laneId, t.userId),
  uniqueIndex("lane_reps_default_uq").on(t.userId).where(sql`is_default`),
  index("lane_reps_user_idx").on(t.userId),
]);

/** The customers on a lane, in visit order. A customer may be on several lanes — counted under both, by design. */
export const laneStops = pgTable("lane_stops", {
  id: id(),
  laneId: fk("lane_id").notNull().references(() => lanes.id, { onDelete: "cascade" }),
  contactId: fk("contact_id").notNull().references(() => contacts.id),
  sequence: integer("sequence").notNull().default(0),
  note: text("note"),
}, (t) => [
  uniqueIndex("lane_stops_uq").on(t.laneId, t.contactId),
  index("lane_stops_lane_seq_idx").on(t.laneId, t.sequence),
  index("lane_stops_contact_idx").on(t.contactId),
]);

/** One run of a lane by a rep on a date. `summary` freezes the totals at the moment the trip ended. */
export const trips = pgTable("trips", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  laneId: fk("lane_id").notNull().references(() => lanes.id),
  repUserId: fk("rep_user_id").notNull().references(() => users.id),
  tripDate: date("trip_date").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  status: text("status").notNull().default("in_progress"),   // in_progress | completed | cancelled
  vanLocationId: fk("van_location_id").references(() => locations.id),
  summary: jsonb("summary").$type<{ salesCount: number; salesTotal: string; collected: string; visited: number; skipped: number; byMethod: Array<{ method: string; amount: string }> }>(),
  notes: text("notes"),
  createdBy: fk("created_by").references(() => users.id),
  ...timestamps,
}, (t) => [
  index("trips_lane_date_idx").on(t.laneId, t.tripDate),
  index("trips_rep_idx").on(t.repUserId, t.tripDate),
  // One live trip per rep per lane: a second "Start" resumes the first instead of opening a rival run.
  uniqueIndex("trips_open_uq").on(t.laneId, t.repUserId).where(sql`status = 'in_progress'`),
]);

/** A stop as it stood on one trip: copied from the lane at start, then visited or skipped. */
export const tripStops = pgTable("trip_stops", {
  id: id(),
  tripId: fk("trip_id").notNull().references(() => trips.id, { onDelete: "cascade" }),
  contactId: fk("contact_id").notNull().references(() => contacts.id),
  sequence: integer("sequence").notNull().default(0),
  status: text("status").notNull().default("pending"),       // pending | visited | skipped
  skipReason: text("skip_reason"),
  arrivedAt: timestamp("arrived_at", { withTimezone: true }),
  leftAt: timestamp("left_at", { withTimezone: true }),
  latitude: numeric("latitude", { precision: 10, scale: 7 }),
  longitude: numeric("longitude", { precision: 10, scale: 7 }),
  note: text("note"),
}, (t) => [
  uniqueIndex("trip_stops_uq").on(t.tripId, t.contactId),
  index("trip_stops_trip_seq_idx").on(t.tripId, t.sequence),
]);

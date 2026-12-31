"use server";

import { revalidatePath } from "next/cache";
import { and, asc, desc, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action } from "@/lib/actions";
import { AppError } from "@/lib/errors";
import { can, assertServerSession, type Session } from "@/lib/auth/session";
import { balanceSql } from "./contact-insights";
import { matchTerm } from "./party-options";
import { logEvent } from "@/lib/db/log";
import { myAccountsWhere, payingBranch } from "@/lib/auth/locations";
import { withBranchAccounts } from "./branch-accounts";

/**
 * modules/lanes-field-sales.md — van sales / delivery / collection routes.
 *
 * A lane is a *round of customers*, not a bag of invoices. Every figure on a lane is therefore scoped by the
 * customers on it (`lane_stops`) rather than by `documents.lane_id` — whatever those shops bought and paid belongs to
 * the round, even when the bill was raised from the ordinary sales screen. `lane_id` / `trip_id` on documents and
 * payments answer a different question ("what was done on this trip") and are used by the trip summary only.
 */

const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());

// ==========================================
// VISIBILITY
// ==========================================

const assignedFilter = (session: Session) =>
  sql`exists (select 1 from lane_reps lr where lr.lane_id = ${s.lanes.id} and lr.user_id = ${session.user.id})`;

/** The lane, scoped to the business and to what this user may see. Throws rather than returning a half-visible row. */
async function laneFor(session: Session, laneId: number) {
  const db = await getDb();
  const [lane] = await db.select().from(s.lanes)
    .where(and(eq(s.lanes.id, laneId), eq(s.lanes.businessId, session.business!.id), isNull(s.lanes.deletedAt)));
  if (!lane) throw new AppError("Lane not found");
  if (can(session, "lanes.view_assigned_only")) {
    const [rep] = await db.select({ userId: s.laneReps.userId }).from(s.laneReps)
      .where(and(eq(s.laneReps.laneId, laneId), eq(s.laneReps.userId, session.user.id)));
    if (!rep) throw new AppError("You are not assigned to this lane");
  }
  return lane;
}

/** Same check, without loading the lane again — used by trips.ts. */
export async function assertLaneAccess(session: Session, laneId: number) {
  assertServerSession(session);
  return laneFor(session, laneId);
}

// ==========================================
// READS
// ==========================================

export type LaneRow = {
  id: number; code: string | null; name: string; status: string; color: string | null;
  description: string | null; locationName: string | null;
  stops: number; mapped: number; routeDue: string; reps: string[];
  openTripId: number | null; isDefault: boolean;
};

/**
 * The lanes list. `routeDue` is what the round's shops owe right now, all time — the one figure that does not move
 * with a date filter, and the same balance the customers list shows (`balanceSql`). Sales and collections are
 * windowed, so they live on the report rather than on a standing list.
 */
export async function listLanes(session: Session, opts: { search?: string; status?: string } = {}): Promise<LaneRow[]> {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const b = balanceSql("customer");
  const rows = await db.select({
    id: s.lanes.id, code: s.lanes.code, name: s.lanes.name, status: s.lanes.status, color: s.lanes.color,
    description: s.lanes.description,
    locationName: s.locations.name,
    stops: sql<number>`(select count(*)::int from lane_stops ls where ls.lane_id = ${s.lanes.id})`,
    mapped: sql<number>`(select count(*)::int from lane_stops ls join contact_addresses ca on ca.contact_id = ls.contact_id
                         where ls.lane_id = ${s.lanes.id} and ca.latitude is not null and ca.longitude is not null)`,
    routeDue: sql<string>`coalesce((select sum(x.bal) from (
        select (${b.balance}) as bal from lane_stops ls join contacts on contacts.id = ls.contact_id
        where ls.lane_id = ${s.lanes.id} and contacts.deleted_at is null) x where x.bal > 0), 0)::text`,
    reps: sql<string[]>`coalesce((select array_agg(u.first_name || coalesce(' ' || u.last_name, '') order by u.first_name)
                       from lane_reps lr join users u on u.id = lr.user_id where lr.lane_id = ${s.lanes.id}), '{}')`,
    openTripId: sql<number | null>`(select t.id from trips t where t.lane_id = ${s.lanes.id} and t.rep_user_id = ${session.user.id} and t.status = 'in_progress' limit 1)`,
    isDefault: sql<boolean>`exists (select 1 from lane_reps lr where lr.lane_id = ${s.lanes.id} and lr.user_id = ${session.user.id} and lr.is_default)`,
  })
    .from(s.lanes)
    .leftJoin(s.locations, eq(s.locations.id, s.lanes.locationId))
    .where(and(
      eq(s.lanes.businessId, bid), isNull(s.lanes.deletedAt),
      opts.status ? eq(s.lanes.status, opts.status) : undefined,
      opts.search ? sql`(${s.lanes.name} ilike ${"%" + opts.search + "%"} or ${s.lanes.code} ilike ${"%" + opts.search + "%"})` : undefined,
      can(session, "lanes.view_assigned_only") ? assignedFilter(session) : undefined,
    ))
    .orderBy(desc(s.lanes.id)); // newest first, like every list
  return rows as LaneRow[];
}

export type LaneStopRow = {
  contactId: number; name: string; mobile: string | null; sequence: number; note: string | null;
  address: string | null; latitude: string | null; longitude: string | null;
  due: string; creditLimit: string | null; lastVisitedAt: string | null; whatsappOptOut: boolean;
};

/** A lane with its ordered stops, each carrying the customer's live due and where they sit on the map. */
export async function getLane(session: Session, laneId: number) {
  assertServerSession(session);
  const lane = await laneFor(session, laneId);
  const db = await getDb();
  const b = balanceSql("customer");
  const stops = await db.select({
    contactId: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile,
    sequence: s.laneStops.sequence, note: s.laneStops.note,
    creditLimit: s.contacts.creditLimit, whatsappOptOut: s.contacts.whatsappOptOut,
    address: sql<string | null>`(select nullif(concat_ws(', ', ca.line_1, ca.city), '') from contact_addresses ca where ca.contact_id = ${s.contacts.id} order by ca.is_default_billing desc, ca.id limit 1)`,
    latitude: sql<string | null>`(select ca.latitude::text from contact_addresses ca where ca.contact_id = ${s.contacts.id} and ca.latitude is not null order by (ca.source = 'staff') desc, ca.is_default_billing desc, ca.id limit 1)`,
    longitude: sql<string | null>`(select ca.longitude::text from contact_addresses ca where ca.contact_id = ${s.contacts.id} and ca.latitude is not null order by (ca.source = 'staff') desc, ca.is_default_billing desc, ca.id limit 1)`,
    due: sql<string>`(${b.balance})::text`,
    lastVisitedAt: sql<string | null>`(select max(ts.arrived_at)::text from trip_stops ts join trips t on t.id = ts.trip_id
                                       where ts.contact_id = ${s.contacts.id} and ts.status = 'visited' and t.business_id = ${session.business!.id})`,
  })
    .from(s.laneStops)
    .innerJoin(s.contacts, eq(s.contacts.id, s.laneStops.contactId))
    .where(and(eq(s.laneStops.laneId, laneId), isNull(s.contacts.deletedAt)))
    .orderBy(asc(s.laneStops.sequence), asc(s.contacts.displayName));

  const reps = await db.select({ userId: s.users.id, name: sql<string>`${s.users.firstName} || coalesce(' ' || ${s.users.lastName}, '')`, isDefault: s.laneReps.isDefault })
    .from(s.laneReps).innerJoin(s.users, eq(s.users.id, s.laneReps.userId))
    .where(eq(s.laneReps.laneId, laneId)).orderBy(asc(s.users.firstName));

  const [openTrip] = await db.select({ id: s.trips.id, startedAt: s.trips.startedAt })
    .from(s.trips).where(and(eq(s.trips.laneId, laneId), eq(s.trips.repUserId, session.user.id), eq(s.trips.status, "in_progress")));

  return { lane, stops: stops as LaneStopRow[], reps, openTrip: openTrip ?? null };
}

/** Lanes this user may pick from (trip start, filters, the rep's default). */
export async function laneOptions(session: Session) {
  assertServerSession(session);
  const db = await getDb();
  return db.select({ id: s.lanes.id, name: s.lanes.name, code: s.lanes.code })
    .from(s.lanes)
    .where(and(eq(s.lanes.businessId, session.business!.id), isNull(s.lanes.deletedAt), eq(s.lanes.status, "active"),
      can(session, "lanes.view_assigned_only") ? assignedFilter(session) : undefined))
    .orderBy(asc(s.lanes.name));
}

/** Everyone who could be a rep, plus the customers a lane can be built from. */
export async function laneFormOptions(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [staff, locations, priceGroups] = await Promise.all([
    db.select({ id: s.users.id, name: sql<string>`${s.users.firstName} || coalesce(' ' || ${s.users.lastName}, '')` })
      .from(s.users).where(and(eq(s.users.businessId, bid), isNull(s.users.deletedAt), eq(s.users.isActive, true))).orderBy(asc(s.users.firstName)),
    db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt))),
    db.select({ id: s.priceGroups.id, name: s.priceGroups.name }).from(s.priceGroups).where(and(eq(s.priceGroups.businessId, bid), isNull(s.priceGroups.deletedAt))),
  ]);
  return { staff, locations, priceGroups, canAssignReps: can(session, "lanes.assign_reps"), canSetLocation: can(session, "lanes.set_stop_location") };
}

/** How money can be taken at a stop. Deliberately small: a rep needs Cash / UPI, not the whole payments settings screen. */
export async function laneCollectOptions(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [methods, accounts] = await Promise.all([
    db.select({ id: s.paymentMethods.id, name: s.paymentMethods.name, kind: s.paymentMethods.kind, defaultAccountId: s.paymentMethods.defaultAccountId, accountTypeId: s.paymentMethods.accountTypeId })
      .from(s.paymentMethods)
      .where(and(eq(s.paymentMethods.businessId, bid), isNull(s.paymentMethods.deletedAt), eq(s.paymentMethods.isActive, true), sql`${s.paymentMethods.kind} <> 'credit'`))
      .orderBy(asc(s.paymentMethods.sortOrder), asc(s.paymentMethods.name)),
    db.select({ id: s.paymentAccounts.id, name: s.paymentAccounts.name, accountTypeId: s.paymentAccounts.accountTypeId })
      .from(s.paymentAccounts)
      .where(and(eq(s.paymentAccounts.businessId, bid), myAccountsWhere(session), isNull(s.paymentAccounts.deletedAt), eq(s.paymentAccounts.isClosed, false)))
      .orderBy(asc(s.paymentAccounts.name)),
  ]);
  return withBranchAccounts(session, { methods, accounts }, payingBranch(session));
}

/** Customer search for the stop picker: name or mobile, with the due so a round can be built around who owes. */
export const findLaneCustomers = action({
  schema: z.object({ search: z.string().trim().default(""), exclude: z.array(z.coerce.number().int()).default([]) }),
  permission: "lanes.view",
  run: ({ search, exclude }, session) => searchLaneCustomers(session, search, exclude),
});

async function searchLaneCustomers(session: Session, search: string, exclude: number[] = []) {
  assertServerSession(session);
  const db = await getDb();
  const b = balanceSql("customer");
  return db.select({
    id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile,
    due: sql<string>`(${b.balance})::text`,
    latitude: sql<string | null>`(select ca.latitude::text from contact_addresses ca where ca.contact_id = contacts.id and ca.latitude is not null limit 1)`,
    longitude: sql<string | null>`(select ca.longitude::text from contact_addresses ca where ca.contact_id = contacts.id and ca.longitude is not null limit 1)`,
  })
    .from(s.contacts)
    .where(and(
      eq(s.contacts.businessId, session.business!.id), isNull(s.contacts.deletedAt), eq(s.contacts.isActive, true),
      sql`${s.contacts.kind} in ('customer', 'both')`, eq(s.contacts.isDefault, false),
      exclude.length ? notInArray(s.contacts.id, exclude) : undefined,
      // name, mobile (spaces or not, with or without the country code) or code; `%` and `_` literal (party-options matchTerm)
      matchTerm(search),
    ))
    .orderBy(asc(s.contacts.displayName)).limit(50);
}

// ==========================================
// WRITES
// ==========================================

const laneSchema = z.object({
  id: optInt,
  name: z.string().trim().min(1, "Lane name is required"),
  code: z.string().trim().max(50).nullable().default(null),
  description: z.string().trim().nullable().default(null),
  color: z.string().trim().max(30).nullable().default(null),
  status: z.enum(["active", "inactive"]).default("active"),
  locationId: optInt,
  priceGroupId: optInt,
  scheduleDays: z.array(z.coerce.number().int().min(0).max(6)).default([]),
  everyNDays: optInt,
  contactIds: z.array(z.coerce.number().int()).default([]),
  repUserIds: z.array(z.coerce.number().int()).default([]),
});

export const saveLane = action({
  schema: laneSchema,
  permission: "lanes.view",
  run: async (input, session) => {
    // One schema serves create and edit, so the narrower permission is checked here rather than in the wrapper.
    if (!can(session, input.id ? "lanes.edit" : "lanes.create")) throw new AppError(`You need permission: lanes.${input.id ? "edit" : "create"}`);
    const db = await getDb(); const bid = session.business!.id;
    if (input.id) await assertLaneAccess(session, input.id);

    return db.transaction(async (tx) => {
      // Ids arrive from the browser: a location, price group, rep or customer from another tenant is "unknown".
      if (input.locationId != null && !(await tx.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.id, input.locationId), eq(s.locations.businessId, bid))))[0]) throw new AppError("Unknown location", "locationId");
      if (input.priceGroupId != null && !(await tx.select({ id: s.priceGroups.id }).from(s.priceGroups).where(and(eq(s.priceGroups.id, input.priceGroupId), eq(s.priceGroups.businessId, bid))))[0]) throw new AppError("Unknown price group", "priceGroupId");

      const schedule = input.everyNDays ? { everyNDays: input.everyNDays } : input.scheduleDays.length ? { days: input.scheduleDays } : null;
      const values = {
        businessId: bid, name: input.name, code: input.code || null, description: input.description,
        color: input.color, status: input.status, locationId: input.locationId, priceGroupId: input.priceGroupId, schedule,
      };

      let laneId = input.id ?? 0;
      if (input.id) {
        await tx.update(s.lanes).set({ ...values, updatedAt: new Date() }).where(and(eq(s.lanes.id, input.id), eq(s.lanes.businessId, bid)));
      } else {
        const [row] = await tx.insert(s.lanes).values({ ...values, createdBy: session.user.id }).returning({ id: s.lanes.id });
        laneId = row!.id;
      }

      await setStopsTx(tx, bid, laneId, input.contactIds);
      // Assignment is a separate permission: without it the posted list is ignored rather than refused, so a rep
      // editing their own round's stops does not lose the reps on it.
      if (can(session, "lanes.assign_reps")) await setRepsTx(tx, bid, laneId, input.repUserIds);

      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "lane", entityId: laneId, action: input.id ? "updated" : "created", changes: { name: input.name, stops: input.contactIds.length, reps: input.repUserIds.length } });
      revalidatePath("/lanes"); revalidatePath(`/lanes/${laneId}`);
      return { id: laneId };
    });
  },
});

type Tx = Parameters<Parameters<Awaited<ReturnType<typeof getDb>>["transaction"]>[0]>[0];

/** Replace the lane's stops in the given order; `sequence` follows the array index. Customers are tenant-checked. */
async function setStopsTx(tx: Tx, businessId: number, laneId: number, contactIds: number[]) {
  const valid = contactIds.length
    ? await tx.select({ id: s.contacts.id }).from(s.contacts)
      .where(and(eq(s.contacts.businessId, businessId), isNull(s.contacts.deletedAt), inArray(s.contacts.id, contactIds), sql`${s.contacts.kind} in ('customer', 'both')`))
    : [];
  const allowed = new Set(valid.map((v) => v.id));
  const ordered = contactIds.filter((c) => allowed.has(c));

  await tx.delete(s.laneStops).where(and(eq(s.laneStops.laneId, laneId), ordered.length ? notInArray(s.laneStops.contactId, ordered) : undefined));
  for (const [i, contactId] of ordered.entries()) {
    await tx.insert(s.laneStops).values({ laneId, contactId, sequence: i })
      .onConflictDoUpdate({ target: [s.laneStops.laneId, s.laneStops.contactId], set: { sequence: i } });
  }
}

async function setRepsTx(tx: Tx, businessId: number, laneId: number, userIds: number[]) {
  const valid = userIds.length
    ? await tx.select({ id: s.users.id }).from(s.users).where(and(eq(s.users.businessId, businessId), isNull(s.users.deletedAt), inArray(s.users.id, userIds)))
    : [];
  const allowed = valid.map((v) => v.id);
  await tx.delete(s.laneReps).where(and(eq(s.laneReps.laneId, laneId), allowed.length ? notInArray(s.laneReps.userId, allowed) : undefined));
  for (const userId of allowed) await tx.insert(s.laneReps).values({ laneId, userId }).onConflictDoNothing();
}

/** Reorder alone — the lane page's drag/optimise, which must not touch the rest of the record. */
export const setStops = action({
  schema: z.object({ laneId: z.coerce.number().int(), contactIds: z.array(z.coerce.number().int()) }),
  permission: "lanes.edit",
  run: async ({ laneId, contactIds }, session) => {
    await assertLaneAccess(session, laneId);
    const db = await getDb();
    await db.transaction((tx) => setStopsTx(tx, session.business!.id, laneId, contactIds));
    revalidatePath(`/lanes/${laneId}`);
    return { count: contactIds.length };
  },
});

export const deleteLane = action({
  schema: z.object({ id: z.coerce.number().int() }),
  permission: "lanes.delete",
  run: async ({ id }, session) => {
    await assertLaneAccess(session, id);
    const db = await getDb();
    const [live] = await db.select({ id: s.trips.id }).from(s.trips).where(and(eq(s.trips.laneId, id), eq(s.trips.status, "in_progress")));
    if (live) throw new AppError("A trip is running on this lane — end it first");
    await db.update(s.lanes).set({ deletedAt: new Date() }).where(and(eq(s.lanes.id, id), eq(s.lanes.businessId, session.business!.id)));
    revalidatePath("/lanes");
    return { ok: true };
  },
});

/**
 * The rep's own default lane, stored on the assignment (you can only default a lane you are on). One per user;
 * choosing the current default clears it.
 */
export const setDefaultLane = action({
  schema: z.object({ laneId: z.coerce.number().int() }),
  permission: "lanes.view",
  run: async ({ laneId }, session) => {
    const db = await getDb();
    await assertLaneAccess(session, laneId);
    return db.transaction(async (tx) => {
      const [rep] = await tx.select({ isDefault: s.laneReps.isDefault }).from(s.laneReps)
        .where(and(eq(s.laneReps.laneId, laneId), eq(s.laneReps.userId, session.user.id)));
      if (!rep) throw new AppError("You can only default a lane you are assigned to");
      const makeDefault = !rep.isDefault;
      await tx.update(s.laneReps).set({ isDefault: false }).where(eq(s.laneReps.userId, session.user.id));
      if (makeDefault) await tx.update(s.laneReps).set({ isDefault: true }).where(and(eq(s.laneReps.laneId, laneId), eq(s.laneReps.userId, session.user.id)));
      revalidatePath("/lanes");
      return { defaultLaneId: makeDefault ? laneId : null };
    });
  },
});

/** This user's default lane id, or their only assigned lane when they have exactly one (computed, no flag needed). */
export async function defaultLaneId(session: Session): Promise<number | null> {
  assertServerSession(session);
  const db = await getDb();
  const rows = await db.select({ laneId: s.laneReps.laneId, isDefault: s.laneReps.isDefault })
    .from(s.laneReps).innerJoin(s.lanes, eq(s.lanes.id, s.laneReps.laneId))
    .where(and(eq(s.laneReps.userId, session.user.id), eq(s.lanes.businessId, session.business!.id), isNull(s.lanes.deletedAt), eq(s.lanes.status, "active")));
  return rows.find((r) => r.isDefault)?.laneId ?? (rows.length === 1 ? rows[0]!.laneId : null);
}

/**
 * Where a stop sits on the map. Saved on the customer's address, so the pin is shared with every other screen —
 * a lane does not own its customers' locations.
 */
export const setStopLocation = action({
  schema: z.object({ contactId: z.coerce.number().int(), latitude: z.coerce.number().min(-90).max(90).nullable(), longitude: z.coerce.number().min(-180).max(180).nullable() }),
  permission: "lanes.set_stop_location",
  run: async ({ contactId, latitude, longitude }, session) => {
    // A pin is only meaningful as a pair: save both or clear both.
    if ((latitude == null) !== (longitude == null)) throw new AppError("Give both a latitude and a longitude, or clear the location");
    const db = await getDb();
    const [c] = await db.select({ id: s.contacts.id }).from(s.contacts).where(and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, session.business!.id)));
    if (!c) throw new AppError("Customer not found");
    const [addr] = await db.select({ id: s.contactAddresses.id }).from(s.contactAddresses)
      .where(eq(s.contactAddresses.contactId, contactId))
      // The staff's own billing row first — the one the customer form edits — so both screens move the same pin.
      .orderBy(sql`(source = 'staff') desc`, sql`is_default_billing desc`, asc(s.contactAddresses.id));
    const lat = latitude == null ? null : String(latitude);
    const lng = longitude == null ? null : String(longitude);
    if (addr) await db.update(s.contactAddresses).set({ latitude: lat, longitude: lng }).where(eq(s.contactAddresses.id, addr.id));
    else await db.insert(s.contactAddresses).values({ contactId, label: "Billing", latitude: lat, longitude: lng, isDefaultBilling: true });
    revalidatePath(`/contacts/${contactId}`);
    return { contactId, latitude: lat, longitude: lng };
  },
});

/**
 * Customers near a point — the rep's "who else is on this street" while standing on a round. Haversine in SQL over
 * every customer with a saved pin, whether or not they are on a lane (Quikpair `/lanes/nearby-customers`).
 */
export const nearbyCustomers = action({
  schema: z.object({
    latitude: z.coerce.number().min(-90).max(90), longitude: z.coerce.number().min(-180).max(180),
    radiusM: z.coerce.number().min(1).max(50000).default(500), limit: z.coerce.number().int().min(1).max(50).default(10),
    excludeLaneId: optInt,
  }),
  permission: "lanes.view",
  run: async ({ latitude, longitude, radiusM, limit, excludeLaneId }, session) => {
    const db = await getDb();
    const b = balanceSql("customer");
    // Haversine in metres (Earth radius 6371 km). `least/greatest` keep acos inside its domain when a pin sits
    // exactly on the reader's own position and floating point overshoots 1.
    const distance = sql`(6371000 * acos(least(1, greatest(-1,
      cos(radians(${latitude})) * cos(radians(ca.latitude)) * cos(radians(ca.longitude) - radians(${longitude}))
      + sin(radians(${latitude})) * sin(radians(ca.latitude))))))`;
    const rows = await db.execute<{ id: number; name: string; mobile: string | null; latitude: string; longitude: string; distance_m: number; due: string; on_lane: boolean }>(sql`
      select contacts.id, contacts.display_name as name, contacts.mobile,
        ca.latitude::text as latitude, ca.longitude::text as longitude,
        round(${distance})::int as distance_m,
        (${b.balance})::text as due,
        exists (select 1 from lane_stops ls where ls.contact_id = contacts.id) as on_lane
      from contacts
      join lateral (
        select a.latitude, a.longitude from contact_addresses a
        where a.contact_id = contacts.id and a.latitude is not null and a.longitude is not null
        order by a.is_default_billing desc, a.id limit 1) ca on true
      where contacts.business_id = ${session.business!.id} and contacts.deleted_at is null and contacts.is_active
        and contacts.kind in ('customer', 'both') and not contacts.is_default
        and ${distance} <= ${radiusM}
        ${excludeLaneId ? sql`and not exists (select 1 from lane_stops ls where ls.contact_id = contacts.id and ls.lane_id = ${excludeLaneId})` : sql``}
      order by distance_m
      limit ${limit}`);
    return rows.map((r) => ({
      id: Number(r.id), name: r.name, mobile: r.mobile, latitude: r.latitude, longitude: r.longitude,
      distanceM: Number(r.distance_m), due: r.due, onLane: r.on_lane,
    }));
  },
});

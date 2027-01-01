"use server";

import { revalidatePath } from "next/cache";
import Decimal from "decimal.js";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action } from "@/lib/actions";
import { AppError } from "@/lib/errors";
import { can, assertServerSession, type Session } from "@/lib/auth/session";
import { balanceSql } from "./contact-insights";
import { assertLaneAccess } from "./lanes";
import { settleContactTx } from "./settle-post";
import { logEvent } from "@/lib/db/log";
import { moneyAmount } from "@/lib/money-input";
import { payLinesOf, splitField } from "@/lib/payments/split";

/**
 * modules/lanes-field-sales.md §Trip execution — one run of a lane by a rep on a date.
 *
 * A trip is a *record of the round*, not a second source of truth for money: sales and payments stay where they
 * always were, and simply carry `lane_id` / `trip_id` so the day sheet can say what happened on this run. The lane
 * report still reads the lane's customers (see lane-report.ts), which is why a bill raised at the office still counts
 * for the round.
 */

const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());
const optNum = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().nullable());

/** The trip, scoped to the business, and only if this user may see it (`trip.view_all`, else their own runs). */
async function tripFor(session: Session, tripId: number) {
  const db = await getDb();
  const [trip] = await db.select().from(s.trips)
    .where(and(eq(s.trips.id, tripId), eq(s.trips.businessId, session.business!.id)));
  if (!trip) throw new AppError("Trip not found");
  if (trip.repUserId !== session.user.id && !can(session, "lanes.trip.view_all")) throw new AppError("That is someone else's trip");
  return trip;
}

/** Only the rep on the run may change it — a supervisor can watch a trip but does not tick off its stops. */
function assertOwnTrip(session: Session, trip: typeof s.trips.$inferSelect) {
  if (trip.repUserId !== session.user.id) throw new AppError("Only the rep on this trip can update it");
  if (trip.status !== "in_progress") throw new AppError("This trip has already ended");
}

// ==========================================
// START / END
// ==========================================

/**
 * Start a run of a lane, copying its stops in order. Starting again while a run is open just returns it: the unique
 * index means a double tap on a phone cannot open two rival trips for the same rep and lane.
 */
export const startTrip = action({
  schema: z.object({ laneId: z.coerce.number().int(), vanLocationId: optInt, notes: z.string().trim().nullable().default(null) }),
  permission: "lanes.trip.start",
  run: async ({ laneId, vanLocationId, notes }, session) => {
    await assertLaneAccess(session, laneId);
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const [open] = await tx.select({ id: s.trips.id }).from(s.trips)
        .where(and(eq(s.trips.laneId, laneId), eq(s.trips.repUserId, session.user.id), eq(s.trips.status, "in_progress")));
      if (open) return { id: open.id, resumed: true };

      if (vanLocationId != null && !(await tx.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.id, vanLocationId), eq(s.locations.businessId, bid))))[0]) throw new AppError("Unknown location", "vanLocationId");

      const now = new Date();
      const tripDate = new Intl.DateTimeFormat("en-CA", { timeZone: session.business!.timeZone ?? "Asia/Kolkata" }).format(now);
      const [trip] = await tx.insert(s.trips).values({
        businessId: bid, laneId, repUserId: session.user.id, tripDate, startedAt: now,
        status: "in_progress", vanLocationId, notes, createdBy: session.user.id,
      }).returning({ id: s.trips.id });

      // The stops are copied, not referenced: editing the lane tomorrow must not rewrite what was walked today.
      const stops = await tx.select({ contactId: s.laneStops.contactId, sequence: s.laneStops.sequence })
        .from(s.laneStops).innerJoin(s.contacts, eq(s.contacts.id, s.laneStops.contactId))
        .where(and(eq(s.laneStops.laneId, laneId), isNull(s.contacts.deletedAt), eq(s.contacts.isActive, true)))
        .orderBy(asc(s.laneStops.sequence));
      if (!stops.length) throw new AppError("This lane has no stops yet — add customers to it first");
      for (const [i, st] of stops.entries()) await tx.insert(s.tripStops).values({ tripId: trip!.id, contactId: st.contactId, sequence: i });

      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "trip", entityId: trip!.id, action: "created", changes: { laneId, stops: stops.length } });
      revalidatePath("/lanes"); revalidatePath(`/lanes/${laneId}`); revalidatePath("/lanes/trips");
      return { id: trip!.id, resumed: false };
    });
  },
});

/**
 * End the run and freeze its totals. The summary is what the rep hands over: sold, collected split by method, and how
 * many stops were walked — read once, here, so a later edit to a bill cannot quietly rewrite yesterday's day sheet.
 */
export const endTrip = action({
  schema: z.object({ tripId: z.coerce.number().int(), notes: z.string().trim().nullable().default(null) }),
  permission: "lanes.trip.end",
  run: async ({ tripId, notes }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const [trip] = await tx.select().from(s.trips).where(and(eq(s.trips.id, tripId), eq(s.trips.businessId, bid))).for("update");
      if (!trip) throw new AppError("Trip not found");
      assertOwnTrip(session, trip);

      const summary = await tripFigures(tx, tripId);
      const now = new Date();
      await tx.update(s.trips).set({ status: "completed", endedAt: now, summary, notes: notes ?? trip.notes, updatedAt: now })
        .where(and(eq(s.trips.id, tripId), eq(s.trips.status, "in_progress")));
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "trip", entityId: tripId, action: "completed", changes: summary });
      revalidatePath("/lanes"); revalidatePath(`/lanes/trips/${tripId}`); revalidatePath("/lanes/trips");
      return summary;
    });
  },
});

export const cancelTrip = action({
  schema: z.object({ tripId: z.coerce.number().int(), reason: z.string().trim().nullable().default(null) }),
  permission: "lanes.trip.cancel",
  run: async ({ tripId, reason }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    const [trip] = await db.select().from(s.trips).where(and(eq(s.trips.id, tripId), eq(s.trips.businessId, bid)));
    if (!trip) throw new AppError("Trip not found");
    if (trip.status !== "in_progress") throw new AppError("Only a running trip can be cancelled");
    // The sales and payments made on the round stay — cancelling the trip abandons the *round*, not the trade.
    await db.update(s.trips).set({ status: "cancelled", endedAt: new Date(), notes: reason ?? trip.notes }).where(eq(s.trips.id, tripId));
    revalidatePath("/lanes/trips"); revalidatePath(`/lanes/trips/${tripId}`);
    return { ok: true };
  },
});

type Tx = Parameters<Parameters<Awaited<ReturnType<typeof getDb>>["transaction"]>[0]>[0];

/** What this run actually did — by `trip_id`, because the question is "on this trip", not "on this round". */
async function tripFigures(tx: Tx, tripId: number) {
  const [r] = await tx.execute<{ sales_count: number; sales_total: string; collected: string; visited: number; skipped: number }>(sql`
    select
      (select count(*)::int from documents d where d.trip_id = ${tripId} and d.type = 'sale' and d.status = 'final') as sales_count,
      (select coalesce(sum(d.grand_total), 0) from documents d where d.trip_id = ${tripId} and d.type = 'sale' and d.status = 'final')::text as sales_total,
      (select coalesce(sum(p.amount), 0) from payments p where p.trip_id = ${tripId} and p.deleted_at is null and p.direction = 'in' and not p.is_refund)::text as collected,
      (select count(*)::int from trip_stops ts where ts.trip_id = ${tripId} and ts.status = 'visited') as visited,
      (select count(*)::int from trip_stops ts where ts.trip_id = ${tripId} and ts.status = 'skipped') as skipped`);
  const byMethod = await tx.execute<{ method: string; amount: string }>(sql`
    select coalesce(pm.name, 'Other') as method, sum(p.amount)::text as amount
    from payments p left join payment_methods pm on pm.id = p.payment_method_id
    where p.trip_id = ${tripId} and p.deleted_at is null and p.direction = 'in' and not p.is_refund
    group by 1 order by 2 desc`);
  return {
    salesCount: Number(r?.sales_count ?? 0), salesTotal: Number(r?.sales_total ?? 0).toFixed(2),
    collected: Number(r?.collected ?? 0).toFixed(2), visited: Number(r?.visited ?? 0), skipped: Number(r?.skipped ?? 0),
    byMethod: byMethod.map((m) => ({ method: m.method, amount: Number(m.amount).toFixed(2) })),
  };
}

// ==========================================
// STOPS
// ==========================================

/**
 * Mark a stop visited or skipped. The GPS point and time are stamped here rather than inferred from a sale, so a
 * stop that was called on and bought nothing still shows as worked.
 */
export const markStop = action({
  schema: z.object({
    tripStopId: z.coerce.number().int(),
    status: z.enum(["pending", "visited", "skipped"]),
    skipReason: z.string().trim().nullable().default(null),
    note: z.string().trim().nullable().default(null),
    latitude: optNum, longitude: optNum,
  }),
  permission: "lanes.trip.start",
  run: async (input, session) => {
    const db = await getDb();
    return db.transaction(async (tx) => {
      const [row] = await tx.select({ stop: s.tripStops, trip: s.trips })
        .from(s.tripStops).innerJoin(s.trips, eq(s.trips.id, s.tripStops.tripId))
        .where(and(eq(s.tripStops.id, input.tripStopId), eq(s.trips.businessId, session.business!.id)));
      if (!row) throw new AppError("Stop not found");
      assertOwnTrip(session, row.trip);
      if (input.status === "skipped" && !input.skipReason) throw new AppError("Say why the stop was skipped", "skipReason");

      const now = new Date();
      await tx.update(s.tripStops).set({
        status: input.status,
        skipReason: input.status === "skipped" ? input.skipReason : null,
        note: input.note ?? row.stop.note,
        // The first arrival is kept: a rep who re-opens a stop to add a second sale has not arrived twice.
        arrivedAt: input.status === "pending" ? null : row.stop.arrivedAt ?? now,
        leftAt: input.status === "pending" ? null : now,
        latitude: input.latitude == null ? row.stop.latitude : String(input.latitude),
        longitude: input.longitude == null ? row.stop.longitude : String(input.longitude),
      }).where(eq(s.tripStops.id, input.tripStopId));

      revalidatePath(`/lanes/trips/${row.trip.id}`);
      return { ok: true };
    });
  },
});

/**
 * Collect at a stop: the same money movement as "Receive payment" at the counter (oldest-first allocation, excess
 * kept as advance), stamped with the lane and trip, and the stop marked visited in the same transaction — so a rep
 * who takes cash never has to remember to tick the stop off as well.
 */
export const collectAtStop = action({
  schema: z.object({
    tripStopId: z.coerce.number().int(),
    amount: moneyAmount("Amount must be more than 0"),
    paymentMethodId: z.coerce.number().int(),
    accountId: optInt,
    /** Multi-pay: several methods adding up to `amount`, in place of the one above */
    split: splitField,
    referenceNo: z.string().trim().nullable().default(null),
    note: z.string().trim().nullable().default(null),
    latitude: optNum, longitude: optNum,
  }),
  permission: "payment.pay_contact_due",
  run: async (input, session) => {
    const db = await getDb();
    return db.transaction(async (tx) => {
      const [row] = await tx.select({ stop: s.tripStops, trip: s.trips })
        .from(s.tripStops).innerJoin(s.trips, eq(s.trips.id, s.tripStops.tripId))
        .where(and(eq(s.tripStops.id, input.tripStopId), eq(s.trips.businessId, session.business!.id)));
      if (!row) throw new AppError("Stop not found");
      assertOwnTrip(session, row.trip);

      let unallocated = new Decimal(0);
      for (const p of payLinesOf(input.split, input.amount, { paymentMethodId: input.paymentMethodId, accountId: input.accountId ?? null, referenceNo: input.referenceNo })) {
        const r = await settleContactTx(tx, session, {
          ...p, contactId: row.stop.contactId, direction: "in",
          paidAt: new Date().toISOString(), note: input.note, allocations: null, applyTo: null,
        }, { laneId: row.trip.laneId, tripId: row.trip.id });
        unallocated = unallocated.plus(r.unallocated);
      }

      const now = new Date();
      await tx.update(s.tripStops).set({
        status: "visited", arrivedAt: row.stop.arrivedAt ?? now, leftAt: now,
        latitude: input.latitude == null ? row.stop.latitude : String(input.latitude),
        longitude: input.longitude == null ? row.stop.longitude : String(input.longitude),
      }).where(eq(s.tripStops.id, input.tripStopId));

      revalidatePath(`/lanes/trips/${row.trip.id}`); revalidatePath(`/contacts/${row.stop.contactId}`); revalidatePath("/sales");
      return { unallocated: unallocated.toFixed(2) };
    });
  },
});

// ==========================================
// READS
// ==========================================

export type TripStopRow = {
  id: number; contactId: number; name: string; mobile: string | null; sequence: number;
  status: string; skipReason: string | null; note: string | null; arrivedAt: string | null;
  address: string | null; latitude: string | null; longitude: string | null;
  due: string; soldHere: string; collectedHere: string;
  creditLimit: string | null; whatsappOptOut: boolean;
};

/** A trip with its stops: each carries the customer's live due plus what this run itself sold and took there. */
export async function getTrip(session: Session, tripId: number) {
  assertServerSession(session);
  const trip = await tripFor(session, tripId);
  const db = await getDb();
  const b = balanceSql("customer");

  const [lane] = await db.select({ id: s.lanes.id, name: s.lanes.name, code: s.lanes.code, priceGroupId: s.lanes.priceGroupId }).from(s.lanes).where(eq(s.lanes.id, trip.laneId));
  const [rep] = await db.select({ name: sql<string>`${s.users.firstName} || coalesce(' ' || ${s.users.lastName}, '')` }).from(s.users).where(eq(s.users.id, trip.repUserId));

  const stops = await db.select({
    id: s.tripStops.id, contactId: s.tripStops.contactId, sequence: s.tripStops.sequence,
    status: s.tripStops.status, skipReason: s.tripStops.skipReason, note: s.tripStops.note,
    arrivedAt: sql<string | null>`${s.tripStops.arrivedAt}::text`,
    name: s.contacts.displayName, mobile: s.contacts.mobile,
    creditLimit: s.contacts.creditLimit, whatsappOptOut: s.contacts.whatsappOptOut,
    address: sql<string | null>`(select nullif(concat_ws(', ', ca.line_1, ca.city), '') from contact_addresses ca where ca.contact_id = ${s.contacts.id} order by ca.is_default_billing desc, ca.id limit 1)`,
    latitude: sql<string | null>`(select ca.latitude::text from contact_addresses ca where ca.contact_id = ${s.contacts.id} and ca.latitude is not null order by (ca.source = 'staff') desc, ca.is_default_billing desc, ca.id limit 1)`,
    longitude: sql<string | null>`(select ca.longitude::text from contact_addresses ca where ca.contact_id = ${s.contacts.id} and ca.latitude is not null order by (ca.source = 'staff') desc, ca.is_default_billing desc, ca.id limit 1)`,
    due: sql<string>`(${b.balance})::text`,
    soldHere: sql<string>`coalesce((select sum(d.grand_total) from documents d where d.trip_id = ${tripId} and d.contact_id = ${s.contacts.id} and d.type = 'sale' and d.status = 'final'), 0)::text`,
    collectedHere: sql<string>`coalesce((select sum(p.amount) from payments p where p.trip_id = ${tripId} and p.contact_id = ${s.contacts.id} and p.deleted_at is null and p.direction = 'in' and not p.is_refund), 0)::text`,
  })
    .from(s.tripStops)
    .innerJoin(s.contacts, eq(s.contacts.id, s.tripStops.contactId))
    .where(eq(s.tripStops.tripId, tripId))
    .orderBy(asc(s.tripStops.sequence));

  // A finished trip shows the totals it froze; a live one is counted now.
  const figures = trip.summary ?? await db.transaction((tx) => tripFigures(tx, tripId));

  return {
    trip, lane: lane ?? null, repName: rep?.name ?? "—",
    stops: stops as TripStopRow[], figures,
    isMine: trip.repUserId === session.user.id && trip.status === "in_progress",
  };
}

/** The trips list: mine, or everyone's with `trip.view_all`. */
export async function listTrips(session: Session, opts: { laneId?: number | null; status?: string; from?: string; to?: string; page?: number; pageSize?: number } = {}) {
  assertServerSession(session);
  const db = await getDb();
  const all = can(session, "lanes.trip.view_all");
  const page = Math.max(1, opts.page ?? 1), pageSize = opts.pageSize ?? 30;
  const where = and(
    eq(s.trips.businessId, session.business!.id),
    all ? undefined : eq(s.trips.repUserId, session.user.id),
    opts.laneId ? eq(s.trips.laneId, opts.laneId) : undefined,
    opts.status ? eq(s.trips.status, opts.status) : undefined,
    opts.from ? sql`${s.trips.tripDate} >= ${opts.from}::date` : undefined,
    opts.to ? sql`${s.trips.tripDate} <= ${opts.to}::date` : undefined,
  );
  const [rows, cnt] = await Promise.all([db.select({
    id: s.trips.id, tripDate: s.trips.tripDate, status: s.trips.status,
    startedAt: sql<string | null>`${s.trips.startedAt}::text`, endedAt: sql<string | null>`${s.trips.endedAt}::text`,
    laneId: s.trips.laneId, laneName: s.lanes.name, laneCode: s.lanes.code,
    repName: sql<string>`${s.users.firstName} || coalesce(' ' || ${s.users.lastName}, '')`,
    stops: sql<number>`(select count(*)::int from trip_stops ts where ts.trip_id = ${s.trips.id})`,
    visited: sql<number>`(select count(*)::int from trip_stops ts where ts.trip_id = ${s.trips.id} and ts.status = 'visited')`,
    skipped: sql<number>`(select count(*)::int from trip_stops ts where ts.trip_id = ${s.trips.id} and ts.status = 'skipped')`,
    // A live trip has no frozen summary yet, so its money is counted on the fly.
    collected: sql<string>`coalesce(${s.trips.summary}->>'collected', (select coalesce(sum(p.amount), 0)::text from payments p where p.trip_id = ${s.trips.id} and p.deleted_at is null and p.direction = 'in' and not p.is_refund))`,
    salesTotal: sql<string>`coalesce(${s.trips.summary}->>'salesTotal', (select coalesce(sum(d.grand_total), 0)::text from documents d where d.trip_id = ${s.trips.id} and d.type = 'sale' and d.status = 'final'))`,
  })
    .from(s.trips)
    .innerJoin(s.lanes, eq(s.lanes.id, s.trips.laneId))
    .innerJoin(s.users, eq(s.users.id, s.trips.repUserId))
    .where(where)
    .orderBy(desc(s.trips.tripDate), desc(s.trips.id))
    .limit(pageSize).offset((page - 1) * pageSize),
  db.select({ n: sql<number>`count(*)` }).from(s.trips).where(where)]);
  return { rows, total: Number(cnt[0]?.n ?? 0), page, pageSize };
}

import "server-only";
import { sql, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import { AppError } from "@/lib/errors";
import type { Tx } from "./stock";

/**
 * Rental availability (modules/rental.md §Availability). No database exclusion constraint (decided): every booking is
 * checked inside the caller's transaction after locking the serial row (unit-tracked) or the fleet stock_levels rows
 * (bulk), so two confirms of the same unit queue up and the second sees the first one's booking.
 * A booking still `out` past its end keeps blocking until it is returned: its upper bound is greatest(end_at, now()).
 */

/** Bookings that hold stock over [start, end): held, or out (an overdue one runs to now). */
export function overlapping(start: Date, end: Date, excludeRentalId?: number | null): SQL {
  return sql`b.status in ('held', 'out') and b.start_at < ${end.toISOString()}::timestamptz
    and (case when b.status = 'out' then greatest(b.end_at, now()) else b.end_at end) > ${start.toISOString()}::timestamptz
    ${excludeRentalId ? sql`and b.rental_id <> ${excludeRentalId}` : sql``}`;
}

/** An open maintenance hold on unit `serialCol` overlapping [start, end) (an open-ended hold runs for ever). */
export function heldFor(serialCol: SQL, start: Date, end: Date): SQL {
  return sql`exists (select 1 from serial_holds h where h.serial_id = ${serialCol} and h.released_at is null
    and h.start_at < ${end.toISOString()}::timestamptz and coalesce(h.end_at, 'infinity'::timestamptz) > ${start.toISOString()}::timestamptz)`;
}

export const UNIT_BLOCKED = ["damaged", "lost", "under_maintenance", "sold", "scrapped", "void", "in_repair", "returned", "in_transit"];

/**
 * Lock one unit and refuse it unless it is free for [start, end): this item, at the fleet location, not damaged / lost
 * / in maintenance, and no held / out booking of another rental overlapping.
 */
export async function assertUnitFree(tx: Tx, o: { businessId: number; serialId: number; productId: number; locationId: number; start: Date; end: Date; excludeRentalId?: number | null }) {
  const [u] = await tx.execute<{ id: number; serial_number: string; status: string; location_id: number | null; product_id: number }>(sql`
    select id::int, serial_number, status, location_id::int, product_id::int from product_serials
     where id = ${o.serialId} and business_id = ${o.businessId} for update`);
  if (!u || Number(u.product_id) !== o.productId) throw new AppError("Unknown unit for this item", "serialId");
  // a unit out on rent now can still be booked for later dates (the overlap check below decides); damaged / lost / in
  // maintenance / sold … never
  if (u.status !== "in_stock" && u.status !== "rented") throw new AppError(`${u.serial_number} is ${u.status.replace(/_/g, " ")} — it cannot be rented`, "serialId");
  if (Number(u.location_id) !== o.locationId) throw new AppError(`${u.serial_number} is not at the rental fleet location`, "serialId");
  const [hit] = await tx.execute<{ rent_no: string; end_at: string; status: string }>(sql`
    select r.rent_no, b.end_at::text, b.status from rental_bookings b join rental_orders r on r.id = b.rental_id
     where b.business_id = ${o.businessId} and b.serial_id = ${o.serialId} and ${overlapping(o.start, o.end, o.excludeRentalId)}
     order by b.start_at limit 1`);
  if (hit) throw new AppError(`${u.serial_number} is booked on ${hit.rent_no}${hit.status === "out" && new Date(hit.end_at) < new Date() ? " (overdue, not back yet)" : ""} — pick another unit or other dates`, "serialId");
  const [hold] = await tx.execute<{ reason: string | null }>(sql`select h.reason from serial_holds h where h.business_id = ${o.businessId} and h.serial_id = ${o.serialId} and h.released_at is null
     and h.start_at < ${o.end.toISOString()}::timestamptz and coalesce(h.end_at, 'infinity'::timestamptz) > ${o.start.toISOString()}::timestamptz limit 1`);
  if (hold) throw new AppError(`${u.serial_number} is on a maintenance hold for those dates${hold.reason ? ` (${hold.reason})` : ""} — pick another unit or other dates`, "serialId");
  return u.serial_number;
}

/** Bulk: qty at the fleet location − Σ qty of overlapping held / out bookings. `lock` takes the stock_levels rows. */
export async function bulkFree(tx: Tx, o: { businessId: number; productId: number; locationId: number; start: Date; end: Date; excludeRentalId?: number | null; lock?: boolean }) {
  const lvl = await tx.execute<{ q: string }>(sql`
    select sl.qty_on_hand::text as q from stock_levels sl join products p on p.id = sl.product_id
     where sl.product_id = ${o.productId} and sl.location_id = ${o.locationId} and p.business_id = ${o.businessId}
     ${o.lock ? sql`for update of sl` : sql``}`);
  const total = lvl.reduce((a, r) => a.plus(r.q), new Decimal(0));
  const [b] = await tx.execute<{ q: string }>(sql`
    select coalesce(sum(b.qty), 0)::text as q from rental_bookings b
     where b.business_id = ${o.businessId} and b.product_id = ${o.productId} and b.serial_id is null and ${overlapping(o.start, o.end, o.excludeRentalId)}`);
  const booked = new Decimal(b?.q ?? 0);
  return { total: Decimal.max(total, 0), booked, free: Decimal.max(total.minus(booked), 0) };
}

export async function assertBulkFree(tx: Tx, o: { businessId: number; productId: number; locationId: number; start: Date; end: Date; qty: Decimal.Value; name: string; excludeRentalId?: number | null }) {
  const f = await bulkFree(tx, { ...o, lock: true });
  if (f.free.lt(o.qty)) throw new AppError(`${o.name}: only ${f.free.toString()} free for those dates (${f.total.toString()} in the fleet, ${f.booked.toString()} booked)`, "qty");
}

/** The first free unit of an item at the fleet location for [start, end) (Confirm picks one when none was chosen). */
export async function pickFreeUnit(tx: Tx, o: { businessId: number; productId: number; locationId: number; start: Date; end: Date; skip: number[]; excludeRentalId?: number | null }) {
  const [u] = await tx.execute<{ id: number }>(sql`
    select ps.id::int from product_serials ps
     where ps.business_id = ${o.businessId} and ps.product_id = ${o.productId} and ps.location_id = ${o.locationId} and ps.status in ('in_stock', 'rented')
       ${o.skip.length ? sql`and ps.id not in ${o.skip}` : sql``}
       and not exists (select 1 from rental_bookings b where b.business_id = ${o.businessId} and b.serial_id = ps.id and ${overlapping(o.start, o.end, o.excludeRentalId)})
       and not ${heldFor(sql`ps.id`, o.start, o.end)}
     order by ps.serial_number limit 1`);
  return u ? Number(u.id) : null;
}

/** Free units (real serial numbers) of these items for a range — the availability panel; no locks. */
export async function freeUnits(tx: Tx, o: { businessId: number; productIds: number[]; locationId: number; start: Date; end: Date; excludeRentalId?: number | null }) {
  if (!o.productIds.length) return [];
  return tx.execute<{ id: number; product_id: number; serial_number: string; free: boolean }>(sql`
    select ps.id::int, ps.product_id::int, ps.serial_number,
           (not exists (select 1 from rental_bookings b where b.business_id = ${o.businessId} and b.serial_id = ps.id and ${overlapping(o.start, o.end, o.excludeRentalId)})
            and not ${heldFor(sql`ps.id`, o.start, o.end)}) as free
      from product_serials ps
     where ps.business_id = ${o.businessId} and ps.product_id in ${o.productIds} and ps.location_id = ${o.locationId} and ps.status in ('in_stock', 'rented')
     order by ps.serial_number`);
}

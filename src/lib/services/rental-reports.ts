import "server-only";
import { sql, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import { assertServerSession, can, type Session } from "@/lib/auth/session";
import { myLocationsSql, seesAllBranches } from "@/lib/auth/locations";
import type { Tx } from "./stock";
import { lateFee } from "./rental-pricing";
import { ratesFor, rentalSettings } from "./rental";

/**
 * Rental reports (modules/rental.md §Reports), reminders and the dashboard widget's figures. Read only. Every query is
 * scoped to the business and to the user's branches (`rental_orders.location_id`, the fleet location);
 * `rental.report.own` (without `.all`) narrows to the rentals the user created.
 */

/** `col` is in the user's branches; every branch for whoever sees reports over all of them, as in the other reports. */
const branches = (session: Session, col: string): SQL => (seesAllBranches(session) ? sql`true` : myLocationsSql(session, col, { nullOpen: false }));
const own = (session: Session, alias = "r"): SQL =>
  sql`and ${branches(session, `${alias}.location_id`)} ${can(session, "rental.report.all") || can(session, "rental.view_all") ? sql`` : sql`and ${sql.raw(alias)}.created_by = ${session.user.id}`}`;
/** Day-to-day lists (reminders, the dashboard widget): the user's own branches, as in the Rentals list. */
const mine = (session: Session): SQL =>
  sql`and ${myLocationsSql(session, "r.location_id")} ${can(session, "rental.view_all") ? sql`` : sql`and r.created_by = ${session.user.id}`}`;

export type RentalReportRange = { from: string; to: string };

export async function rentalReport(session: Session, q: RentalReportRange) {
  assertServerSession(session);
  return rentalReportTx(await getDb(), session, q);
}

/** All the report sections for a date range (from / to are the shop's calendar dates, inclusive). */
export async function rentalReportTx(db: Tx, session: Session, q: RentalReportRange) {
  const bid = session.business!.id, tz = session.business!.timeZone;
  const a = sql`(${q.from}::date::timestamp at time zone ${tz})`;
  const z = sql`((${q.to}::date + 1)::timestamp at time zone ${tz})`;
  const scope = own(session), fleet = branches(session, "l.id");

  // billed: every final rental bill (final + interim + cancellation fees) dated in the range
  const [billed] = await db.execute<{ bills: number; total: string; paid: string; tax: string; discount: string }>(sql`
    select count(*)::int bills, coalesce(sum(d.grand_total), 0)::text total, coalesce(sum(d.paid_total), 0)::text paid,
           coalesce(sum(d.tax_amount), 0)::text tax, coalesce(sum(d.discount_amount), 0)::text discount
      from documents d
     where d.business_id = ${bid} and d.type = 'sale' and d.sub_type = 'rental' and d.status = 'final'
       and d.doc_date >= ${a} and d.doc_date < ${z}
       and exists (select 1 from rental_orders r where r.business_id = ${bid} and r.rent_no = d.reference_no ${scope})`);

  // charges on rentals whose final bill falls in the range
  const [charges] = await db.execute<{ rentals: number; rent: string; insurance: string; late: string; damage: string; addons: string; addon_charges: string }>(sql`
    select count(distinct r.id)::int rentals,
           coalesce(sum(rl.rent_amount), 0)::text rent, coalesce(sum(rl.insurance_amount), 0)::text insurance,
           coalesce(sum(rl.late_fee), 0)::text late, coalesce(sum(rl.damage_charge), 0)::text damage,
           coalesce((select sum(x.amount) from rental_order_addons x join rental_orders r2 on r2.id = x.rental_id join documents d2 on d2.id = r2.sale_document_id
                      where r2.business_id = ${bid} and d2.status = 'final' and d2.doc_date >= ${a} and d2.doc_date < ${z} ${own(session, "r2")}), 0)::text addons,
           coalesce((select sum(x.charge) from rental_order_addons x join rental_orders r2 on r2.id = x.rental_id join documents d2 on d2.id = r2.sale_document_id
                      where r2.business_id = ${bid} and d2.status = 'final' and d2.doc_date >= ${a} and d2.doc_date < ${z} ${own(session, "r2")}), 0)::text addon_charges
      from rental_orders r join documents d on d.id = r.sale_document_id join rental_lines rl on rl.rental_id = r.id
     where r.business_id = ${bid} and d.status = 'final' and d.doc_date >= ${a} and d.doc_date < ${z} ${scope}`);

  // deposits: taken / applied to bills (kept = income through the bill's lines) / refunded, in the range
  const [deps] = await db.execute<{ taken: string; kept: string; refunded: string }>(sql`
    select coalesce(sum(p.amount) filter (where p.direction = 'in' and not p.is_refund), 0)::text taken,
           coalesce(sum(p.amount) filter (where p.direction = 'out' and p.is_refund), 0)::text refunded,
           coalesce((select sum(pa.amount) from payment_allocations pa join payments p2 on p2.id = pa.payment_id join documents d on d.id = pa.document_id join rental_orders r on r.id = p2.ref_id and r.business_id = ${bid}
                      where p2.business_id = ${bid} and p2.purpose = 'deposit' and p2.ref_type = 'rental' and p2.deleted_at is null and d.doc_date >= ${a} and d.doc_date < ${z} ${scope}), 0)::text kept
      from payments p join rental_orders r on r.id = p.ref_id and r.business_id = ${bid}
     where p.business_id = ${bid} and p.purpose = 'deposit' and p.ref_type = 'rental' and p.deleted_at is null and p.paid_at >= ${a} and p.paid_at < ${z} ${scope}`);

  const [counts] = await db.execute<{ created: number; cancelled: number; closed: number }>(sql`
    select count(*) filter (where r.created_at >= ${a} and r.created_at < ${z})::int created,
           count(*) filter (where r.cancelled_at >= ${a} and r.cancelled_at < ${z})::int cancelled,
           count(*) filter (where r.closed_at >= ${a} and r.closed_at < ${z})::int closed
      from rental_orders r where r.business_id = ${bid} ${scope}`);

  // status counts: the rentals whose booking window touches the range, by where they stand now
  const byStatus = await db.execute<{ status: string; n: number; total: string }>(sql`
    select r.status, count(*)::int n,
           coalesce(sum(coalesce(case when d.status <> 'cancelled' then d.grand_total end, (select sum(rl.rent_amount + rl.insurance_amount + rl.late_fee + rl.damage_charge) from rental_lines rl where rl.rental_id = r.id), 0)), 0)::text total
      from rental_orders r left join documents d on d.id = r.sale_document_id
     where r.business_id = ${bid} and r.start_at < ${z} and r.end_at >= ${a} ${scope}
     group by r.status`);
  const [overdueNow] = await db.execute<{ n: number }>(sql`
    select count(distinct r.id)::int n from rental_orders r join rental_bookings b on b.rental_id = r.id
     where r.business_id = ${bid} and b.status = 'out' and b.end_at < now() and r.start_at < ${z} and r.end_at >= ${a} ${scope}`);

  // cash flow in the range: what was booked (confirmed), the money that came in for rentals (advances + bill payments),
  // what was given back, and the deposits taken / given back (deposits are held money, not income)
  const [flow] = await db.execute<{ booked: string; booked_n: number; money_in: string; refunded: string }>(sql`
    select
      coalesce((select sum(coalesce(case when d.status <> 'cancelled' then d.grand_total end, (select sum(rl.rent_amount + rl.insurance_amount) from rental_lines rl where rl.rental_id = r.id), 0))
                  from rental_orders r left join documents d on d.id = r.sale_document_id
                 where r.business_id = ${bid} and r.confirmed_at >= ${a} and r.confirmed_at < ${z} ${scope}), 0)::text booked,
      (select count(*)::int from rental_orders r where r.business_id = ${bid} and r.confirmed_at >= ${a} and r.confirmed_at < ${z} ${scope}) booked_n,
      (coalesce((select sum(p.amount) from payments p join rental_orders r on r.id = p.ref_id and r.business_id = ${bid}
                  where p.business_id = ${bid} and p.ref_type = 'rental' and p.purpose = 'payment' and p.direction = 'in' and not p.is_refund and p.deleted_at is null
                    and p.paid_at >= ${a} and p.paid_at < ${z} ${scope}), 0)
       + coalesce((select sum(pa.amount) from payment_allocations pa join payments p on p.id = pa.payment_id join documents d on d.id = pa.document_id
                  where p.business_id = ${bid} and d.type = 'sale' and d.sub_type = 'rental' and p.deleted_at is null and p.direction = 'in' and not p.is_refund
                    and coalesce(p.ref_type, '') <> 'rental' and p.paid_at >= ${a} and p.paid_at < ${z}
                    and exists (select 1 from rental_orders r where r.business_id = ${bid} and r.rent_no = d.reference_no ${scope})), 0))::text money_in,
      coalesce((select sum(p.amount) from payments p join rental_orders r on r.id = p.ref_id and r.business_id = ${bid}
                 where p.business_id = ${bid} and p.ref_type = 'rental' and p.purpose = 'payment' and p.direction = 'out' and p.is_refund and p.deleted_at is null
                   and p.paid_at >= ${a} and p.paid_at < ${z} ${scope}), 0)::text refunded`);

  // utilisation: booked hours inside the range ÷ available hours (units × hours; bulk: fleet qty × hours)
  const util = await db.execute<{ product_id: number; name: string; tracking: string; units: string; booked_hours: string; rentals: number; revenue: string }>(sql`
    with span as (select ${a} as a, least(${z}, now()) as z),
    b as (
      select b.product_id, b.qty, b.rental_id,
             greatest(b.start_at, (select a from span)) as s,
             least(case when b.status = 'out' then greatest(b.end_at, now()) when b.returned_at is not null then b.returned_at else b.end_at end, (select z from span)) as e
        from rental_bookings b join rental_orders r on r.id = b.rental_id
       where b.business_id = ${bid} and b.status in ('held', 'out', 'returned', 'swapped') ${scope}
    )
    select p.id::int product_id, p.name, coalesce(p.rental_tracking, 'bulk') tracking,
           (case when p.rental_tracking = 'unit'
                 then (select count(*) from product_serials ps join locations l on l.id = ps.location_id where ps.product_id = p.id and l.is_rental_fleet and ${fleet} and ps.status in ('in_stock', 'rented', 'damaged', 'under_maintenance'))
                 else coalesce((select sum(sl.qty_on_hand) from stock_levels sl join locations l on l.id = sl.location_id where sl.product_id = p.id and l.is_rental_fleet and ${fleet}), 0) end)::text units,
           coalesce((select sum(b.qty * extract(epoch from (b.e - b.s)) / 3600) from b where b.product_id = p.id and b.e > b.s), 0)::text booked_hours,
           (select count(distinct b.rental_id)::int from b where b.product_id = p.id and b.e > b.s) rentals,
           coalesce((select sum(rl.rent_amount + rl.insurance_amount + rl.late_fee + rl.damage_charge) from rental_lines rl join rental_orders r on r.id = rl.rental_id join documents d on d.id = r.sale_document_id
                      where rl.product_id = p.id and r.business_id = ${bid} and d.status = 'final' and d.doc_date >= ${a} and d.doc_date < ${z} ${scope}), 0)::text revenue
      from products p where p.business_id = ${bid} and p.is_rentable and p.deleted_at is null
     order by p.name`);
  const [span] = await db.execute<{ h: string }>(sql`select greatest(extract(epoch from (least(${z}, now()) - ${a})) / 3600, 0)::text h`);
  const hours = Number(span?.h ?? 0);
  const utilisation = util.map((u) => {
    const avail = Number(u.units) * hours;
    const booked = Number(u.booked_hours);
    return { productId: Number(u.product_id), name: u.name, tracking: u.tracking, units: Number(u.units), bookedHours: Math.round(booked), availableHours: Math.round(avail), pct: avail > 0 ? Math.min(100, (booked / avail) * 100) : 0, rentals: Number(u.rentals), revenue: u.revenue };
  });

  // per unit (serial): the same booked hours, unit by unit — idle units show 0
  const units = await db.execute<{ serial_id: number; serial: string; product_id: number; name: string; status: string; booked_hours: string; rentals: number }>(sql`
    with span as (select ${a} as a, least(${z}, now()) as z),
    b as (
      select b.serial_id, b.rental_id,
             greatest(b.start_at, (select a from span)) as s,
             least(case when b.status = 'out' then greatest(b.end_at, now()) when b.returned_at is not null then b.returned_at else b.end_at end, (select z from span)) as e
        from rental_bookings b join rental_orders r on r.id = b.rental_id
       where b.business_id = ${bid} and b.serial_id is not null and b.status in ('held', 'out', 'returned', 'swapped') ${scope}
    )
    select ps.id::int serial_id, ps.serial_number serial, p.id::int product_id, p.name, ps.status,
           coalesce((select sum(extract(epoch from (b.e - b.s)) / 3600) from b where b.serial_id = ps.id and b.e > b.s), 0)::text booked_hours,
           (select count(distinct b.rental_id)::int from b where b.serial_id = ps.id and b.e > b.s) rentals
      from product_serials ps join products p on p.id = ps.product_id join locations l on l.id = ps.location_id
     where ps.business_id = ${bid} and p.is_rentable and p.rental_tracking = 'unit' and p.deleted_at is null and l.is_rental_fleet and ${fleet}
       and ps.status in ('in_stock', 'rented', 'damaged', 'under_maintenance')
     order by p.name, ps.serial_number`);
  const unitUtilisation = units.map((u) => {
    const booked = Number(u.booked_hours);
    return { serialId: Number(u.serial_id), serial: u.serial, productId: Number(u.product_id), name: u.name, status: u.status, bookedHours: Math.round(booked), availableHours: Math.round(hours), pct: hours > 0 ? Math.min(100, (booked / hours) * 100) : 0, rentals: Number(u.rentals) };
  });

  const deposits = await depositsHeldList(db, session);
  const overdue = await overdueList(db, session);
  return {
    range: q, hours, unitUtilisation,
    summary: {
      bills: Number(billed?.bills ?? 0), billed: billed?.total ?? "0", paid: billed?.paid ?? "0", tax: billed?.tax ?? "0", discount: billed?.discount ?? "0",
      rentals: Number(charges?.rentals ?? 0), rent: charges?.rent ?? "0", insurance: charges?.insurance ?? "0", lateFees: charges?.late ?? "0", damage: charges?.damage ?? "0",
      addons: charges?.addons ?? "0", addonCharges: charges?.addon_charges ?? "0",
      depositsTaken: deps?.taken ?? "0", depositsKept: deps?.kept ?? "0", depositsRefunded: deps?.refunded ?? "0",
      created: Number(counts?.created ?? 0), cancelled: Number(counts?.cancelled ?? 0), closed: Number(counts?.closed ?? 0),
    },
    statusCounts: {
      rows: ["draft", "confirmed", "out", "returned", "closed", "cancelled"].map((st) => { const h = byStatus.find((x) => x.status === st); return { status: st, n: Number(h?.n ?? 0), total: new Decimal(h?.total ?? 0).toFixed(2) }; }),
      overdue: Number(overdueNow?.n ?? 0),
    },
    cashFlow: (() => {
      const moneyIn = new Decimal(flow?.money_in ?? 0), refunded = new Decimal(flow?.refunded ?? 0), depIn = new Decimal(deps?.taken ?? 0), depOut = new Decimal(deps?.refunded ?? 0);
      return { booked: new Decimal(flow?.booked ?? 0).toFixed(2), bookedCount: Number(flow?.booked_n ?? 0), moneyIn: moneyIn.toFixed(2), refunded: refunded.toFixed(2),
        depositsTaken: depIn.toFixed(2), depositsRefunded: depOut.toFixed(2), net: moneyIn.plus(depIn).minus(refunded).minus(depOut).toFixed(2) };
    })(),
    utilisation, deposits, overdue,
    depositsHeld: deposits.reduce((x, d) => x.plus(d.held), new Decimal(0)).toFixed(2),
  };
}

/** Deposit money held now, per rental (unallocated, un-refunded deposit payments) — always equals the open deposits. */
export async function depositsHeldList(db: Tx, session: Session) {
  const bid = session.business!.id;
  const rows = await db.execute<{ id: number; rent_no: string; status: string; customer: string; mobile: string | null; held: string; since: string }>(sql`
    select r.id::int, r.rent_no, r.status, c.display_name customer, c.mobile, sum(h.held)::text held, min(h.paid_at)::text since
      from (select p.ref_id, p.paid_at, (p.amount
              - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0)
              - coalesce((select sum(x.amount) from payments x where x.refund_of_payment_id = p.id and x.deleted_at is null), 0)) held
              from payments p
             where p.business_id = ${bid} and p.purpose = 'deposit' and p.direction = 'in' and not p.is_refund and p.deleted_at is null and p.ref_type = 'rental') h
      join rental_orders r on r.id = h.ref_id and r.business_id = ${bid}
      join contacts c on c.id = r.contact_id
     where h.held > 0.004 ${own(session)}
     group by r.id, r.rent_no, r.status, c.display_name, c.mobile
     order by min(h.paid_at)`);
  return rows.map((r) => ({ id: Number(r.id), rentNo: r.rent_no, status: r.status, customer: r.customer, mobile: r.mobile, held: new Decimal(r.held).toFixed(2), since: r.since }));
}

/** Every booking still out past its end, with hours late and the late fee it would get if it came back now. */
export async function overdueList(db: Tx, session: Session) {
  const bid = session.business!.id;
  const rows = await db.execute<{ booking_id: number; rental_id: number; rent_no: string; customer: string; mobile: string | null; product_id: number; name: string; serial: string | null; qty: string; end_at: string; token: string }>(sql`
    select b.id::int booking_id, r.id::int rental_id, r.rent_no, c.display_name customer, c.mobile, b.product_id::int, p.name, ps.serial_number serial, b.qty::text, b.end_at::text, r.public_token token
      from rental_bookings b join rental_orders r on r.id = b.rental_id join contacts c on c.id = r.contact_id join products p on p.id = b.product_id
      left join product_serials ps on ps.id = b.serial_id
     where b.business_id = ${bid} and b.status = 'out' and b.end_at < now() ${own(session)}
     order by b.end_at`);
  const rates = await ratesFor(db, bid, rows.map((r) => Number(r.product_id)));
  const grace = rentalSettings(session.business!.settings).graceMinutes;
  const now = new Date();
  return rows.map((r) => {
    const f = lateFee(rates.get(Number(r.product_id)) ?? [], new Date(r.end_at), now, r.qty, grace);
    return { bookingId: Number(r.booking_id), rentalId: Number(r.rental_id), rentNo: r.rent_no, customer: r.customer, mobile: r.mobile, name: r.name, serial: r.serial, qty: r.qty, endAt: r.end_at, hoursLate: Math.max(0, Math.floor((now.getTime() - new Date(r.end_at).getTime()) / 3600000)), lateFee: f.amount, token: r.token };
  });
}

/** deliveryAt / pickupAt: the shop delivers at / collects at (rental delivery), when set */
export type ReminderRow = { id: number; rentNo: string; customer: string; mobile: string | null; altMobile: string | null; at: string; items: number; token: string; total: string; deliveryAt: string | null; pickupAt: string | null };

/** Who to message today: going out today / tomorrow, due back today / tomorrow, overdue (click-to-chat on the page). */
export async function rentalReminders(session: Session) {
  assertServerSession(session);
  const db = await getDb();
  const bid = session.business!.id, tz = session.business!.timeZone;
  const today = sql`(now() at time zone ${tz})::date`;
  const base = (where: SQL, at: SQL) => db.execute<{ id: number; rent_no: string; customer: string; mobile: string | null; alt_mobile: string | null; at: string; items: number; token: string; total: string; delivery_at: string | null; pickup_at: string | null }>(sql`
    select r.id::int, r.rent_no, c.display_name customer, c.mobile, c.alternate_number alt_mobile, ${at}::text at, (select count(*)::int from rental_lines rl where rl.rental_id = r.id) items, r.public_token token,
           coalesce(d.grand_total, 0)::text total,
           case when (r.delivery ->> 'required')::boolean then r.delivery ->> 'at' end delivery_at,
           case when (r.delivery ->> 'required')::boolean then r.delivery ->> 'pickupAt' end pickup_at
      from rental_orders r join contacts c on c.id = r.contact_id left join documents d on d.id = r.sale_document_id
     where r.business_id = ${bid} and ${where} ${mine(session)}
     order by 6`);
  const outEnd = (day: SQL) => sql`r.status = 'out' and exists (select 1 from rental_bookings b where b.rental_id = r.id and b.status = 'out' and (b.end_at at time zone ${tz})::date = ${day})`;
  const minOutEnd = sql`(select min(b.end_at) from rental_bookings b where b.rental_id = r.id and b.status = 'out')`;
  const [pickupToday, pickupTomorrow, dueToday, dueTomorrow, overdue] = await Promise.all([
    base(sql`r.status = 'confirmed' and (r.start_at at time zone ${tz})::date = ${today}`, sql`r.start_at`),
    base(sql`r.status = 'confirmed' and (r.start_at at time zone ${tz})::date = ${today} + 1`, sql`r.start_at`),
    base(outEnd(today), minOutEnd),
    base(outEnd(sql`${today} + 1`), minOutEnd),
    base(sql`r.status = 'out' and exists (select 1 from rental_bookings b where b.rental_id = r.id and b.status = 'out' and b.end_at < now())`, minOutEnd),
  ]);
  const map = (rows: typeof pickupToday): ReminderRow[] => rows.map((r) => ({ id: Number(r.id), rentNo: r.rent_no, customer: r.customer, mobile: r.mobile, altMobile: r.alt_mobile, at: r.at, items: Number(r.items), token: r.token, total: r.total, deliveryAt: r.delivery_at, pickupAt: r.pickup_at }));
  return { pickupToday: map(pickupToday), pickupTomorrow: map(pickupTomorrow), dueToday: map(dueToday), dueTomorrow: map(dueTomorrow), overdue: map(overdue) };
}

/** Dashboard widget: units out now, going out / due back today, overdue, deposits held. */
export async function rentalWidgetData(session: Session) {
  assertServerSession(session);
  const db = await getDb();
  const bid = session.business!.id, tz = session.business!.timeZone;
  const scope = mine(session);
  const [k] = await db.execute<{ out_rentals: number; out_units: string; going_today: number; due_today: number; overdue: number }>(sql`
    select count(distinct r.id) filter (where r.status = 'out')::int out_rentals,
           coalesce(sum(b.qty) filter (where b.status = 'out'), 0)::text out_units,
           count(distinct r.id) filter (where r.status = 'confirmed' and (r.start_at at time zone ${tz})::date <= (now() at time zone ${tz})::date)::int going_today,
           count(distinct r.id) filter (where b.status = 'out' and (b.end_at at time zone ${tz})::date = (now() at time zone ${tz})::date and b.end_at >= now())::int due_today,
           count(distinct r.id) filter (where b.status = 'out' and b.end_at < now())::int overdue
      from rental_orders r left join rental_bookings b on b.rental_id = r.id
     where r.business_id = ${bid} and r.status in ('confirmed', 'out') ${scope}`);
  const deposits = await depositsHeldList(db, session);
  // pickups (going out) and returns (due back) for today and tomorrow — the widget's toggle
  const rem = await rentalReminders(session);
  const brief = (rows: ReminderRow[]) => ({ count: rows.length, rows: rows.slice(0, 5).map((x) => ({ id: x.id, rentNo: x.rentNo, customer: x.customer, at: x.at, items: x.items })) });
  const late = await db.execute<{ id: number; rent_no: string; customer: string; end_at: string }>(sql`
    select r.id::int, r.rent_no, c.display_name customer, min(b.end_at)::text end_at
      from rental_orders r join contacts c on c.id = r.contact_id join rental_bookings b on b.rental_id = r.id
     where r.business_id = ${bid} and b.status = 'out' and b.end_at < now() ${scope}
     group by r.id, r.rent_no, c.display_name order by min(b.end_at) limit 5`);
  return {
    outRentals: Number(k?.out_rentals ?? 0), outUnits: new Decimal(k?.out_units ?? 0).toNumber(), goingToday: Number(k?.going_today ?? 0), dueToday: Number(k?.due_today ?? 0), overdue: Number(k?.overdue ?? 0),
    depositsHeld: deposits.reduce((x, d) => x.plus(d.held), new Decimal(0)).toFixed(2),
    days: { today: { pickups: brief(rem.pickupToday), returns: brief(rem.dueToday) }, tomorrow: { pickups: brief(rem.pickupTomorrow), returns: brief(rem.dueTomorrow) } },
    overdueList: late.map((r) => ({ id: Number(r.id), rentNo: r.rent_no, customer: r.customer, endAt: r.end_at })),
  };
}

import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { can, assertServerSession, type Session } from "@/lib/auth/session";
import { myLocationsSql, seesAllBranches } from "@/lib/auth/locations";

/**
 * Lane (van-sales) reporting — modules/lanes-field-sales.md §Reporting rules.
 *
 * Two things are measured against two date axes, and the distinction matters on a round:
 *   • A **sale** belongs to whoever raised the invoice (`documents.created_by`), dated by `doc_date`.
 *   • A **collection** belongs to whoever took the money (`payments.created_by`), dated by `paid_at` — often a later
 *     day and a different rep. Never attribute collections through the invoice.
 *   • A **credit note** belongs to whoever raised it (`documents.created_by`), dated by its own `doc_date` — the same
 *     axis as a sale, so a per-rep view does not subtract someone else's returns from this rep's pending.
 *
 * **Scope: a lane is its customers.** Everything is filtered by `lane_stops`, not by `documents.lane_id`: whatever the
 * round's shops bought and paid belongs to the round, even when the bill was raised from the ordinary sales screen.
 * A customer on two lanes counts under both, by design.
 *
 * Collections count *every* payment from those customers — against an invoice, an opening balance or nothing at all —
 * because "receive payment" allocates oldest-first and knows nothing about lanes.
 *
 * **Branches:** someone who does not see every branch gets the lanes of their branches (and the ones they are a rep on,
 * and lanes with no branch), and in them only the bills and money of their branches. Money saved without a branch
 * shows to the person who took it.
 */

export type LaneReport = {
  summary: { salesCount: number; salesTotal: string; collected: string; writeoff: string; pending: string; paymentsCount: number; reps: number };
  byLane: Array<{ laneId: number; name: string; code: string | null; salesCount: number; salesTotal: string; collected: string; pending: string }>;
  byUser: Array<{ userId: number | null; name: string; salesCount: number; salesTotal: string; paymentsCount: number; collected: string }>;
  byLaneUser: Array<{ laneId: number; laneName: string; userId: number | null; userName: string; salesCount: number; salesTotal: string; collected: string }>;
  byCustomer: Array<{ contactId: number; name: string; mobile: string | null; salesCount: number; salesTotal: string; collected: string; due: string }>;
  byDay: Array<{ date: string; salesCount: number; salesTotal: string; collected: string }>;
  byAccount: Array<{ accountId: number | null; accountName: string; paymentsCount: number; total: string; methods: Array<{ method: string; paymentsCount: number; amount: string }> }>;
  collections: Array<{ id: number; amount: string; paidAt: string; method: string; accountName: string; reference: string | null; contactId: number; contactName: string; collectedBy: string; laneNames: string }>;
};

/** A day's round is a handful of rows; a wide range could be thousands, and the page renders them all at once. */
const MAX_COLLECTION_ROWS = 300;

/** Lanes this user may read figures for: `reports.all` sees every lane, `reports.own` only the ones they are a rep on. */
export async function visibleReportLanes(session: Session) {
  assertServerSession(session);
  const db = await getDb();
  const own = !can(session, "lanes.reports.all");
  return db.execute<{ id: number; name: string; code: string | null; status: string }>(sql`
    select l.id, l.name, l.code, l.status from lanes l
    where l.business_id = ${session.business!.id} and l.deleted_at is null
      ${own ? sql`and exists (select 1 from lane_reps lr where lr.lane_id = l.id and lr.user_id = ${session.user.id})`
        : seesAllBranches(session) ? sql`` : sql`and (${myLocationsSql(session, "l.location_id")} or exists (select 1 from lane_reps lr where lr.lane_id = l.id and lr.user_id = ${session.user.id}))`}
    order by l.name`);
}

/**
 * @param laneIds  the lanes in scope — already narrowed to what the caller may see. Empty returns empty figures
 *                 rather than falling through to "every lane in the business".
 * @param userIds  empty = every rep.
 * @param collectionRows  how many of the latest payments `collections` lists (the summary counts them all).
 */
export async function laneReport(
  session: Session,
  { laneIds, from, to, userIds = [], collectionRows = MAX_COLLECTION_ROWS }: { laneIds: number[]; from: string; to: string; userIds?: number[]; collectionRows?: number },
): Promise<LaneReport> {
  assertServerSession(session);
  const empty: LaneReport = {
    summary: { salesCount: 0, salesTotal: "0", collected: "0", writeoff: "0", pending: "0", paymentsCount: 0, reps: 0 },
    byLane: [], byUser: [], byLaneUser: [], byCustomer: [], byDay: [], byAccount: [], collections: [],
  };
  if (!laneIds.length) return empty;

  const db = await getDb(); const bid = session.business!.id;
  const tz = session.business!.timeZone ?? "Asia/Kolkata";
  // The window is two *local* midnights. `doc_date`/`paid_at` are timestamptz and the DB session runs in UTC, so a
  // plain `>= from::date` would open the day at 05:30 IST and file a 1 am sale under yesterday — while the Daily tab
  // below groups by the local date and would show it under today.
  const lo = sql`(${from}::date)::timestamp at time zone ${tz}`;
  const hi = sql`(${to}::date + 1)::timestamp at time zone ${tz}`;
  const lanes = sql`(${sql.join(laneIds.map((i) => sql`${i}`), sql`, `)})`;
  const repFilter = (col: "d.created_by" | "p.created_by") =>
    userIds.length ? sql`and ${sql.raw(col)} in (${sql.join(userIds.map((i) => sql`${i}`), sql`, `)})` : sql``;

  const every = seesAllBranches(session);
  const docBranch = every ? sql`` : sql`and ${myLocationsSql(session, "d.location_id", { nullOpen: false })}`;
  const payBranch = every ? sql`` : sql`and (${myLocationsSql(session, "p.location_id", { nullOpen: false })} or (p.location_id is null and p.created_by = ${session.user.id}))`;

  // The round's customers — the scope of every figure below.
  const laneCustomers = sql`(select ls.contact_id from lane_stops ls where ls.lane_id in ${lanes})`;

  // Sales: final invoices to those customers, dated by doc_date, attributed to whoever raised them.
  const saleWhere = sql`
    d.business_id = ${bid} and d.type = 'sale' and d.status = 'final'
    and d.contact_id in ${laneCustomers}
    and d.doc_date >= ${lo} and d.doc_date < ${hi}
    ${docBranch} ${repFilter("d.created_by")}`;

  // Credit notes: returns from those customers, dated and attributed like a sale — so a per-rep view never subtracts
  // someone else's returns from this rep's pending.
  const returnWhere = sql`
    d.business_id = ${bid} and d.type = 'sale_return' and d.status = 'final'
    and d.contact_id in ${laneCustomers}
    and d.doc_date >= ${lo} and d.doc_date < ${hi}
    ${docBranch} ${repFilter("d.created_by")}`;

  // Collections: money actually received from those customers, dated and attributed by who took it. Refunds and
  // change handed back are not collections.
  const payWhere = sql`
    p.business_id = ${bid} and p.deleted_at is null and p.direction = 'in'
    and not p.is_refund and not p.is_change_return
    and p.contact_id in ${laneCustomers}
    and p.paid_at >= ${lo} and p.paid_at < ${hi}
    ${payBranch} ${repFilter("p.created_by")}`;

  const [totals] = await db.execute<{ sales_count: number; sales_total: string; collected: string; payments_count: number; writeoff: string }>(sql`
    select
      (select count(*)::int from documents d where ${saleWhere}) as sales_count,
      (select coalesce(sum(d.grand_total), 0) from documents d where ${saleWhere})::text as sales_total,
      (select coalesce(sum(p.amount), 0) from payments p where ${payWhere})::text as collected,
      (select count(*)::int from payments p where ${payWhere}) as payments_count,
      (select coalesce(sum(d.grand_total), 0) from documents d where ${returnWhere})::text as writeoff`);

  const salesTotal = Number(totals?.sales_total ?? 0);
  const collected = Number(totals?.collected ?? 0);
  const writeoff = Number(totals?.writeoff ?? 0);

  // Per lane — through the stops, so a customer on two lanes counts under both. Pending nets off the lane's own credit
  // notes, the same way the summary does.
  const byLane = await db.execute<{ lane_id: number; name: string; code: string | null; sales_count: number; sales_total: string; collected: string; returned: string }>(sql`
    select l.id as lane_id, l.name, l.code,
      coalesce(sv.sales_count, 0)::int as sales_count,
      coalesce(sv.sales_total, 0)::text as sales_total,
      coalesce(cv.collected, 0)::text as collected,
      coalesce(rv.returned, 0)::text as returned
    from lanes l
    left join lateral (
      select count(*)::int as sales_count, sum(d.grand_total) as sales_total from documents d
      where ${saleWhere} and d.contact_id in (select ls.contact_id from lane_stops ls where ls.lane_id = l.id)) sv on true
    left join lateral (
      select sum(p.amount) as collected from payments p
      where ${payWhere} and p.contact_id in (select ls.contact_id from lane_stops ls where ls.lane_id = l.id)) cv on true
    left join lateral (
      select sum(d.grand_total) as returned from documents d
      where ${returnWhere} and d.contact_id in (select ls.contact_id from lane_stops ls where ls.lane_id = l.id)) rv on true
    where l.id in ${lanes}
    order by coalesce(sv.sales_total, 0) desc, l.name`);

  // Per rep: sold-by and collected-by are different people, merged into one row each.
  const byUser = await db.execute<{ user_id: number | null; name: string; sales_count: number; sales_total: string; payments_count: number; collected: string }>(sql`
    with sold as (
      select d.created_by as user_id, count(*)::int as sales_count, sum(d.grand_total) as sales_total
      from documents d where ${saleWhere} group by d.created_by),
    got as (
      select p.created_by as user_id, count(*)::int as payments_count, sum(p.amount) as collected
      from payments p where ${payWhere} group by p.created_by)
    select coalesce(sold.user_id, got.user_id) as user_id,
      coalesce(u.first_name || coalesce(' ' || u.last_name, ''), 'Unassigned') as name,
      coalesce(sold.sales_count, 0)::int as sales_count, coalesce(sold.sales_total, 0)::text as sales_total,
      coalesce(got.payments_count, 0)::int as payments_count, coalesce(got.collected, 0)::text as collected
    from sold full outer join got on got.user_id = sold.user_id
    left join users u on u.id = coalesce(sold.user_id, got.user_id)
    order by coalesce(got.collected, 0) desc, coalesce(sold.sales_total, 0) desc`);

  const byLaneUser = await db.execute<{ lane_id: number; lane_name: string; user_id: number | null; user_name: string; sales_count: number; sales_total: string; collected: string }>(sql`
    with sold as (
      select ls.lane_id, d.created_by as user_id, count(*)::int as sales_count, sum(d.grand_total) as sales_total
      from documents d join lane_stops ls on ls.contact_id = d.contact_id and ls.lane_id in ${lanes}
      where ${saleWhere} group by ls.lane_id, d.created_by),
    got as (
      select ls.lane_id, p.created_by as user_id, sum(p.amount) as collected
      from payments p join lane_stops ls on ls.contact_id = p.contact_id and ls.lane_id in ${lanes}
      where ${payWhere} group by ls.lane_id, p.created_by)
    select coalesce(sold.lane_id, got.lane_id) as lane_id, l.name as lane_name,
      coalesce(sold.user_id, got.user_id) as user_id,
      coalesce(u.first_name || coalesce(' ' || u.last_name, ''), 'Unassigned') as user_name,
      coalesce(sold.sales_count, 0)::int as sales_count, coalesce(sold.sales_total, 0)::text as sales_total,
      coalesce(got.collected, 0)::text as collected
    from sold full outer join got on got.lane_id = sold.lane_id and got.user_id is not distinct from sold.user_id
    left join lanes l on l.id = coalesce(sold.lane_id, got.lane_id)
    left join users u on u.id = coalesce(sold.user_id, got.user_id)
    order by coalesce(got.collected, 0) desc`);

  const byCustomer = await db.execute<{ contact_id: number; name: string; mobile: string | null; sales_count: number; sales_total: string; collected: string; due: string }>(sql`
    with sold as (
      select d.contact_id, count(*)::int as sales_count, sum(d.grand_total) as sales_total
      from documents d where ${saleWhere} group by d.contact_id),
    got as (
      select p.contact_id, sum(p.amount) as collected from payments p where ${payWhere} group by p.contact_id),
    ret as (
      select d.contact_id, sum(d.grand_total) as returned from documents d where ${returnWhere} group by d.contact_id)
    select c.id as contact_id, c.display_name as name, c.mobile,
      coalesce(sold.sales_count, 0)::int as sales_count,
      coalesce(sold.sales_total, 0)::text as sales_total,
      coalesce(got.collected, 0)::text as collected,
      greatest(coalesce(sold.sales_total, 0) - coalesce(got.collected, 0) - coalesce(ret.returned, 0), 0)::text as due
    from contacts c
    left join sold on sold.contact_id = c.id
    left join got on got.contact_id = c.id
    left join ret on ret.contact_id = c.id
    where c.id in ${laneCustomers} and (sold.contact_id is not null or got.contact_id is not null or ret.contact_id is not null)
    order by coalesce(sold.sales_total, 0) desc, coalesce(got.collected, 0) desc
    limit 500`);

  const byDay = await db.execute<{ date: string; sales_count: number; sales_total: string; collected: string }>(sql`
    with sold as (
      select (d.doc_date at time zone ${tz})::date as day,
             count(*)::int as sales_count, sum(d.grand_total) as sales_total
      from documents d where ${saleWhere} group by 1),
    got as (
      select (p.paid_at at time zone ${tz})::date as day, sum(p.amount) as collected
      from payments p where ${payWhere} group by 1)
    select coalesce(sold.day, got.day)::text as date,
      coalesce(sold.sales_count, 0)::int as sales_count,
      coalesce(sold.sales_total, 0)::text as sales_total,
      coalesce(got.collected, 0)::text as collected
    from sold full outer join got on got.day = sold.day
    order by 1`);

  // Where the money landed: one row per account, split by the methods paid into it — cash in the bag reads apart
  // from a UPI transfer to the bank, which is what a rep hands over at the end of the day.
  const accountRows = await db.execute<{ account_id: number | null; account_name: string | null; method: string; payments_count: number; amount: string }>(sql`
    select p.account_id, pa.name as account_name, coalesce(pm.name, 'Other') as method,
      count(*)::int as payments_count, sum(p.amount)::text as amount
    from payments p
    left join payment_accounts pa on pa.id = p.account_id
    left join payment_methods pm on pm.id = p.payment_method_id
    where ${payWhere}
    group by p.account_id, pa.name, pm.name
    order by sum(p.amount) desc`);

  const byAccount: LaneReport["byAccount"] = [];
  for (const r of accountRows) {
    const key = r.account_id ?? 0;
    let row = byAccount.find((a) => (a.accountId ?? 0) === key);
    if (!row) { row = { accountId: r.account_id, accountName: r.account_name ?? "Unassigned account", paymentsCount: 0, total: "0", methods: [] }; byAccount.push(row); }
    row.paymentsCount += r.payments_count;
    row.total = (Number(row.total) + Number(r.amount)).toFixed(2);
    row.methods.push({ method: r.method, paymentsCount: r.payments_count, amount: Number(r.amount).toFixed(2) });
  }
  byAccount.sort((a, b) => Number(b.total) - Number(a.total));

  const collections = await db.execute<{ id: number; amount: string; paid_at: string; method: string; account_name: string | null; reference: string | null; contact_id: number; contact_name: string; collected_by: string | null; lane_names: string }>(sql`
    select p.id, p.amount::text, p.paid_at::text, coalesce(pm.name, 'Other') as method,
      pa.name as account_name, p.reference_no as reference,
      c.id as contact_id, c.display_name as contact_name,
      u.first_name || coalesce(' ' || u.last_name, '') as collected_by,
      coalesce((select string_agg(l.name, ', ' order by l.name) from lane_stops ls join lanes l on l.id = ls.lane_id
                where ls.contact_id = p.contact_id and ls.lane_id in ${lanes}), '') as lane_names
    from payments p
    join contacts c on c.id = p.contact_id
    left join users u on u.id = p.created_by
    left join payment_methods pm on pm.id = p.payment_method_id
    left join payment_accounts pa on pa.id = p.account_id
    where ${payWhere}
    order by p.paid_at desc, p.id desc
    limit ${collectionRows}`);

  return {
    summary: {
      salesCount: Number(totals?.sales_count ?? 0), salesTotal: salesTotal.toFixed(2),
      collected: collected.toFixed(2), writeoff: writeoff.toFixed(2),
      pending: Math.max(0, salesTotal - collected - writeoff).toFixed(2),
      paymentsCount: Number(totals?.payments_count ?? 0),
      reps: byUser.length,
    },
    byLane: byLane.map((r) => ({
      laneId: Number(r.lane_id), name: r.name, code: r.code,
      salesCount: Number(r.sales_count), salesTotal: Number(r.sales_total).toFixed(2), collected: Number(r.collected).toFixed(2),
      pending: Math.max(0, Number(r.sales_total) - Number(r.collected) - Number(r.returned)).toFixed(2),
    })),
    byUser: byUser.map((r) => ({ userId: r.user_id == null ? null : Number(r.user_id), name: r.name, salesCount: Number(r.sales_count), salesTotal: Number(r.sales_total).toFixed(2), paymentsCount: Number(r.payments_count), collected: Number(r.collected).toFixed(2) })),
    byLaneUser: byLaneUser.map((r) => ({ laneId: Number(r.lane_id), laneName: r.lane_name, userId: r.user_id == null ? null : Number(r.user_id), userName: r.user_name, salesCount: Number(r.sales_count), salesTotal: Number(r.sales_total).toFixed(2), collected: Number(r.collected).toFixed(2) })),
    byCustomer: byCustomer.map((r) => ({ contactId: Number(r.contact_id), name: r.name, mobile: r.mobile, salesCount: Number(r.sales_count), salesTotal: Number(r.sales_total).toFixed(2), collected: Number(r.collected).toFixed(2), due: Number(r.due).toFixed(2) })),
    byDay: byDay.map((r) => ({ date: r.date, salesCount: Number(r.sales_count), salesTotal: Number(r.sales_total).toFixed(2), collected: Number(r.collected).toFixed(2) })),
    byAccount,
    collections: collections.map((r) => ({ id: Number(r.id), amount: Number(r.amount).toFixed(2), paidAt: r.paid_at, method: r.method, accountName: r.account_name ?? "Unassigned account", reference: r.reference, contactId: Number(r.contact_id), contactName: r.contact_name, collectedBy: r.collected_by ?? "Unassigned", laneNames: r.lane_names })),
  };
}

/** Rep filter options: everyone assigned to a lane the user may read. */
export async function laneReportUsers(session: Session, laneIds: number[]) {
  assertServerSession(session);
  if (!laneIds.length) return [];
  const db = await getDb();
  const rows = await db.execute<{ id: number; name: string }>(sql`
    select distinct u.id, u.first_name || coalesce(' ' || u.last_name, '') as name
    from users u join lane_reps lr on lr.user_id = u.id
    where lr.lane_id in (${sql.join(laneIds.map((i) => sql`${i}`), sql`, `)}) and u.business_id = ${session.business!.id}
    order by 2`);
  return rows.map((r) => ({ id: Number(r.id), name: r.name }));
}

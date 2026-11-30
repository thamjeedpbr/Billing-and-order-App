import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import type { AttendanceStatus, AttendanceSummary, LeaveStatus } from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { assertServerSession, can, type Session } from "@/lib/auth/session";
import { logEvent } from "@/lib/db/log";
import { days, isOff, summarise, workingDays, type Calendar, type DayMark } from "@/lib/attendance-calc";
import { today } from "./hrm";
import type { Tx } from "./stock";

/**
 * docs/32 §8 — Staff & HR, phase H3: attendance (a month grid where only what wasn't an ordinary working day is
 * marked), week-offs, holidays, leave (book → approve fills the grid), leave balances by calendar year, and the
 * top-bar clock. Payroll reads `calendars()` + `summarise()` to take days, unpaid days and overtime from here.
 * Not a "use server" file: actions live in attendance-actions.ts.
 */

type Db = Awaited<ReturnType<typeof getDb>> | Tx;
const iso = (v: unknown) => (v == null || v === "" ? null : String(v).slice(0, 10));
const num = (v: unknown) => (v == null || v === "" ? null : Number(v));
const monthEnd = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10);

// ───────────────────────────── calendars (week-offs, holidays, marks) ─────────────────────────────

export type PersonCalendar = Calendar & { holidays: Map<string, string>; locationId: number | null; leave: Map<string, { typeId: number | null; name: string | null; requestId: number | null }>; raw: Map<string, AttendanceRow> };
export type AttendanceRow = {
  day: string; status: AttendanceStatus; leaveTypeId: number | null; leaveName: string | null; paidLeave: boolean | null; leaveRequestId: number | null;
  hours: number | null; overtime: number; inAt: string | null; outAt: string | null; note: string | null; source: string;
};

/** Everything that decides a day for these people from `from` to `to`, in three queries. */
export async function calendars(db: Db, bid: number, userIds: number[], from: string, to: string): Promise<Map<number, PersonCalendar>> {
  const out = new Map<number, PersonCalendar>();
  if (!userIds.length) return out;
  const [people, hols, marks] = await Promise.all([
    db.select({ id: s.users.id, weekOff: s.staffProfiles.weekOffDays, loc: sql<number | null>`coalesce(${s.staffProfiles.locationId}, ${s.users.defaultLocationId})` })
      .from(s.users).leftJoin(s.staffProfiles, eq(s.staffProfiles.userId, s.users.id))
      .where(and(eq(s.users.businessId, bid), inArray(s.users.id, userIds))),
    db.select({ day: s.hrHolidays.day, name: s.hrHolidays.name, locationId: s.hrHolidays.locationId }).from(s.hrHolidays)
      .where(and(eq(s.hrHolidays.businessId, bid), isNull(s.hrHolidays.deletedAt), sql`${s.hrHolidays.day} between ${from}::date and ${to}::date`)),
    db.select({ a: s.hrAttendance, leaveName: s.hrLeaveTypes.name, paid: s.hrLeaveTypes.paid }).from(s.hrAttendance)
      .leftJoin(s.hrLeaveTypes, eq(s.hrLeaveTypes.id, s.hrAttendance.leaveTypeId))
      .where(and(eq(s.hrAttendance.businessId, bid), inArray(s.hrAttendance.userId, userIds), sql`${s.hrAttendance.day} between ${from}::date and ${to}::date`)),
  ]);
  for (const p of people) {
    const holidays = new Map<string, string>();
    for (const h of hols) if (h.locationId == null || h.locationId === p.loc) holidays.set(iso(h.day)!, h.name);
    out.set(p.id, { weekOff: (p.weekOff ?? []).map(Number), holidays, marks: new Map(), leave: new Map(), raw: new Map(), locationId: p.loc == null ? null : Number(p.loc) });
  }
  for (const { a, leaveName, paid } of marks) {
    const c = out.get(a.userId); if (!c) continue;
    const d = iso(a.day)!;
    const m: DayMark = { status: a.status, paidLeave: a.leaveTypeId == null ? (a.status === "leave" ? false : null) : !!paid, hours: num(a.hours), overtime: Number(a.overtimeHours ?? 0) };
    c.marks.set(d, m);
    c.raw.set(d, { day: d, status: a.status, leaveTypeId: a.leaveTypeId, leaveName, paidLeave: m.paidLeave, leaveRequestId: a.leaveRequestId, hours: m.hours, overtime: m.overtime,
      inAt: a.inAt?.toISOString() ?? null, outAt: a.outAt?.toISOString() ?? null, note: a.note, source: a.source });
  }
  return out;
}

/**
 * What attendance says about one person's pay for a period (clipped to `from`/`to` by the caller). null when nothing
 * in it touches the period — no marks, no week-off or holiday — so payroll keeps its own defaults.
 */
export function attendancePay(c: PersonCalendar | undefined, from: string, to: string, hoursPerDay: number) {
  if (!c || to < from) return null;
  const any = [...c.marks.keys()].some((d) => d >= from && d <= to) || days(from, to).some((d) => isOff(c, d));
  return any ? summarise(c, from, to, hoursPerDay) : null;
}

// ───────────────────────────── the month grid ─────────────────────────────

export type GridPerson = {
  userId: number; name: string; designation: string | null; locationId: number | null; weekOff: number[]; joinedOn: string | null; leftOn: string | null;
  cells: Record<string, AttendanceRow>; totals: AttendanceSummary; holidays: string[];
};
export type AttendanceGrid = {
  month: string; days: Array<{ day: string; dow: number; holiday: string | null }>; people: GridPerson[];
  leaveTypes: Array<{ id: number; name: string; paid: boolean }>; locations: Array<{ id: number; name: string }>; today: string;
};

/** Who appears: staff still working (active / on leave, user active) employed for some of the month, at a location if given. */
async function staffIn(db: Db, bid: number, from: string, to: string, locationId: number | null) {
  return db.execute<{ id: number; name: string; designation: string | null; joined_on: string | null; left_on: string | null }>(sql`
    select u.id, trim(u.first_name || ' ' || coalesce(u.last_name, '')) as name, d.name as designation, p.joined_on::text, p.left_on::text
      from users u left join staff_profiles p on p.user_id = u.id left join hr_designations d on d.id = p.designation_id
     where u.business_id = ${bid} and u.deleted_at is null and not u.is_super_admin
       and (u.is_active or p.left_on >= ${from}::date) and coalesce(p.status, 'active') in ('active', 'on_leave', 'resigned', 'terminated', 'absconded')
       and (p.joined_on is null or p.joined_on <= ${to}::date) and (p.left_on is null or p.left_on >= ${from}::date)
       ${locationId ? sql`and coalesce(p.location_id, u.default_location_id) = ${locationId}` : sql``}
     order by u.first_name, u.last_name, u.id`);
}

export async function attendanceMonth(session: Session, month: string, locationId: number | null): Promise<AttendanceGrid> {
  assertServerSession(session);
  if (!/^\d{4}-\d{2}$/.test(month)) throw new AppError("Pick a month");
  const db = await getDb(); const bid = session.business!.id;
  const from = `${month}-01`, to = monthEnd(month);
  const [people, types, locs] = await Promise.all([
    staffIn(db, bid, from, to, locationId),
    db.select({ id: s.hrLeaveTypes.id, name: s.hrLeaveTypes.name, paid: s.hrLeaveTypes.paid }).from(s.hrLeaveTypes).where(and(eq(s.hrLeaveTypes.businessId, bid), isNull(s.hrLeaveTypes.deletedAt))).orderBy(asc(s.hrLeaveTypes.sortOrder), asc(s.hrLeaveTypes.name)),
    db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt))).orderBy(asc(s.locations.name)),
  ]);
  const ids = people.map((p) => Number(p.id));
  const cals = await calendars(db, bid, ids, from, to);
  const hoursPerDay = new Map((ids.length ? await db.execute<{ uid: number; h: string }>(sql`
    select distinct on (user_id) user_id as uid, hours_per_day as h from staff_pay where business_id = ${bid} and user_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) and effective_from <= ${to}::date order by user_id, effective_from desc`) : []).map((r) => [Number(r.uid), Number(r.h)]));
  // business-wide holidays head the columns; a location's own show on its people's rows
  const allHols = await db.select({ day: s.hrHolidays.day, name: s.hrHolidays.name }).from(s.hrHolidays)
    .where(and(eq(s.hrHolidays.businessId, bid), isNull(s.hrHolidays.deletedAt), isNull(s.hrHolidays.locationId), sql`${s.hrHolidays.day} between ${from}::date and ${to}::date`));
  const colHol = new Map(allHols.map((h) => [iso(h.day)!, h.name]));
  return {
    month, today: today(session),
    days: days(from, to).map((d) => ({ day: d, dow: new Date(`${d}T00:00:00Z`).getUTCDay(), holiday: colHol.get(d) ?? null })),
    people: people.map((p) => {
      const c = cals.get(Number(p.id))!;
      const a = iso(p.joined_on) && iso(p.joined_on)! > from ? iso(p.joined_on)! : from;
      const b = iso(p.left_on) && iso(p.left_on)! < to ? iso(p.left_on)! : to;
      return {
        userId: Number(p.id), name: p.name, designation: p.designation, locationId: c.locationId, weekOff: c.weekOff, joinedOn: iso(p.joined_on), leftOn: iso(p.left_on),
        cells: Object.fromEntries(c.raw), totals: summarise(c, a, b, hoursPerDay.get(Number(p.id)) ?? 8).summary, holidays: [...c.holidays.keys()],
      };
    }),
    leaveTypes: types, locations: locs,
  };
}

// ───────────────────────────── marking days ─────────────────────────────

async function assertStaff(tx: Db, bid: number, userId: number) {
  const [u] = await tx.select({ id: s.users.id, name: sql<string>`trim(${s.users.firstName} || ' ' || coalesce(${s.users.lastName}, ''))` }).from(s.users)
    .where(and(eq(s.users.id, userId), eq(s.users.businessId, bid), isNull(s.users.deletedAt)));
  if (!u) throw new AppError("That staff member was not found");
  return u;
}
async function leaveType(tx: Db, bid: number, id: number) {
  const [t] = await tx.select().from(s.hrLeaveTypes).where(and(eq(s.hrLeaveTypes.id, id), eq(s.hrLeaveTypes.businessId, bid), isNull(s.hrLeaveTypes.deletedAt)));
  if (!t) throw new AppError("Pick a leave type", "leaveTypeId");
  return t;
}
/** A day already paid in a payroll run that isn't cancelled can't be changed (its pay is posted). */
async function assertNotPaid(tx: Db, bid: number, userId: number, from: string, to: string) {
  const [r] = await tx.execute<{ run_no: string }>(sql`select r.run_no from payroll_lines l join payroll_runs r on r.id = l.run_id
     where l.business_id = ${bid} and l.user_id = ${userId} and l.cancelled_at is null and r.status <> 'draft' and r.period_from <= ${to}::date and r.period_to >= ${from}::date limit 1`);
  if (r) throw new AppError(`That day is in payroll run ${r.run_no}, already approved — cancel the run to change it`);
}

export type DayInput = {
  userId: number; day: string; status: AttendanceStatus | "clear";
  hours: number | null; overtimeHours: number; inAt: string | null; outAt: string | null; note: string | null; leaveTypeId: number | null;
};

/** Set (or clear) one person's day. A plain worked working day keeps no row: unmarked = worked. */
export async function setDayTx(tx: Tx, session: Session, input: DayInput) {
  const bid = session.business!.id;
  await assertStaff(tx, bid, input.userId);
  await assertNotPaid(tx, bid, input.userId, input.day, input.day);
  const [cur] = await tx.select().from(s.hrAttendance).where(and(eq(s.hrAttendance.businessId, bid), eq(s.hrAttendance.userId, input.userId), eq(s.hrAttendance.day, input.day))).for("update");
  if (cur?.leaveRequestId && input.status !== "leave" && !(cur.status === "half" && input.status === "half"))
    throw new AppError("This day is booked leave — cancel the leave under Leave to change it");
  const cal = (await calendars(tx, bid, [input.userId], input.day, input.day)).get(input.userId)!;
  const extras = input.hours != null || input.overtimeHours > 0 || input.inAt || input.outAt || input.note;
  if (input.status === "leave" && !input.leaveTypeId) throw new AppError("Pick the leave", "leaveTypeId");
  if (input.leaveTypeId) await leaveType(tx, bid, input.leaveTypeId);
  const plain = input.status === "clear" || (input.status === "present" && !isOff(cal, input.day) && !extras);
  if (plain) {
    if (cur) await tx.delete(s.hrAttendance).where(eq(s.hrAttendance.id, cur.id));
    return { userId: input.userId, day: input.day, cleared: true };
  }
  const values = {
    status: input.status as AttendanceStatus, leaveTypeId: input.status === "leave" || input.status === "half" ? input.leaveTypeId : null,
    leaveRequestId: cur?.leaveRequestId ?? null,
    hours: input.hours == null ? null : String(input.hours), overtimeHours: String(input.overtimeHours || 0),
    inAt: input.inAt ? new Date(input.inAt) : null, outAt: input.outAt ? new Date(input.outAt) : null, note: input.note, updatedBy: session.user.id, updatedAt: new Date(),
  };
  if (cur) await tx.update(s.hrAttendance).set({ ...values, source: cur.source === "leave" ? "leave" : "grid" }).where(eq(s.hrAttendance.id, cur.id));
  else await tx.insert(s.hrAttendance).values({ ...values, businessId: bid, userId: input.userId, day: input.day, source: "grid" });
  return { userId: input.userId, day: input.day, cleared: false };
}

/** Mark one day for several people at once (a day-number click, "Everyone worked today"). Booked leave is left alone. */
export async function markDayTx(tx: Tx, session: Session, input: { day: string; userIds: number[]; status: "present" | "absent" | "half" | "clear" }) {
  const bid = session.business!.id;
  let n = 0;
  for (const userId of [...new Set(input.userIds)]) {
    const [cur] = await tx.select({ req: s.hrAttendance.leaveRequestId }).from(s.hrAttendance).where(and(eq(s.hrAttendance.businessId, bid), eq(s.hrAttendance.userId, userId), eq(s.hrAttendance.day, input.day)));
    if (cur?.req) continue;
    const [paid] = await tx.execute<{ x: number }>(sql`select 1 as x from payroll_lines l join payroll_runs r on r.id = l.run_id where l.business_id = ${bid} and l.user_id = ${userId}
       and l.cancelled_at is null and r.status <> 'draft' and r.period_from <= ${input.day}::date and r.period_to >= ${input.day}::date limit 1`);
    if (paid) continue;
    // "everyone worked": a plain worked day, even on a day off only when someone marks it so
    const cal = (await calendars(tx, bid, [userId], input.day, input.day)).get(userId);
    if (!cal) continue;
    const status = input.status === "present" && isOff(cal, input.day) ? "clear" : input.status;
    await setDayTx(tx, session, { userId, day: input.day, status, hours: null, overtimeHours: 0, inAt: null, outAt: null, note: null, leaveTypeId: null });
    n++;
  }
  return { day: input.day, marked: n };
}

/** Week-off days for one person or many (missing HR profiles are made). */
export async function setWeekOffTx(tx: Tx, session: Session, input: { userIds: number[]; days: number[] }) {
  const bid = session.business!.id;
  const d = [...new Set(input.days)].filter((x) => x >= 0 && x <= 6).sort();
  if (d.length > 6) throw new AppError("Leave at least one working day a week");
  const ids = [...new Set(input.userIds)];
  const ok = await tx.select({ id: s.users.id }).from(s.users).where(and(eq(s.users.businessId, bid), inArray(s.users.id, ids.length ? ids : [0]), isNull(s.users.deletedAt)));
  if (ok.length !== ids.length || !ids.length) throw new AppError("Pick staff members");
  for (const { id } of ok)
    await tx.insert(s.staffProfiles).values({ businessId: bid, userId: id, weekOffDays: d })
      .onConflictDoUpdate({ target: s.staffProfiles.userId, set: { weekOffDays: d, updatedAt: new Date() } });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "staff_week_off", entityId: ids[0]!, action: "updated", changes: { people: ids.length, days: d } });
  return { people: ids.length };
}

// ───────────────────────────── leave ─────────────────────────────

const yearOf = (d: string) => Number(d.slice(0, 4));

/** Working days a leave takes for this person (their week-offs and holidays skipped). */
async function leaveDays(tx: Db, bid: number, userId: number, from: string, to: string, halfDay: boolean) {
  const c = (await calendars(tx, bid, [userId], from, to)).get(userId)!;
  return workingDays(c, from, to, halfDay);
}

export type LeaveBalance = {
  userId: number; leaveTypeId: number; name: string; paid: boolean; limited: boolean;
  entitled: number; carried: number; taken: number; pending: number; left: number | null; customised: boolean; notes: string | null;
};

/**
 * Balances for a calendar year. Given = their own figure or the type's days a year; carried = their own figure or
 * last year's unused days up to the type's carry-over (last year counts its own carried figure, not further back) —
 * only when they joined and the type existed before this year (no joining date = no carry-over unless typed).
 */
export async function leaveBalances(db: Db, bid: number, year: number, userIds: number[]): Promise<LeaveBalance[]> {
  if (!userIds.length) return [];
  const idList = sql.join(userIds.map((i) => sql`${i}`), sql`, `);
  const [types, rows, used, profs] = await Promise.all([
    db.select().from(s.hrLeaveTypes).where(and(eq(s.hrLeaveTypes.businessId, bid), isNull(s.hrLeaveTypes.deletedAt))).orderBy(asc(s.hrLeaveTypes.sortOrder), asc(s.hrLeaveTypes.name)),
    db.select().from(s.staffLeaveBalances).where(and(eq(s.staffLeaveBalances.businessId, bid), inArray(s.staffLeaveBalances.userId, userIds), inArray(s.staffLeaveBalances.year, [year, year - 1]))),
    db.execute<{ uid: number; tid: number; y: number; taken: string; pending: string }>(sql`
      select user_id as uid, leave_type_id as tid, extract(year from from_day)::int as y,
             coalesce(sum(days) filter (where status = 'approved'), 0) as taken, coalesce(sum(days) filter (where status = 'pending'), 0) as pending
        from hr_leave_requests where business_id = ${bid} and user_id in (${idList}) and from_day >= ${`${year - 1}-01-01`}::date and from_day <= ${`${year}-12-31`}::date
       group by 1, 2, 3`),
    db.select({ userId: s.staffProfiles.userId, joinedOn: s.staffProfiles.joinedOn }).from(s.staffProfiles).where(and(eq(s.staffProfiles.businessId, bid), inArray(s.staffProfiles.userId, userIds))),
  ]);
  const start = `${year}-01-01`;
  const row = (u: number, t: number, y: number) => rows.find((r) => r.userId === u && r.leaveTypeId === t && r.year === y);
  const usedIn = (u: number, t: number, y: number) => used.find((r) => Number(r.uid) === u && Number(r.tid) === t && Number(r.y) === y);
  const out: LeaveBalance[] = [];
  for (const u of userIds) for (const t of types) {
    const limited = t.daysPerYear != null, own = row(u, t.id, year), prev = row(u, t.id, year - 1), uy = usedIn(u, t.id, year), up = usedIn(u, t.id, year - 1);
    const per = Number(t.daysPerYear ?? 0);
    const entitled = own?.entitled != null ? Number(own.entitled) : per;
    let carried = 0;
    if (own?.carried != null) carried = Number(own.carried);
    // only from a year they worked here and the type existed (not into the first year of either)
    else if (limited && Number(t.carryMax) > 0 && t.createdAt.toISOString().slice(0, 10) < start && (iso(profs.find((p) => p.userId === u)?.joinedOn) ?? start) < start) {
      const lastLeft = (prev?.entitled != null ? Number(prev.entitled) : per) + (prev?.carried != null ? Number(prev.carried) : 0) - Number(up?.taken ?? 0);
      carried = Math.max(0, Math.min(Number(t.carryMax), lastLeft));
    }
    const taken = Number(uy?.taken ?? 0), pending = Number(uy?.pending ?? 0);
    out.push({ userId: u, leaveTypeId: t.id, name: t.name, paid: t.paid, limited, entitled, carried, taken, pending,
      left: limited ? new Decimal(entitled).plus(carried).minus(taken).toNumber() : null, customised: !!own, notes: own?.notes ?? null });
  }
  return out;
}

export type BookLeaveInput = { userId: number; leaveTypeId: number; fromDay: string; toDay: string; halfDay: boolean; reason: string | null; approve: boolean };

/** Book leave (a request, or approved at once). Counts working days; a limited type can't go below 0 with pending ones counted. */
export async function bookLeaveTx(tx: Tx, session: Session, input: BookLeaveInput) {
  const bid = session.business!.id;
  const u = await assertStaff(tx, bid, input.userId);
  const t = await leaveType(tx, bid, input.leaveTypeId);
  if (input.toDay < input.fromDay) throw new AppError("The leave ends before it starts", "toDay");
  if (yearOf(input.fromDay) !== yearOf(input.toDay)) throw new AppError("Book each year's leave on its own (split it at 31 December)", "toDay");
  const halfDay = input.halfDay && input.fromDay === input.toDay;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('leave:' || ${bid} || ':' || ${input.userId}))`);
  const [clash] = await tx.select({ id: s.hrLeaveRequests.id, from: s.hrLeaveRequests.fromDay }).from(s.hrLeaveRequests)
    .where(and(eq(s.hrLeaveRequests.businessId, bid), eq(s.hrLeaveRequests.userId, input.userId), inArray(s.hrLeaveRequests.status, ["pending", "approved"]),
      sql`${s.hrLeaveRequests.fromDay} <= ${input.toDay}::date and ${s.hrLeaveRequests.toDay} >= ${input.fromDay}::date`)).limit(1);
  if (clash) throw new AppError(`${u.name} already has leave booked on some of these days`, "fromDay");
  const n = await leaveDays(tx, bid, input.userId, input.fromDay, input.toDay, halfDay);
  if (n <= 0) throw new AppError("Those are all days off for them — no leave needed", "toDay");
  if (t.daysPerYear != null) {
    const b = (await leaveBalances(tx, bid, yearOf(input.fromDay), [input.userId])).find((x) => x.leaveTypeId === t.id)!;
    const free = (b.left ?? 0) - b.pending;
    if (n > free) throw new AppError(`${u.name} has ${free} ${t.name.toLowerCase()} day${free === 1 ? "" : "s"} left this year — this takes ${n}`, "toDay");
  }
  const [r] = await tx.insert(s.hrLeaveRequests).values({ businessId: bid, userId: input.userId, leaveTypeId: t.id, fromDay: input.fromDay, toDay: input.toDay, halfDay,
    days: String(n), reason: input.reason, createdBy: session.user.id }).returning({ id: s.hrLeaveRequests.id });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "leave_request", entityId: r!.id, action: "created", changes: { userId: input.userId, type: t.name, from: input.fromDay, to: input.toDay, days: n } });
  if (input.approve) await decideLeaveTx(tx, session, r!.id, "approved", null);
  return { id: r!.id, days: n, approved: input.approve };
}

async function lockLeave(tx: Tx, bid: number, id: number) {
  const [r] = await tx.select().from(s.hrLeaveRequests).where(and(eq(s.hrLeaveRequests.id, id), eq(s.hrLeaveRequests.businessId, bid))).for("update");
  if (!r) throw new AppError("That leave was not found");
  return { ...r, fromDay: iso(r.fromDay)!, toDay: iso(r.toDay)! };
}

/** Approve (fills the grid: each working day becomes leave, or a half day) or reject a waiting request. */
export async function decideLeaveTx(tx: Tx, session: Session, id: number, decision: "approved" | "rejected", note: string | null) {
  const bid = session.business!.id;
  const r = await lockLeave(tx, bid, id);
  if (r.status !== "pending") throw new AppError(`This leave is already ${r.status}`);
  if (decision === "approved") {
    await assertNotPaid(tx, bid, r.userId, r.fromDay, r.toDay);
    const c = (await calendars(tx, bid, [r.userId], r.fromDay, r.toDay)).get(r.userId)!;
    for (const d of days(r.fromDay, r.toDay)) {
      if (isOff(c, d)) continue;
      const status: AttendanceStatus = r.halfDay ? "half" : "leave";
      await tx.insert(s.hrAttendance).values({ businessId: bid, userId: r.userId, day: d, status, leaveTypeId: r.leaveTypeId, leaveRequestId: r.id, source: "leave", updatedBy: session.user.id })
        .onConflictDoUpdate({ target: [s.hrAttendance.businessId, s.hrAttendance.userId, s.hrAttendance.day], set: { status, leaveTypeId: r.leaveTypeId, leaveRequestId: r.id, source: "leave", updatedBy: session.user.id, updatedAt: new Date() } });
    }
  }
  await tx.update(s.hrLeaveRequests).set({ status: decision, decidedBy: session.user.id, decidedAt: new Date(), decisionNote: note, updatedAt: new Date() }).where(eq(s.hrLeaveRequests.id, id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "leave_request", entityId: id, action: decision, changes: { note } });
  return { id, userId: r.userId, status: decision as LeaveStatus };
}

/** Cancel a waiting or approved leave; its days go back to ordinary (clock times on them stay as a worked day). */
export async function cancelLeaveTx(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const r = await lockLeave(tx, bid, id);
  if (r.status !== "pending" && r.status !== "approved") throw new AppError(`This leave is already ${r.status}`);
  if (r.status === "approved") {
    await assertNotPaid(tx, bid, r.userId, r.fromDay, r.toDay);
    await tx.delete(s.hrAttendance).where(and(eq(s.hrAttendance.businessId, bid), eq(s.hrAttendance.leaveRequestId, id), isNull(s.hrAttendance.inAt)));
    await tx.update(s.hrAttendance).set({ status: "present", leaveTypeId: null, leaveRequestId: null, source: "clock", updatedAt: new Date() })
      .where(and(eq(s.hrAttendance.businessId, bid), eq(s.hrAttendance.leaveRequestId, id)));
  }
  await tx.update(s.hrLeaveRequests).set({ status: "cancelled", decidedBy: session.user.id, decidedAt: new Date(), updatedAt: new Date() }).where(eq(s.hrLeaveRequests.id, id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "leave_request", entityId: id, action: "cancelled", changes: {} });
  return { id, userId: r.userId };
}

/** Change one person's given / carried days for a type and year (blank = back to the type's own). */
export async function setBalanceTx(tx: Tx, session: Session, input: { userId: number; leaveTypeId: number; year: number; entitled: number | null; carried: number | null; notes: string | null }) {
  const bid = session.business!.id;
  await assertStaff(tx, bid, input.userId);
  await leaveType(tx, bid, input.leaveTypeId);
  const set = { entitled: input.entitled == null ? null : String(input.entitled), carried: input.carried == null ? null : String(input.carried), notes: input.notes, updatedAt: new Date() };
  if (input.entitled == null && input.carried == null && !input.notes)
    await tx.delete(s.staffLeaveBalances).where(and(eq(s.staffLeaveBalances.businessId, bid), eq(s.staffLeaveBalances.userId, input.userId), eq(s.staffLeaveBalances.leaveTypeId, input.leaveTypeId), eq(s.staffLeaveBalances.year, input.year)));
  else await tx.insert(s.staffLeaveBalances).values({ businessId: bid, userId: input.userId, leaveTypeId: input.leaveTypeId, year: input.year, ...set })
    .onConflictDoUpdate({ target: [s.staffLeaveBalances.businessId, s.staffLeaveBalances.userId, s.staffLeaveBalances.leaveTypeId, s.staffLeaveBalances.year], set });
  return { userId: input.userId };
}

export type LeaveRequestRow = {
  id: number; userId: number; name: string; typeName: string; paid: boolean; fromDay: string; toDay: string; halfDay: boolean; days: number;
  reason: string | null; status: LeaveStatus; decidedByName: string | null; decidedAt: string | null; decisionNote: string | null; createdAt: string;
};

/** Leave requests: waiting first, then the newest. */
export async function listLeave(session: Session, q: { status?: string | null; userId?: number | null; year?: number | null; limit?: number } = {}): Promise<LeaveRequestRow[]> {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const rows = await db.execute<{ id: number; user_id: number; name: string; type_name: string; paid: boolean; from_day: string; to_day: string; half_day: boolean; days: string; reason: string | null; status: LeaveStatus; by_name: string | null; decided_at: string | null; decision_note: string | null; created_at: string }>(sql`
    select r.id, r.user_id, trim(u.first_name || ' ' || coalesce(u.last_name, '')) as name, t.name as type_name, t.paid, r.from_day::text, r.to_day::text, r.half_day, r.days,
           r.reason, r.status, trim(b.first_name || ' ' || coalesce(b.last_name, '')) as by_name, r.decided_at, r.decision_note, r.created_at
      from hr_leave_requests r join users u on u.id = r.user_id join hr_leave_types t on t.id = r.leave_type_id left join users b on b.id = r.decided_by
     where r.business_id = ${bid}
       ${q.status ? sql`and r.status = ${q.status}` : sql``}
       ${q.userId ? sql`and r.user_id = ${q.userId}` : sql``}
       ${q.year ? sql`and extract(year from r.from_day) = ${q.year}` : sql``}
     order by (r.status = 'pending') desc, r.from_day desc, r.id desc limit ${q.limit ?? 200}`);
  return rows.map((r) => ({ id: Number(r.id), userId: Number(r.user_id), name: r.name, typeName: r.type_name, paid: r.paid, fromDay: r.from_day, toDay: r.to_day, halfDay: r.half_day,
    days: Number(r.days), reason: r.reason, status: r.status, decidedByName: r.by_name, decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null, decisionNote: r.decision_note, createdAt: new Date(r.created_at).toISOString() }));
}

/** The Leave page's balances tab: everyone still working, every type, for a year. */
export async function balancesFor(session: Session, year: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const people = await staffIn(db, bid, `${year}-01-01`, `${year}-12-31`, null);
  return { people: people.map((p) => ({ userId: Number(p.id), name: p.name, designation: p.designation })), balances: await leaveBalances(db, bid, year, people.map((p) => Number(p.id))) };
}

/** Staff page Leave card: this year's balances, upcoming and waiting leave, week-offs. */
export async function staffLeave(session: Session, userId: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const day = today(session), year = yearOf(day);
  const [balances, reqs, [p]] = await Promise.all([
    leaveBalances(db, bid, year, [userId]),
    listLeave(session, { userId, limit: 30 }),
    db.select({ weekOff: s.staffProfiles.weekOffDays }).from(s.staffProfiles).where(and(eq(s.staffProfiles.businessId, bid), eq(s.staffProfiles.userId, userId))),
  ]);
  return { year, balances, upcoming: reqs.filter((r) => (r.status === "pending" || r.status === "approved") && r.toDay >= day).slice(0, 6), weekOff: (p?.weekOff ?? []).map(Number) };
}

/** Pickers for Book leave: staff and leave types. */
export async function leaveOptions(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id; const day = today(session);
  const [people, types] = await Promise.all([
    staffIn(db, bid, day, day, null),
    db.select({ id: s.hrLeaveTypes.id, name: s.hrLeaveTypes.name, paid: s.hrLeaveTypes.paid, limited: sql<boolean>`${s.hrLeaveTypes.daysPerYear} is not null` }).from(s.hrLeaveTypes)
      .where(and(eq(s.hrLeaveTypes.businessId, bid), isNull(s.hrLeaveTypes.deletedAt))).orderBy(asc(s.hrLeaveTypes.sortOrder), asc(s.hrLeaveTypes.name)),
  ]);
  return { people: people.map((p) => ({ id: Number(p.id), name: p.name })), types };
}

/** Book leave preview: working days it takes and the balance before / after. */
export async function leavePreview(session: Session, input: { userId: number; leaveTypeId: number; fromDay: string; toDay: string; halfDay: boolean }) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  if (input.toDay < input.fromDay || yearOf(input.fromDay) !== yearOf(input.toDay)) return null;
  const n = await leaveDays(db, bid, input.userId, input.fromDay, input.toDay, input.halfDay && input.fromDay === input.toDay);
  const b = (await leaveBalances(db, bid, yearOf(input.fromDay), [input.userId])).find((x) => x.leaveTypeId === input.leaveTypeId) ?? null;
  return { days: n, left: b?.left == null ? null : b.left - b.pending, after: b?.left == null ? null : b.left - b.pending - n, pending: b?.pending ?? 0 };
}

// ───────────────────────────── clock in / out (top bar) ─────────────────────────────

export async function myClock(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [r] = await db.select({ inAt: s.hrAttendance.inAt, outAt: s.hrAttendance.outAt }).from(s.hrAttendance)
    .where(and(eq(s.hrAttendance.businessId, bid), eq(s.hrAttendance.userId, session.user.id), eq(s.hrAttendance.day, today(session))));
  return { inAt: r?.inAt?.toISOString() ?? null, outAt: r?.outAt?.toISOString() ?? null };
}

/** Clock in (today becomes a worked day with the time) or out (hours = out − in). Clocking in again after out starts over. */
export async function clockTx(tx: Tx, session: Session, dir: "in" | "out") {
  const bid = session.business!.id, uid = session.user.id, day = today(session), now = new Date();
  const [cur] = await tx.select().from(s.hrAttendance).where(and(eq(s.hrAttendance.businessId, bid), eq(s.hrAttendance.userId, uid), eq(s.hrAttendance.day, day))).for("update");
  if (dir === "in") {
    if (cur?.inAt && !cur.outAt) throw new AppError("You are already clocked in");
    if (cur?.status === "leave") throw new AppError("You are on leave today — ask to cancel it first");
    if (cur) await tx.update(s.hrAttendance).set({ status: cur.status === "absent" ? "present" : cur.status, inAt: now, outAt: null, hours: null, source: cur.source === "leave" ? "leave" : "clock", updatedBy: uid, updatedAt: now }).where(eq(s.hrAttendance.id, cur.id));
    else await tx.insert(s.hrAttendance).values({ businessId: bid, userId: uid, day, status: "present", inAt: now, source: "clock", updatedBy: uid });
    return { inAt: now.toISOString(), outAt: null };
  }
  if (!cur?.inAt || cur.outAt) throw new AppError("Clock in first");
  const hours = new Decimal(now.getTime() - cur.inAt.getTime()).div(3_600_000).toDecimalPlaces(2);
  await tx.update(s.hrAttendance).set({ outAt: now, hours: hours.toFixed(2), updatedBy: uid, updatedAt: now }).where(eq(s.hrAttendance.id, cur.id));
  return { inAt: cur.inAt.toISOString(), outAt: now.toISOString(), hours: hours.toNumber() };
}

export const canMarkAttendance = (session: Session) => can(session, "hrm.attendance.manage");

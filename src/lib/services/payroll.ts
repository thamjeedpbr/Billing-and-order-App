import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import type { PayBasis, PayCycle, DayRule, PayrollStatus, PayPart, BenefitKind, AttendanceSummary } from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { assertServerSession, can, type Session } from "@/lib/auth/session";
import { assertAccountsMine, payingBranch } from "@/lib/auth/locations";
import { logEvent } from "@/lib/db/log";
import { calcPay, dayCount, type AllowanceIn, type ItemIn, type PayRow } from "@/lib/payroll-calc";
import { nextNumber } from "./numbering";
import { createExpenseTx } from "./expense-post";
import { cancelExpenseTx } from "./expense-cancel";
import { applyStaffAdvance, staffAdvanceOpen } from "./money-post";
import { refreshPaid } from "./documents";
import { createJournalTx } from "./journal-post";
import { paymentMethodsFor } from "./sale-post";
import { openRegisterFor } from "./register";
import { addMonths, today } from "./hrm";
import { calendars, attendancePay } from "./attendance";
import { payFigures } from "@/lib/attendance-calc";
import { deductionContext } from "./deductions";
import type { Tx } from "./stock";
import { atLocalDate } from "@/lib/dates";
import { assertDayOpen } from "./day-lock";
import { assertOpenPeriod } from "./period-lock";

/**
 * docs/32 §5 + §7 — Staff & HR, phase H2: what each person is paid (effective-dated pay rows, fixed extras and
 * deductions), their benefits (allowances paid with salary, entitlements like a yearly ticket, insurance cover), and
 * payroll runs. Approving a run posts one unpaid salary expense "for" each person — Dr salary head, Cr their staff
 * ledger, the same posting as Post salaries — and sets off their advance; paying it settles that salary. The maths is
 * in lib/payroll-calc.ts. Not a "use server" file: actions live in payroll-actions.ts.
 */

type Db = Awaited<ReturnType<typeof getDb>> | Tx;
const iso = (v: unknown) => (v == null || v === "" ? null : String(v).slice(0, 10));
const nameSql = sql<string>`trim(${s.users.firstName} || ' ' || coalesce(${s.users.lastName}, ''))`;

async function assertPerson(tx: Db, bid: number, userId: number) {
  const [u] = await tx.select({ id: s.users.id, name: nameSql, isSuperAdmin: s.users.isSuperAdmin, defaultLocationId: s.users.defaultLocationId })
    .from(s.users).where(and(eq(s.users.id, userId), eq(s.users.businessId, bid), isNull(s.users.deletedAt)));
  if (!u || u.isSuperAdmin) throw new AppError("That staff member was not found");
  return u;
}

/** An expense head by name: the first that exists, else the first name is added. */
async function categoryByName(tx: Tx, bid: number, names: string[]) {
  for (const n of names) {
    const [c] = await tx.select({ id: s.expenseCategories.id }).from(s.expenseCategories).where(and(eq(s.expenseCategories.businessId, bid), sql`lower(${s.expenseCategories.name}) = lower(${n})`, isNull(s.expenseCategories.deletedAt))).limit(1);
    if (c) return c.id;
  }
  const [c] = await tx.insert(s.expenseCategories).values({ businessId: bid, name: names[0]! }).returning({ id: s.expenseCategories.id });
  return c!.id;
}
async function ownCategory(tx: Tx, bid: number, id: number | null | undefined) {
  if (id == null) return null;
  const [c] = await tx.select({ id: s.expenseCategories.id }).from(s.expenseCategories).where(and(eq(s.expenseCategories.id, id), eq(s.expenseCategories.businessId, bid)));
  if (!c) throw new AppError("Pick a valid expense head", "salaryCategoryId");
  return c.id;
}
export const SALARY_HEADS = ["Salaries & wages", "Salary", "Salaries"];

// ───────────────────────────── pay rows ─────────────────────────────

export type PayInput = {
  userId: number; effectiveFrom: string; basis: PayBasis; rate: number; payCycle: PayCycle; hoursPerDay: number; dayRule: DayRule;
  overtimeRate: number | null; advanceRecovery: number | null; salaryCategoryId: number | null; notes: string | null;
};

/** A pay change from a date. The same date again corrects that row; an earlier run already posted keeps what it paid. */
export async function savePayTx(tx: Tx, session: Session, input: PayInput) {
  const bid = session.business!.id;
  const u = await assertPerson(tx, bid, input.userId);
  if (!(input.rate >= 0)) throw new AppError("Rate can't be below 0", "rate");
  if (!(input.hoursPerDay > 0 && input.hoursPerDay <= 24)) throw new AppError("Hours a day must be between 1 and 24", "hoursPerDay");
  const values = {
    basis: input.basis, rate: new Decimal(input.rate).toFixed(4), payCycle: input.payCycle, hoursPerDay: String(input.hoursPerDay), dayRule: input.dayRule,
    overtimeRate: input.overtimeRate == null ? null : new Decimal(input.overtimeRate).toFixed(4), advanceRecovery: input.advanceRecovery == null ? null : new Decimal(input.advanceRecovery).toFixed(4),
    salaryCategoryId: await ownCategory(tx, bid, input.salaryCategoryId), notes: input.notes,
  };
  const [row] = await tx.insert(s.staffPay).values({ businessId: bid, userId: input.userId, effectiveFrom: input.effectiveFrom, createdBy: session.user.id, ...values })
    .onConflictDoUpdate({ target: [s.staffPay.businessId, s.staffPay.userId, s.staffPay.effectiveFrom], set: { ...values, updatedAt: new Date() } }).returning({ id: s.staffPay.id });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "staff_pay", entityId: row!.id, action: "saved", changes: { staff: u.name, from: input.effectiveFrom, basis: input.basis, rate: input.rate, cycle: input.payCycle } });
  return { id: row!.id };
}

export async function removePayTx(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const [r] = await tx.delete(s.staffPay).where(and(eq(s.staffPay.id, id), eq(s.staffPay.businessId, bid))).returning({ userId: s.staffPay.userId, effectiveFrom: s.staffPay.effectiveFrom });
  if (!r) throw new AppError("That pay row was not found");
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "staff_pay", entityId: id, action: "deleted", changes: { userId: r.userId, from: r.effectiveFrom } });
  return { userId: r.userId };
}

export type PayItemInput = { userId: number; kind: "earning" | "deduction"; name: string; amount: number; startsOn: string | null; endsOn: string | null; active: boolean };

export async function savePayItemTx(tx: Tx, session: Session, id: number | null, input: PayItemInput) {
  const bid = session.business!.id;
  await assertPerson(tx, bid, input.userId);
  if (!(input.amount > 0)) throw new AppError("Amount must be more than 0", "amount");
  if (input.startsOn && input.endsOn && input.endsOn < input.startsOn) throw new AppError("The end can't be before the start", "endsOn");
  const values = { kind: input.kind, name: input.name, amount: new Decimal(input.amount).toFixed(4), startsOn: input.startsOn, endsOn: input.endsOn, active: input.active };
  if (id) {
    const [r] = await tx.update(s.staffPayItems).set({ ...values, updatedAt: new Date() }).where(and(eq(s.staffPayItems.id, id), eq(s.staffPayItems.businessId, bid), eq(s.staffPayItems.userId, input.userId), isNull(s.staffPayItems.deletedAt))).returning({ id: s.staffPayItems.id });
    if (!r) throw new AppError("That item was not found");
    return { id };
  }
  const [r] = await tx.insert(s.staffPayItems).values({ businessId: bid, userId: input.userId, createdBy: session.user.id, ...values }).returning({ id: s.staffPayItems.id });
  return { id: r!.id };
}

export async function removePayItemTx(tx: Tx, session: Session, id: number) {
  const [r] = await tx.update(s.staffPayItems).set({ deletedAt: new Date() }).where(and(eq(s.staffPayItems.id, id), eq(s.staffPayItems.businessId, session.business!.id), isNull(s.staffPayItems.deletedAt))).returning({ userId: s.staffPayItems.userId });
  if (!r) throw new AppError("That item was not found");
  return { userId: r.userId };
}

// ───────────────────────────── benefits ─────────────────────────────

export type BenefitInput = {
  userId: number; benefitTypeId: number; amount: number | null; provider: string | null; policyNo: string | null; coverAmount: number | null;
  startsOn: string | null; endsOn: string | null; nextDueOn: string | null; active: boolean; notes: string | null;
};

async function benefitType(tx: Db, bid: number, id: number) {
  const [t] = await tx.select().from(s.hrBenefitTypes).where(and(eq(s.hrBenefitTypes.id, id), eq(s.hrBenefitTypes.businessId, bid), isNull(s.hrBenefitTypes.deletedAt)));
  if (!t) throw new AppError("Pick the benefit", "benefitTypeId");
  return t;
}

/** Give a person a benefit with their own amount and dates. An entitlement's first due date defaults to joining + N months. */
export async function saveBenefitTx(tx: Tx, session: Session, id: number | null, input: BenefitInput) {
  const bid = session.business!.id;
  await assertPerson(tx, bid, input.userId);
  const t = await benefitType(tx, bid, input.benefitTypeId);
  if (t.kind === "allowance" && !(input.amount != null && input.amount > 0)) throw new AppError(t.calc === "percent_of_basic" ? "What percent of basic?" : "How much a month?", "amount");
  if (t.kind === "allowance" && t.calc === "percent_of_basic" && input.amount! > 100) throw new AppError("A percent can't be more than 100", "amount");
  if (t.kind === "cover" && !input.endsOn) throw new AppError("When does the cover end?", "endsOn");
  if (input.startsOn && input.endsOn && input.endsOn < input.startsOn) throw new AppError("The end can't be before the start", "endsOn");
  let nextDueOn = input.nextDueOn;
  if (t.kind === "entitlement" && !nextDueOn) {
    const [p] = await tx.select({ joinedOn: s.staffProfiles.joinedOn }).from(s.staffProfiles).where(eq(s.staffProfiles.userId, input.userId));
    nextDueOn = addMonths(iso(p?.joinedOn) ?? today(session), t.everyMonths ?? 12);
  }
  const values = {
    benefitTypeId: t.id, amount: input.amount == null ? null : new Decimal(input.amount).toFixed(4), provider: input.provider, policyNo: input.policyNo,
    coverAmount: input.coverAmount == null ? null : new Decimal(input.coverAmount).toFixed(4), startsOn: input.startsOn, endsOn: input.endsOn,
    nextDueOn: t.kind === "entitlement" ? nextDueOn : null, active: input.active, notes: input.notes,
  };
  if (id) {
    const [cur] = await tx.select().from(s.staffBenefits).where(and(eq(s.staffBenefits.id, id), eq(s.staffBenefits.businessId, bid), eq(s.staffBenefits.userId, input.userId), isNull(s.staffBenefits.deletedAt))).for("update");
    if (!cur) throw new AppError("That benefit was not found");
    // a new expiry / due date is a new alert: the daily digest sends it again
    const moved = cur.endsOn !== values.endsOn || cur.nextDueOn !== values.nextDueOn;
    await tx.update(s.staffBenefits).set({ ...values, ...(moved ? { notified: {} } : {}), updatedAt: new Date() }).where(eq(s.staffBenefits.id, id));
    return { id };
  }
  const [r] = await tx.insert(s.staffBenefits).values({ businessId: bid, userId: input.userId, createdBy: session.user.id, ...values }).returning({ id: s.staffBenefits.id });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "staff_benefit", entityId: r!.id, action: "created", changes: { userId: input.userId, type: t.name } });
  return { id: r!.id };
}

export async function removeBenefitTx(tx: Tx, session: Session, id: number) {
  const [r] = await tx.update(s.staffBenefits).set({ deletedAt: new Date() }).where(and(eq(s.staffBenefits.id, id), eq(s.staffBenefits.businessId, session.business!.id), isNull(s.staffBenefits.deletedAt))).returning({ userId: s.staffBenefits.userId });
  if (!r) throw new AppError("That benefit was not found");
  return { userId: r.userId };
}

export type BenefitUseInput = {
  staffBenefitId: number; usedOn: string; amount: number | null; notes: string | null;
  /** paid now (a ticket bought, a premium paid): an expense "for" the person */
  pay: { paymentMethodId: number; accountId: number | null; locationId: number | null } | null;
  /** cover renewed: the new policy dates */
  renew: { startsOn: string | null; endsOn: string } | null;
};

/**
 * A ticket given, a premium paid: recorded on the benefit, its cost an expense for the person (category from the
 * benefit type, else "Staff benefits"). An entitlement's next due date moves on by N months from this one; a cover
 * renewed takes its new dates.
 */
export async function useBenefitTx(tx: Tx, session: Session, input: BenefitUseInput) {
  const bid = session.business!.id;
  const [b] = await tx.select().from(s.staffBenefits).where(and(eq(s.staffBenefits.id, input.staffBenefitId), eq(s.staffBenefits.businessId, bid), isNull(s.staffBenefits.deletedAt))).for("update");
  if (!b) throw new AppError("That benefit was not found");
  const t = await benefitType(tx, bid, b.benefitTypeId);
  if (t.kind === "allowance") throw new AppError("An allowance is paid with salary in the payroll run");
  const u = await assertPerson(tx, bid, b.userId);
  let expenseDocumentId: number | null = null;
  if (input.amount != null && input.amount > 0 && input.pay) {
    if (!can(session, "expense.create")) throw new AppError("You need permission: expense.create (to record the cost)", "amount");
    const [p] = await tx.select({ locationId: s.staffProfiles.locationId }).from(s.staffProfiles).where(eq(s.staffProfiles.userId, b.userId));
    const locationId = input.pay.locationId ?? p?.locationId ?? u.defaultLocationId ?? session.user.defaultLocationId ?? session.locationIds[0] ?? null;
    if (!locationId) throw new AppError("Pick the location that paid", "locationId");
    const exp = await createExpenseTx(tx, session, {
      expenseCategoryId: t.expenseCategoryId ?? await categoryByName(tx, bid, t.kind === "cover" ? ["Staff insurance", "Staff benefits"] : ["Staff benefits"]),
      locationId, docDate: input.usedOn, amount: new Decimal(input.amount).toDecimalPlaces(2).toNumber(), taxAmount: 0, contactId: null, expenseForUserId: b.userId,
      referenceNo: b.policyNo, notes: `${t.name} for ${u.name}`, payNow: true, paymentMethodId: input.pay.paymentMethodId, accountId: input.pay.accountId, paymentRef: null,
      meta: { staffBenefitId: b.id, benefit: t.name },
    });
    expenseDocumentId = exp.id;
  }
  const [use] = await tx.insert(s.staffBenefitUses).values({ businessId: bid, staffBenefitId: b.id, usedOn: input.usedOn, amount: input.amount == null ? null : new Decimal(input.amount).toFixed(4), expenseDocumentId, notes: input.notes, createdBy: session.user.id }).returning({ id: s.staffBenefitUses.id });
  const set: Partial<typeof s.staffBenefits.$inferInsert> = { updatedAt: new Date() };
  if (t.kind === "entitlement") { set.nextDueOn = addMonths(input.usedOn, t.everyMonths ?? 12); set.notified = {}; }
  if (t.kind === "cover" && input.renew) { set.startsOn = input.renew.startsOn; set.endsOn = input.renew.endsOn; set.notified = {}; }
  await tx.update(s.staffBenefits).set(set).where(eq(s.staffBenefits.id, b.id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "staff_benefit", entityId: b.id, action: "used", changes: { staff: u.name, type: t.name, amount: input.amount, on: input.usedOn } });
  return { id: use!.id, expenseDocumentId, nextDueOn: set.nextDueOn ?? null };
}

// ───────────────────────────── what one person's pay is made of ─────────────────────────────

const toRow = (r: typeof s.staffPay.$inferSelect): PayRow => ({
  effectiveFrom: iso(r.effectiveFrom)!, basis: r.basis, rate: r.rate, payCycle: r.payCycle, hoursPerDay: r.hoursPerDay, dayRule: r.dayRule,
  overtimeRate: r.overtimeRate, advanceRecovery: r.advanceRecovery,
});

/** Everything calcPay needs for these people, in four queries. */
async function payInputs(tx: Db, bid: number, userIds: number[]) {
  if (!userIds.length) return new Map<number, { pay: PayRow[]; payRows: Array<typeof s.staffPay.$inferSelect>; allowances: AllowanceIn[]; items: ItemIn[]; joinedOn: string | null; leftOn: string | null; locationId: number | null; status: string | null }>();
  const [pays, allows, items, profs] = await Promise.all([
    tx.select().from(s.staffPay).where(and(eq(s.staffPay.businessId, bid), inArray(s.staffPay.userId, userIds))).orderBy(asc(s.staffPay.effectiveFrom)),
    tx.select({ userId: s.staffBenefits.userId, typeId: s.hrBenefitTypes.id, name: s.hrBenefitTypes.name, calc: s.hrBenefitTypes.calc, amount: s.staffBenefits.amount, startsOn: s.staffBenefits.startsOn, endsOn: s.staffBenefits.endsOn })
      .from(s.staffBenefits).innerJoin(s.hrBenefitTypes, eq(s.hrBenefitTypes.id, s.staffBenefits.benefitTypeId))
      .where(and(eq(s.staffBenefits.businessId, bid), inArray(s.staffBenefits.userId, userIds), isNull(s.staffBenefits.deletedAt), eq(s.staffBenefits.active, true), eq(s.hrBenefitTypes.kind, "allowance")))
      .orderBy(asc(s.hrBenefitTypes.sortOrder), asc(s.hrBenefitTypes.name)),
    tx.select().from(s.staffPayItems).where(and(eq(s.staffPayItems.businessId, bid), inArray(s.staffPayItems.userId, userIds), isNull(s.staffPayItems.deletedAt), eq(s.staffPayItems.active, true))).orderBy(asc(s.staffPayItems.id)),
    tx.select({ userId: s.staffProfiles.userId, joinedOn: s.staffProfiles.joinedOn, leftOn: s.staffProfiles.leftOn, locationId: s.staffProfiles.locationId, status: s.staffProfiles.status })
      .from(s.staffProfiles).where(and(eq(s.staffProfiles.businessId, bid), inArray(s.staffProfiles.userId, userIds))),
  ]);
  const out = new Map(userIds.map((id) => [id, { pay: [] as PayRow[], payRows: [] as Array<typeof s.staffPay.$inferSelect>, allowances: [] as AllowanceIn[], items: [] as ItemIn[], joinedOn: null as string | null, leftOn: null as string | null, locationId: null as number | null, status: null as string | null }]));
  for (const p of pays) { out.get(p.userId)!.pay.push(toRow(p)); out.get(p.userId)!.payRows.push(p); }
  for (const a of allows) if (a.amount != null) out.get(a.userId)!.allowances.push({ name: a.name, calc: a.calc, amount: a.amount, startsOn: iso(a.startsOn), endsOn: iso(a.endsOn), typeId: a.typeId });
  for (const i of items) out.get(i.userId)!.items.push({ kind: i.kind, name: i.name, amount: i.amount, startsOn: iso(i.startsOn), endsOn: iso(i.endsOn) });
  for (const p of profs) Object.assign(out.get(p.userId)!, { joinedOn: iso(p.joinedOn), leftOn: iso(p.leftOn), locationId: p.locationId, status: p.status });
  return out;
}

/** The pay row in force on a day. */
function rowOn<T extends { effectiveFrom: string }>(rows: T[], day: string) {
  let best: T | null = null;
  for (const r of rows) if (iso(r.effectiveFrom)! <= day && (!best || iso(r.effectiveFrom)! > iso(best.effectiveFrom)!)) best = r;
  return best;
}

// ───────────────────────────── attendance (H3) ─────────────────────────────

/**
 * What attendance gives each person's row for a period: days or hours worked (daily / hourly pay), unpaid days (the
 * others) and overtime — over the days they were employed and had pay. No entry for someone attendance says nothing
 * about (nothing marked, no week-off or holiday in it), so their row keeps payroll's own defaults.
 */
async function fromAttendance(tx: Db, bid: number, period: { periodFrom: string; periodTo: string }, userIds: number[], inputs: Awaited<ReturnType<typeof payInputs>>) {
  const out = new Map<number, { figures: ReturnType<typeof payFigures>; summary: AttendanceSummary }>();
  if (!userIds.length) return out;
  const cals = await calendars(tx, bid, userIds, period.periodFrom, period.periodTo);
  for (const uid of userIds) {
    const inp = inputs.get(uid); if (!inp?.pay.length) continue;
    const row = rowOn(inp.pay, period.periodTo); if (!row) continue;
    const from = [period.periodFrom, inp.joinedOn, inp.pay.map((r) => r.effectiveFrom).sort()[0]].filter(Boolean).sort().at(-1)!;
    const to = [period.periodTo, inp.leftOn].filter(Boolean).sort()[0]!;
    const a = attendancePay(cals.get(uid), from, to, Number(row.hoursPerDay) || 8);
    if (a) out.set(uid, { figures: payFigures(row.basis, a), summary: a.summary });
  }
  return out;
}
const attEdits = (a: { figures: ReturnType<typeof payFigures> } | undefined, advance: string | null): Edits =>
  a ? { units: a.figures.units, unpaidDays: a.figures.unpaidDays, overtimeHours: a.figures.overtimeHours, advance } : { units: null, unpaidDays: "0", overtimeHours: "0", advance };

// ───────────────────────────── payroll runs ─────────────────────────────

export type RunInput = { cycle: PayCycle; periodFrom: string; periodTo: string; payDate: string; locationId: number | null; notes: string | null };
type Edits = { units: string | null; unpaidDays: string; overtimeHours: string; advance: string | null };

const MAX_DAYS: Record<PayCycle, number> = { weekly: 7, fortnightly: 14, monthly: 31, yearly: 366 };
/** A calendar month exactly: also counts as Post salaries' month, so the same month can't be paid twice either way. */
const monthOf = (from: string, to: string) => (from.endsWith("-01") && from.slice(0, 7) === to.slice(0, 7) && dayCount(from, to) >= 28 && Number(to.slice(8)) === dayCount(from, to) ? from.slice(0, 7) : null);

/**
 * Who a run pays: people of this business whose pay row in force at the period's end is on this cycle, employed for
 * some of the period, not already in another run for it (nor paid this month by Post salaries), at the run's
 * location when it has one.
 */
async function candidates(tx: Tx, bid: number, run: { id: number; cycle: PayCycle; periodFrom: string; periodTo: string; locationId: number | null }) {
  const month = monthOf(run.periodFrom, run.periodTo);
  const rows = await tx.execute<{ id: number }>(sql`
    select u.id from users u left join staff_profiles p on p.user_id = u.id
     where u.business_id = ${bid} and u.deleted_at is null and not u.is_super_admin
       and (u.is_active or p.left_on >= ${run.periodFrom}::date)
       and (p.joined_on is null or p.joined_on <= ${run.periodTo}::date)
       and (p.left_on is null or p.left_on >= ${run.periodFrom}::date)
       and (select sp.pay_cycle from staff_pay sp where sp.user_id = u.id and sp.business_id = ${bid} and sp.effective_from <= ${run.periodTo}::date order by sp.effective_from desc limit 1) = ${run.cycle}
       ${run.locationId ? sql`and coalesce(p.location_id, u.default_location_id) = ${run.locationId}` : sql``}
       and not exists (select 1 from payroll_lines l join payroll_runs r on r.id = l.run_id where l.business_id = ${bid} and l.user_id = u.id and l.cancelled_at is null and l.run_id <> ${run.id}
                        and r.period_from <= ${run.periodTo}::date and r.period_to >= ${run.periodFrom}::date)
       ${month ? sql`and not exists (select 1 from documents d where d.business_id = ${bid} and d.type = 'expense' and d.status = 'final' and d.expense_for_user_id = u.id and d.meta->>'salaryMonth' = ${month} and d.meta->>'payrollRunId' is null)` : sql``}
     order by u.first_name, u.last_name, u.id`);
  return rows.map((r) => Number(r.id));
}

function lineValues(c: NonNullable<ReturnType<typeof calcPay>>, e: Edits) {
  return {
    basis: c.basis, rate: c.rate, units: c.units, unpaidDays: e.unpaidDays, overtimeHours: e.overtimeHours,
    gross: c.gross, deductions: c.deductions, advanceRecovery: c.advance, net: c.net, breakdown: c.parts as PayPart[],
    statutory: c.statutory, employer: c.employer,
  };
}

/** What each deduction rule took on a line (the government dues are summed from these). */
async function saveLineDeductions(tx: Tx, bid: number, lineId: number, c: NonNullable<ReturnType<typeof calcPay>>) {
  await tx.delete(s.payrollLineDeductions).where(eq(s.payrollLineDeductions.lineId, lineId));
  if (c.deductionLines.length) await tx.insert(s.payrollLineDeductions).values(c.deductionLines.map((d) => ({ businessId: bid, lineId, ruleId: d.ruleId, base: d.base, employee: d.employee, employer: d.employer })));
}
type DedCtx = Awaited<ReturnType<typeof deductionContext>>;

/** Work a line out again from today's pay, benefits and advances, keeping what was typed on it. */
async function computeLine(tx: Tx, bid: number, run: { periodFrom: string; periodTo: string }, userId: number, e: Edits, inputs?: Awaited<ReturnType<typeof payInputs>>, ded?: DedCtx) {
  const inp = (inputs ?? await payInputs(tx, bid, [userId])).get(userId)!;
  const d = ded ?? await deductionContext(tx, bid, [userId]);
  try {
    return calcPay({
      periodFrom: run.periodFrom, periodTo: run.periodTo, joinedOn: inp.joinedOn, leftOn: inp.leftOn, pay: inp.pay, allowances: inp.allowances, items: inp.items,
      units: e.units, unpaidDays: e.unpaidDays, overtimeHours: e.overtimeHours, advance: e.advance, advanceOpen: (await staffAdvanceOpen(tx, bid, userId)).toFixed(2),
      rules: d.rules, person: d.person.get(userId), optOuts: d.optOuts.get(userId), salaryIs: d.salaryIs,
    });
  } catch (err) {
    if (err instanceof RangeError) throw new AppError(err.message);
    throw err;
  }
}

async function lockRun(tx: Tx, bid: number, id: number) {
  const [r] = await tx.select().from(s.payrollRuns).where(and(eq(s.payrollRuns.id, id), eq(s.payrollRuns.businessId, bid))).for("update");
  if (!r) throw new AppError("That payroll run was not found");
  return { ...r, periodFrom: iso(r.periodFrom)!, periodTo: iso(r.periodTo)!, payDate: iso(r.payDate)! };
}
const mustBeDraft = (r: { status: PayrollStatus }) => { if (r.status !== "draft") throw new AppError("This run is already approved — cancel it to change it"); };

/** Add the people due pay who aren't on the run yet. */
async function addCandidates(tx: Tx, bid: number, run: { id: number; cycle: PayCycle; periodFrom: string; periodTo: string; locationId: number | null }) {
  const have = new Set((await tx.select({ userId: s.payrollLines.userId }).from(s.payrollLines).where(and(eq(s.payrollLines.runId, run.id), isNull(s.payrollLines.cancelledAt)))).map((l) => l.userId));
  const ids = (await candidates(tx, bid, run)).filter((id) => !have.has(id));
  const inputs = await payInputs(tx, bid, ids);
  const att = await fromAttendance(tx, bid, run, ids, inputs);
  const ded = await deductionContext(tx, bid, ids);
  let n = 0;
  for (const userId of ids) {
    const e = attEdits(att.get(userId), null);
    const c = await computeLine(tx, bid, run, userId, e, inputs, ded);
    if (!c) continue;
    const [line] = await tx.insert(s.payrollLines).values({ businessId: bid, runId: run.id, userId, periodFrom: run.periodFrom, ...lineValues(c, e), attendance: att.get(userId)?.summary ?? null }).returning({ id: s.payrollLines.id });
    await saveLineDeductions(tx, bid, line!.id, c);
    n++;
  }
  return n;
}

/** Step 1–2: a draft run for a period, with everyone due pay worked out. */
export async function createRunTx(tx: Tx, session: Session, input: RunInput) {
  const bid = session.business!.id;
  if (input.periodTo < input.periodFrom) throw new AppError("The period ends before it starts", "periodTo");
  if (dayCount(input.periodFrom, input.periodTo) > MAX_DAYS[input.cycle]) throw new AppError(`A ${input.cycle} run covers at most ${MAX_DAYS[input.cycle]} days`, "periodTo");
  if (input.locationId != null) {
    const [l] = await tx.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.id, input.locationId), eq(s.locations.businessId, bid)));
    if (!l) throw new AppError("Pick a valid location", "locationId");
    if (!can(session, "location.access_all") && !session.locationIds.includes(input.locationId)) throw new AppError("No access to this location", "locationId");
  }
  const runNo = await nextNumber(tx as never, { businessId: bid, locationId: input.locationId, docType: "payroll", timeZone: session.business!.timeZone, fyStartMonth: session.business!.fyStartMonth ?? 4 });
  const [run] = await tx.insert(s.payrollRuns).values({ businessId: bid, runNo, cycle: input.cycle, periodFrom: input.periodFrom, periodTo: input.periodTo, payDate: input.payDate, locationId: input.locationId, notes: input.notes, createdBy: session.user.id }).returning({ id: s.payrollRuns.id });
  const n = await addCandidates(tx, bid, { id: run!.id, cycle: input.cycle, periodFrom: input.periodFrom, periodTo: input.periodTo, locationId: input.locationId });
  if (!n) throw new AppError(`Nobody is due ${input.cycle} pay for this period — set their pay on their staff page first (or they are already paid for it)`);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "payroll_run", entityId: run!.id, action: "created", changes: { runNo, from: input.periodFrom, to: input.periodTo, people: n } });
  return { id: run!.id, runNo, people: n };
}

/** Step 3: change a row's days / hours, unpaid leave, overtime or advance set off; the server works the money out again. */
export async function updateLineTx(tx: Tx, session: Session, lineId: number, input: { units: number | null; unpaidDays: number; overtimeHours: number; advance: number | null; notes: string | null; useAttendance?: boolean }) {
  const bid = session.business!.id;
  const [l] = await tx.select().from(s.payrollLines).where(and(eq(s.payrollLines.id, lineId), eq(s.payrollLines.businessId, bid), isNull(s.payrollLines.cancelledAt)));
  if (!l) throw new AppError("That row was not found");
  const run = await lockRun(tx, bid, l.runId);
  mustBeDraft(run);
  const advance = input.advance == null ? null : String(input.advance);
  let e: Edits = { units: input.units == null ? null : String(input.units), unpaidDays: String(input.unpaidDays || 0), overtimeHours: String(input.overtimeHours || 0), advance };
  // a figure typed here wins over attendance from now on; "Use attendance" puts attendance's back
  const same = (a: string | null, b: string | null) => new Decimal(a ?? 0).eq(b ?? 0);
  let typed = l.typed || !same(e.units == null ? l.units : e.units, l.units) || !same(e.unpaidDays, l.unpaidDays) || !same(e.overtimeHours, l.overtimeHours);
  let summary = l.attendance ?? null;
  if (input.useAttendance) {
    const inputs = await payInputs(tx, bid, [l.userId]);
    const a = (await fromAttendance(tx, bid, run, [l.userId], inputs)).get(l.userId);
    e = attEdits(a, advance); typed = false; summary = a?.summary ?? null;
  }
  const c = await computeLine(tx, bid, run, l.userId, e);
  if (!c) throw new AppError("They have no pay for this period any more — take them off the run");
  await tx.update(s.payrollLines).set({ ...lineValues(c, e), typed, attendance: summary, notes: input.notes, updatedAt: new Date() }).where(eq(s.payrollLines.id, lineId));
  await saveLineDeductions(tx, bid, lineId, c);
  return { runId: run.id, net: c.net };
}

export async function removeLineTx(tx: Tx, session: Session, lineId: number) {
  const bid = session.business!.id;
  const [l] = await tx.select({ runId: s.payrollLines.runId }).from(s.payrollLines).where(and(eq(s.payrollLines.id, lineId), eq(s.payrollLines.businessId, bid)));
  if (!l) throw new AppError("That row was not found");
  mustBeDraft(await lockRun(tx, bid, l.runId));
  await tx.delete(s.payrollLines).where(eq(s.payrollLines.id, lineId));
  return { runId: l.runId };
}

/** Draft only: work every row out again (after a pay or benefit change) and add anyone now due. Typed figures stay. */
export async function refreshRunTx(tx: Tx, session: Session, runId: number) {
  const bid = session.business!.id;
  const run = await lockRun(tx, bid, runId);
  mustBeDraft(run);
  const lines = await tx.select().from(s.payrollLines).where(eq(s.payrollLines.runId, runId));
  const inputs = await payInputs(tx, bid, lines.map((l) => l.userId));
  const att = await fromAttendance(tx, bid, run, lines.filter((l) => !l.typed).map((l) => l.userId), inputs);
  const ded = await deductionContext(tx, bid, lines.map((l) => l.userId));
  let removed = 0;
  for (const l of lines) {
    const perUnit = l.basis === "daily" || l.basis === "hourly";
    // typed rows keep their figures; the rest take attendance's again (marks may have changed since)
    const e: Edits = l.typed ? { units: perUnit ? l.units : null, unpaidDays: l.unpaidDays, overtimeHours: l.overtimeHours, advance: l.advanceRecovery } : attEdits(att.get(l.userId), l.advanceRecovery);
    const c = await computeLine(tx, bid, run, l.userId, e, inputs, ded);
    if (!c) { await tx.delete(s.payrollLines).where(eq(s.payrollLines.id, l.id)); removed++; continue; }
    await tx.update(s.payrollLines).set({ ...lineValues(c, e), ...(l.typed ? {} : { attendance: att.get(l.userId)?.summary ?? null }), updatedAt: new Date() }).where(eq(s.payrollLines.id, l.id));
    await saveLineDeductions(tx, bid, l.id, c);
  }
  const added = await addCandidates(tx, bid, run);
  return { added, removed };
}

/**
 * Step 4: approve — per row, one unpaid salary expense "for" the person (Dr salary head, Cr their staff ledger) at the
 * period's end, then the advance set off on the row. A closed period (Lock books) refuses it like any posting.
 */
export async function approveRunTx(tx: Tx, session: Session, runId: number) {
  const bid = session.business!.id;
  const run = await lockRun(tx, bid, runId);
  mustBeDraft(run);
  const lines = await tx.select({ line: s.payrollLines, name: nameSql, defaultLocationId: s.users.defaultLocationId }).from(s.payrollLines).innerJoin(s.users, eq(s.users.id, s.payrollLines.userId))
    .where(and(eq(s.payrollLines.runId, runId), isNull(s.payrollLines.cancelledAt))).orderBy(asc(s.payrollLines.id));
  if (!lines.length) throw new AppError("There is nobody on this run");
  const inputs = await payInputs(tx, bid, lines.map((l) => l.line.userId));
  const month = monthOf(run.periodFrom, run.periodTo);
  const label = month ? new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }) : `${run.periodFrom} – ${run.periodTo}`;
  const [firstLoc] = await tx.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt))).orderBy(s.locations.id).limit(1);
  let total = new Decimal(0), posted = 0;
  // deduction rules: what each took from every line, and the business share — posted after the salaries
  const ruleRows = await tx.select({ d: s.payrollLineDeductions, rule: s.hrDeductionRules }).from(s.payrollLineDeductions)
    .innerJoin(s.hrDeductionRules, eq(s.hrDeductionRules.id, s.payrollLineDeductions.ruleId))
    .where(inArray(s.payrollLineDeductions.lineId, lines.map((l) => l.line.id)));
  for (const r of ruleRows) if (!r.rule.payableLedgerId) throw new AppError(`Pick the account ${r.rule.name} is owed to (HR settings › Deduction rules) before approving`);
  const fallbackLoc = run.locationId ?? firstLoc?.id ?? 0;
  /** each line's location: its salary expense's, and where its share of the business's contribution is booked */
  const locOf = new Map<number, number>();
  for (const { line: l, name, defaultLocationId } of lines) {
    // the salary expense is the cost of their pay: gross less their own deductions (loans, fines); what the rules took
    // from it is owed to the government, so it moves from their staff ledger to the rule's payable ledger
    const statutory = new Decimal(l.statutory).toDecimalPlaces(2);
    const amount = new Decimal(l.gross).minus(l.deductions).plus(statutory).toDecimalPlaces(2);
    if (amount.lte(0)) continue;
    const inp = inputs.get(l.userId)!;
    const payRow = rowOn(inp.payRows.map((r) => ({ ...r, effectiveFrom: iso(r.effectiveFrom)! })), run.periodTo);
    const lineLoc = run.locationId ?? inp.locationId ?? defaultLocationId ?? firstLoc?.id ?? 0;
    locOf.set(l.id, lineLoc);
    const exp = await createExpenseTx(tx, session, {
      expenseCategoryId: payRow?.salaryCategoryId ?? await categoryByName(tx, bid, SALARY_HEADS),
      locationId: lineLoc,
      docDate: run.periodTo, amount, taxAmount: 0, contactId: null, expenseForUserId: l.userId, referenceNo: run.runNo,
      notes: `Salary for ${label} — ${name}`, payNow: false, paymentMethodId: null, accountId: null, paymentRef: null,
      meta: { ...(month ? { salaryMonth: month } : {}), payrollRunId: run.id, payrollRunNo: run.runNo, payrollLineId: l.id },
    });
    const mine = ruleRows.filter((r) => r.d.lineId === l.id && new Decimal(r.d.employee).gt(0));
    if (statutory.gt(0) && mine.length) {
      const narration = `Salary ${label} — ${name}: deductions`.slice(0, 300);
      const j = await createJournalTx(tx, session, {
        date: run.periodTo, locationId: run.locationId ?? inp.locationId ?? defaultLocationId ?? fallbackLoc, narration,
        rows: mine.map((r) => ({ drKey: `staff:${l.userId}`, crKey: `ledger:${r.rule.payableLedgerId}`, amount: new Decimal(r.d.employee).toNumber(), narration: `${r.rule.name} · ${name}`.slice(0, 300) })),
      });
      await tx.execute(sql`update documents set meta = meta || ${JSON.stringify({ creditJournalId: j.id, creditJournalNo: j.docNo, onAccount: statutory.toFixed(4) })}::jsonb where id = ${exp.id}`);
      await refreshPaid(tx, exp.id);
    }
    if (new Decimal(l.advanceRecovery).gt(0)) await applyStaffAdvance(tx, bid, l.userId, exp.id, l.advanceRecovery);
    // what was really set off (less than the row said if they repaid some since)
    const [d] = await tx.select({ paid: s.documents.paidTotal }).from(s.documents).where(eq(s.documents.id, exp.id));
    const adv = Decimal.max(new Decimal(d?.paid ?? 0).minus(statutory), 0);
    await tx.update(s.payrollLines).set({ expenseDocumentId: exp.id, advanceRecovery: adv.toFixed(4), net: amount.minus(statutory).minus(adv).toFixed(4), updatedAt: new Date() }).where(eq(s.payrollLines.id, l.id));
    total = total.plus(amount); posted++;
  }
  // the business share: one expense per rule and location (its own head, Cr Expenses Payable) — at the location of the
  // people it is for, like their salaries, so Profit & loss by location carries it — moved by journal to the payable
  const byRule = new Map<string, { rule: typeof s.hrDeductionRules.$inferSelect; loc: number; amount: Decimal; people: number }>();
  for (const r of ruleRows) {
    if (!new Decimal(r.d.employer).gt(0)) continue;
    const loc = locOf.get(r.d.lineId) ?? fallbackLoc;
    const k = `${r.rule.id}:${loc}`;
    const x = byRule.get(k) ?? byRule.set(k, { rule: r.rule, loc, amount: new Decimal(0), people: 0 }).get(k)!;
    x.amount = x.amount.plus(r.d.employer); x.people++;
  }
  let employerTotal = new Decimal(0);
  for (const { rule, loc: shareLoc, amount: a, people } of byRule.values()) {
    const amt = a.toDecimalPlaces(2);
    const head = rule.employerCategoryId ?? await categoryByName(tx, bid, [`${rule.shortName || rule.name} — business share`]);
    const exp = await createExpenseTx(tx, session, {
      expenseCategoryId: head, locationId: shareLoc, docDate: run.periodTo, amount: amt, taxAmount: 0, contactId: null, expenseForUserId: null, referenceNo: run.runNo,
      notes: `${rule.name} — business share, ${label} (${people} ${people === 1 ? "person" : "people"})`, payNow: false, paymentMethodId: null, accountId: null, paymentRef: null,
      meta: { payrollRunId: run.id, payrollRunNo: run.runNo, payrollEmployerRuleId: rule.id },
    });
    const narration = `${rule.name} — business share, ${label}`.slice(0, 300);
    const j = await createJournalTx(tx, session, { date: run.periodTo, locationId: shareLoc, narration, rows: [{ drKey: "sys:expenses_payable", crKey: `ledger:${rule.payableLedgerId}`, amount: amt.toNumber(), narration }] });
    await tx.execute(sql`update documents set meta = meta || ${JSON.stringify({ creditJournalId: j.id, creditJournalNo: j.docNo, onAccount: amt.toFixed(4) })}::jsonb where id = ${exp.id}`);
    await refreshPaid(tx, exp.id);
    employerTotal = employerTotal.plus(amt);
  }
  const allPaid = !(await runOwed(tx, runId)).gt(0.005);
  await tx.update(s.payrollRuns).set({ status: allPaid ? "paid" : "approved", approvedBy: session.user.id, approvedAt: new Date(), updatedAt: new Date() }).where(eq(s.payrollRuns.id, runId));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "payroll_run", entityId: runId, action: "approved", changes: { runNo: run.runNo, people: posted, total: total.toFixed(2), employer: employerTotal.toFixed(2) } });
  return { posted, total: total.toFixed(2), employer: employerTotal.toFixed(2) };
}

/** What is still to pay on a run's salaries. */
async function runOwed(tx: Db, runId: number) {
  const [r] = await tx.execute<{ v: string }>(sql`select coalesce(sum(d.grand_total - d.paid_total), 0) as v from payroll_lines l join documents d on d.id = l.expense_document_id
     where l.run_id = ${runId} and l.cancelled_at is null and d.status = 'final'`);
  return new Decimal(r?.v ?? 0);
}

export type PayRunInput = { runId: number; lineIds: number[] | null; paymentMethodId: number; accountId: number | null; paidOn: string; referenceNo: string | null };

/**
 * Step 5: pay rows (or all): one payment out per person on their staff ledger, settling this run's salary. Cash from
 * the drawer goes to the open register like any expense paid.
 */
export async function payRunTx(tx: Tx, session: Session, input: PayRunInput) {
  const bid = session.business!.id;
  const run = await lockRun(tx, bid, input.runId);
  if (run.status !== "approved") throw new AppError(run.status === "draft" ? "Approve the run before paying it" : run.status === "paid" ? "This run is already paid" : "This run is cancelled");
  const [m] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: input.paymentMethodId, accountId: input.accountId, amount: 1, referenceNo: null, tendered: null }], { locationId: payingBranch(session) });
  if (!m || m.kind === "credit") throw new AppError("Pick how it was paid", "paymentMethodId");
  await assertAccountsMine(tx, session, [input.accountId]);
  const reg = await openRegisterFor(tx, session.user.id);
  const lines = await tx.select({ id: s.payrollLines.id, userId: s.payrollLines.userId, docId: s.payrollLines.expenseDocumentId, locationId: s.documents.locationId, due: sql<string>`${s.documents.grandTotal} - ${s.documents.paidTotal}` })
    .from(s.payrollLines).innerJoin(s.documents, eq(s.documents.id, s.payrollLines.expenseDocumentId))
    .where(and(eq(s.payrollLines.runId, run.id), isNull(s.payrollLines.cancelledAt), eq(s.documents.status, "final"), input.lineIds ? inArray(s.payrollLines.id, input.lineIds) : undefined))
    .for("update", { of: s.documents });
  // the business's own day, and never into a locked period (review H5)
  const at = atLocalDate(input.paidOn, session.business!.timeZone);
  await assertOpenPeriod(tx, bid, at);
  for (const b of new Set(lines.map((l) => l.locationId))) await assertDayOpen(tx, bid, { id: b }, at);
  let paid = 0, total = new Decimal(0);
  for (const l of lines) {
    const due = new Decimal(l.due).toDecimalPlaces(2);
    if (due.lte(0)) continue;
    const [p] = await tx.insert(s.payments).values({
      businessId: bid, locationId: l.locationId, contactId: null, ledgerKey: `staff:${l.userId}`, direction: "out", paymentMethodId: input.paymentMethodId,
      accountId: input.accountId ?? m.defaultAccountId ?? null, cashRegisterId: reg?.id ?? null, amount: due.toFixed(4), paidAt: at, referenceNo: input.referenceNo,
      note: `Salary · ${run.runNo}`, createdBy: session.user.id,
    }).returning({ id: s.payments.id });
    await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: l.docId!, amount: due.toFixed(4) });
    await refreshPaid(tx, l.docId!);
    paid++; total = total.plus(due);
  }
  if (!paid) throw new AppError("Nothing is left to pay on these rows");
  if (!(await runOwed(tx, run.id)).gt(0.005)) await tx.update(s.payrollRuns).set({ status: "paid", updatedAt: new Date() }).where(eq(s.payrollRuns.id, run.id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "payroll_run", entityId: run.id, action: "paid", changes: { runNo: run.runNo, people: paid, total: total.toFixed(2) } });
  return { paid, total: total.toFixed(2) };
}

/**
 * Step 7: cancel a run. Approved / paid: its salary expenses are cancelled; money already paid stays on each person's
 * staff ledger as an advance (the same rule as cancelling a salary expense). The period can be run again.
 */
export async function cancelRunTx(tx: Tx, session: Session, runId: number) {
  const bid = session.business!.id;
  const run = await lockRun(tx, bid, runId);
  if (run.status === "cancelled") throw new AppError("This run is already cancelled");
  const lines = await tx.select({ id: s.payrollLines.id, docId: s.payrollLines.expenseDocumentId }).from(s.payrollLines).where(and(eq(s.payrollLines.runId, runId), isNull(s.payrollLines.cancelledAt)));
  for (const l of lines) {
    if (!l.docId) continue;
    const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, l.docId), eq(s.documents.businessId, bid))).for("update");
    if (d && d.status !== "cancelled") await cancelExpenseTx(tx, session, d);
  }
  // the business share of deduction rules (cancelling each also cancels its journal to the payable ledger)
  const shares = await tx.select().from(s.documents).where(and(eq(s.documents.businessId, bid), eq(s.documents.type, "expense"), sql`${s.documents.status} <> 'cancelled'`,
    sql`(${s.documents.meta}->>'payrollRunId')::bigint = ${runId}`, sql`${s.documents.meta} ? 'payrollEmployerRuleId'`)).for("update");
  for (const d of shares) await cancelExpenseTx(tx, session, d);
  const now = new Date();
  await tx.update(s.payrollLines).set({ cancelledAt: now }).where(and(eq(s.payrollLines.runId, runId), isNull(s.payrollLines.cancelledAt)));
  await tx.update(s.payrollRuns).set({ status: "cancelled", cancelledAt: now, updatedAt: now }).where(eq(s.payrollRuns.id, runId));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "payroll_run", entityId: runId, action: "cancelled", changes: { runNo: run.runNo, was: run.status } });
  return { ok: true };
}

// ───────────────────────────── reads ─────────────────────────────

export async function listRuns(session: Session, q: { status?: string | null; page?: number } = {}) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const per = 50, page = Math.max(1, q.page ?? 1);
  const st = q.status && ["draft", "approved", "paid", "cancelled"].includes(q.status) ? sql`and r.status = ${q.status}` : sql`and r.status <> 'cancelled'`;
  const rows = await db.execute<{ id: number; run_no: string; cycle: PayCycle; period_from: string; period_to: string; pay_date: string; status: PayrollStatus; location: string | null; people: number; gross: string; net: string; owed: string }>(sql`
    select r.id, r.run_no, r.cycle, r.period_from::text, r.period_to::text, r.pay_date::text, r.status, l.name as location,
           count(pl.id)::int as people, coalesce(sum(pl.gross), 0) as gross, coalesce(sum(pl.net), 0) as net,
           coalesce(sum(case when d.status = 'final' then d.grand_total - d.paid_total else 0 end), 0) as owed
      from payroll_runs r left join locations l on l.id = r.location_id
      left join payroll_lines pl on pl.run_id = r.id and (pl.cancelled_at is null or r.status = 'cancelled')
      left join documents d on d.id = pl.expense_document_id
     where r.business_id = ${bid} ${st}
     group by r.id, l.name order by r.period_from desc, r.id desc limit ${per + 1} offset ${(page - 1) * per}`);
  return { rows: rows.slice(0, per).map((r) => ({ id: Number(r.id), runNo: r.run_no, cycle: r.cycle, periodFrom: r.period_from, periodTo: r.period_to, payDate: r.pay_date, status: r.status, location: r.location, people: Number(r.people), gross: r.gross, net: r.net, owed: r.owed })), hasMore: rows.length > per };
}

export async function getRun(session: Session, id: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [run] = await db.select({ run: s.payrollRuns, location: s.locations.name }).from(s.payrollRuns).leftJoin(s.locations, eq(s.locations.id, s.payrollRuns.locationId))
    .where(and(eq(s.payrollRuns.id, id), eq(s.payrollRuns.businessId, bid)));
  if (!run) return null;
  const lines = await db.select({
    line: s.payrollLines, name: nameSql, code: s.staffProfiles.employeeCode, mobile: s.users.mobile,
    docNo: s.documents.docNo, docStatus: s.documents.status, due: sql<string | null>`${s.documents.grandTotal} - ${s.documents.paidTotal}`,
  }).from(s.payrollLines).innerJoin(s.users, eq(s.users.id, s.payrollLines.userId)).leftJoin(s.staffProfiles, eq(s.staffProfiles.userId, s.payrollLines.userId))
    .leftJoin(s.documents, eq(s.documents.id, s.payrollLines.expenseDocumentId))
    .where(and(eq(s.payrollLines.runId, id), run.run.status === "cancelled" ? undefined : isNull(s.payrollLines.cancelledAt))).orderBy(asc(s.users.firstName), asc(s.users.lastName));
  const sum = (k: "gross" | "deductions" | "advanceRecovery" | "net" | "statutory" | "employer") => lines.reduce((a, l) => a.plus(l.line[k]), new Decimal(0)).toFixed(2);
  // the deduction rules on this run's rows, for the grid's columns (short names)
  const ruleIds = [...new Set(lines.flatMap((l) => l.line.breakdown.filter((p) => p.ref?.startsWith("rule:")).map((p) => Number(p.ref!.slice(5)))))];
  const rules = ruleIds.length ? await db.select({ id: s.hrDeductionRules.id, name: s.hrDeductionRules.name, shortName: s.hrDeductionRules.shortName, sortOrder: s.hrDeductionRules.sortOrder })
    .from(s.hrDeductionRules).where(and(eq(s.hrDeductionRules.businessId, bid), inArray(s.hrDeductionRules.id, ruleIds))).orderBy(asc(s.hrDeductionRules.sortOrder), asc(s.hrDeductionRules.id)) : [];
  const owed = lines.reduce((a, l) => a.plus(l.docStatus === "final" && l.due ? Decimal.max(new Decimal(l.due), 0) : 0), new Decimal(0)).toFixed(2);
  return {
    run: { ...run.run, periodFrom: iso(run.run.periodFrom)!, periodTo: iso(run.run.periodTo)!, payDate: iso(run.run.payDate)!, location: run.location },
    lines: lines.map((l) => ({ ...l.line, name: l.name, code: l.code, mobile: l.mobile, docNo: l.docNo, paid: l.docStatus === "final" && l.due != null && new Decimal(l.due).lte(0.005), due: l.due })),
    totals: { gross: sum("gross"), deductions: sum("deductions"), statutory: sum("statutory"), employer: sum("employer"), advance: sum("advanceRecovery"), net: sum("net"), owed },
    rules: rules.map((r) => ({ id: r.id, label: r.shortName || r.name })),
  };
}

/** One payslip: the line, its run, the person and what was paid. Only an approved / paid run has payslips. */
export async function getPayslip(session: Session, lineId: number) {
  assertServerSession(session);
  return readPayslip(await getDb(), session.business!.id, lineId);
}
export async function readPayslip(db: Db, bid: number, lineId: number) {
  const [r] = await db.select({
    line: s.payrollLines, run: s.payrollRuns, name: nameSql, mobile: s.users.mobile, code: s.staffProfiles.employeeCode, designation: s.hrDesignations.name,
    bankName: s.staffProfiles.bankName, bankAccountNo: s.staffProfiles.bankAccountNo, paidTotal: s.documents.paidTotal, grandTotal: s.documents.grandTotal, docStatus: s.documents.status,
  }).from(s.payrollLines).innerJoin(s.payrollRuns, eq(s.payrollRuns.id, s.payrollLines.runId)).innerJoin(s.users, eq(s.users.id, s.payrollLines.userId))
    .leftJoin(s.staffProfiles, eq(s.staffProfiles.userId, s.payrollLines.userId)).leftJoin(s.hrDesignations, eq(s.hrDesignations.id, s.staffProfiles.designationId))
    .leftJoin(s.documents, eq(s.documents.id, s.payrollLines.expenseDocumentId))
    .where(and(eq(s.payrollLines.id, lineId), eq(s.payrollLines.businessId, bid)));
  if (!r || r.run.status === "draft") return null;
  // paid in cash / bank for this salary = paid on the document less the advance that was set off
  const paidOut = r.paidTotal ? Decimal.max(new Decimal(r.paidTotal).minus(r.line.advanceRecovery).minus(r.line.statutory), 0).toFixed(2) : "0.00";
  const balance = r.grandTotal && r.docStatus === "final" ? Decimal.max(new Decimal(r.grandTotal).minus(r.paidTotal ?? 0), 0).toFixed(2) : "0.00";
  return {
    line: { ...r.line, periodFrom: iso(r.line.periodFrom)! }, run: { ...r.run, periodFrom: iso(r.run.periodFrom)!, periodTo: iso(r.run.periodTo)!, payDate: iso(r.run.payDate)! },
    person: { name: r.name, mobile: r.mobile, code: r.code, designation: r.designation, bank: [r.bankName, r.bankAccountNo && `A/c ••${r.bankAccountNo.slice(-4)}`].filter(Boolean).join(" · ") || null },
    paidOut, balance, cancelled: r.run.status === "cancelled",
  };
}

/** The staff page's Pay & benefits panel: pay history, extras, benefits, what they owe from advances, recent payslips. */
export async function staffPay(session: Session, userId: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [rows, items, benefits, slips] = await Promise.all([
    db.select({ pay: s.staffPay, category: s.expenseCategories.name }).from(s.staffPay).leftJoin(s.expenseCategories, eq(s.expenseCategories.id, s.staffPay.salaryCategoryId))
      .where(and(eq(s.staffPay.businessId, bid), eq(s.staffPay.userId, userId))).orderBy(desc(s.staffPay.effectiveFrom)),
    db.select().from(s.staffPayItems).where(and(eq(s.staffPayItems.businessId, bid), eq(s.staffPayItems.userId, userId), isNull(s.staffPayItems.deletedAt))).orderBy(asc(s.staffPayItems.id)),
    db.select({ b: s.staffBenefits, type: s.hrBenefitTypes.name, kind: s.hrBenefitTypes.kind, calc: s.hrBenefitTypes.calc, everyMonths: s.hrBenefitTypes.everyMonths,
      lastUsedOn: sql<string | null>`(select max(u.used_on)::text from staff_benefit_uses u where u.staff_benefit_id = ${s.staffBenefits.id})` })
      .from(s.staffBenefits).innerJoin(s.hrBenefitTypes, eq(s.hrBenefitTypes.id, s.staffBenefits.benefitTypeId))
      .where(and(eq(s.staffBenefits.businessId, bid), eq(s.staffBenefits.userId, userId), isNull(s.staffBenefits.deletedAt))).orderBy(asc(s.hrBenefitTypes.sortOrder), asc(s.hrBenefitTypes.name)),
    db.select({ id: s.payrollLines.id, net: s.payrollLines.net, gross: s.payrollLines.gross, runNo: s.payrollRuns.runNo, periodFrom: s.payrollRuns.periodFrom, periodTo: s.payrollRuns.periodTo, status: s.payrollRuns.status, runId: s.payrollRuns.id })
      .from(s.payrollLines).innerJoin(s.payrollRuns, eq(s.payrollRuns.id, s.payrollLines.runId))
      .where(and(eq(s.payrollLines.businessId, bid), eq(s.payrollLines.userId, userId), isNull(s.payrollLines.cancelledAt), sql`${s.payrollRuns.status} in ('approved','paid')`))
      .orderBy(desc(s.payrollRuns.periodFrom)).limit(12),
  ]);
  const advance = await db.transaction(async (tx) => staffAdvanceOpen(tx, bid, userId));
  const t = today(session);
  return {
    current: rows.find((r) => iso(r.pay.effectiveFrom)! <= t) ?? null,
    history: rows.map((r) => ({ ...r.pay, effectiveFrom: iso(r.pay.effectiveFrom)!, category: r.category })),
    items: items.map((i) => ({ ...i, startsOn: iso(i.startsOn), endsOn: iso(i.endsOn) })),
    benefits: benefits.map((b) => ({ ...b.b, startsOn: iso(b.b.startsOn), endsOn: iso(b.b.endsOn), nextDueOn: iso(b.b.nextDueOn), type: b.type, kind: b.kind as BenefitKind, calc: b.calc, everyMonths: b.everyMonths, lastUsedOn: b.lastUsedOn })),
    payslips: slips.map((p) => ({ ...p, periodFrom: iso(p.periodFrom)!, periodTo: iso(p.periodTo)! })),
    advance: advance.toFixed(2),
  };
}

/** Pickers for the pay and benefit forms. */
export async function payOptions(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [categories, benefitTypes] = await Promise.all([
    db.select({ id: s.expenseCategories.id, name: s.expenseCategories.name }).from(s.expenseCategories).where(and(eq(s.expenseCategories.businessId, bid), isNull(s.expenseCategories.deletedAt))).orderBy(asc(s.expenseCategories.name)),
    db.select().from(s.hrBenefitTypes).where(and(eq(s.hrBenefitTypes.businessId, bid), isNull(s.hrBenefitTypes.deletedAt))).orderBy(asc(s.hrBenefitTypes.sortOrder), asc(s.hrBenefitTypes.name)),
  ]);
  return { categories, benefitTypes };
}


// ───────────────────────────── Salary due (Expenses) ─────────────────────────────

const addDay = (d: string, n = 1) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const monthEnd = (d: string) => { const x = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7), 0)); return x.toISOString().slice(0, 10); };

export type SalaryDueRow = {
  userId: number; name: string; designation: string | null; basis: PayBasis; rate: string; payCycle: PayCycle;
  lastPaidOn: string | null; paidUpTo: string | null; draftRunNo: string | null;
  /** null when they are paid up */
  due: { from: string; to: string; early: boolean; units: string; gross: string; deductions: string; advance: string; net: string; parts: PayPart[]; attendance: AttendanceSummary | null } | null;
};

/**
 * Who is owed salary today, for the Salary due list in Expenses. Paid up to = the end of the latest payroll period
 * they are in (any run not cancelled — a Salary due payment is a one-person run) or the latest month posted by Post
 * salaries. Daily / hourly / weekly pay is due from the day after up to today; monthly / yearly pay is due for the
 * next whole month (early when it isn't over yet).
 */
export async function salaryDue(session: Session, asOf?: string): Promise<SalaryDueRow[]> {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const day = asOf ?? today(session);
  const people = await db.execute<{ id: number; name: string; designation: string | null; joined_on: string | null; left_on: string | null }>(sql`
    select u.id, trim(u.first_name || ' ' || coalesce(u.last_name, '')) as name, d.name as designation, p.joined_on::text, p.left_on::text
      from users u left join staff_profiles p on p.user_id = u.id left join hr_designations d on d.id = p.designation_id
     where u.business_id = ${bid} and u.deleted_at is null and not u.is_super_admin
       and exists (select 1 from staff_pay sp where sp.user_id = u.id and sp.business_id = ${bid} and sp.effective_from <= ${day}::date)
       and (p.left_on is null or p.left_on >= coalesce((select max(r.period_to) from payroll_lines l join payroll_runs r on r.id = l.run_id where l.user_id = u.id and l.cancelled_at is null), '1900-01-01'::date))
     order by u.first_name, u.last_name, u.id`);
  const ids = people.map((p) => Number(p.id));
  if (!ids.length) return [];
  const idList = sql.join(ids.map((i) => sql`${i}`), sql`, `);
  const [covered, posted, paidOn, inputs] = await Promise.all([
    db.execute<{ uid: number; upto: string; run_no: string; status: string }>(sql`
      select distinct on (l.user_id) l.user_id as uid, r.period_to::text as upto, r.run_no, r.status from payroll_lines l join payroll_runs r on r.id = l.run_id
       where l.business_id = ${bid} and l.cancelled_at is null and l.user_id in (${idList}) order by l.user_id, r.period_to desc`),
    db.execute<{ uid: number; month: string }>(sql`
      select d.expense_for_user_id as uid, max(d.meta->>'salaryMonth') as month from documents d
       where d.business_id = ${bid} and d.type = 'expense' and d.status = 'final' and d.meta ? 'salaryMonth' and not d.meta ? 'payrollRunId' and d.expense_for_user_id in (${idList}) group by 1`),
    db.execute<{ uid: number; on: string }>(sql`
      select d.expense_for_user_id as uid, max(p.paid_at) as on from payments p join payment_allocations a on a.payment_id = p.id join documents d on d.id = a.document_id
       where p.business_id = ${bid} and p.deleted_at is null and p.direction = 'out' and d.status = 'final' and (d.meta ? 'payrollRunId' or d.meta ? 'salaryMonth') and d.expense_for_user_id in (${idList}) group by 1`),
    payInputs(db, bid, ids),
  ]);
  const ded = await deductionContext(db, bid, ids);
  const out: SalaryDueRow[] = [];
  for (const p of people) {
    const uid = Number(p.id); const inp = inputs.get(uid)!;
    const row = rowOn(inp.pay, day);
    if (!row) continue;
    const c = covered.find((x) => Number(x.uid) === uid);
    const m = posted.find((x) => Number(x.uid) === uid)?.month;
    const upto = [c?.upto, m ? monthEnd(`${m}-01`) : null].filter(Boolean).sort().at(-1) ?? null;
    const lastPaid = paidOn.find((x) => Number(x.uid) === uid)?.on;
    const base: SalaryDueRow = {
      userId: uid, name: p.name, designation: p.designation, basis: row.basis, rate: new Decimal(row.rate).toFixed(2), payCycle: row.payCycle,
      lastPaidOn: lastPaid ? new Date(lastPaid).toLocaleDateString("en-CA", { timeZone: session.business!.timeZone ?? "UTC" }) : null,
      paidUpTo: upto, draftRunNo: c && c.status === "draft" && c.upto === upto ? c.run_no : null, due: null,
    };
    const firstPay = inp.pay.map((r) => r.effectiveFrom).sort()[0]!;
    const from = upto ? addDay(upto) : [p.joined_on, firstPay].filter(Boolean).sort().at(-1)!;
    const monthly = row.basis === "monthly" || row.basis === "yearly";
    let to = monthly ? monthEnd(from) : day;
    if (p.left_on && p.left_on < to) to = p.left_on;
    if (from <= to && from <= day) {
      try {
        const a = (await fromAttendance(db, bid, { periodFrom: from, periodTo: to }, [uid], inputs)).get(uid);
        const r = calcPay({ periodFrom: from, periodTo: to, joinedOn: p.joined_on, leftOn: p.left_on, pay: inp.pay, allowances: inp.allowances, items: inp.items,
          units: a?.figures.units, unpaidDays: a?.figures.unpaidDays, overtimeHours: a?.figures.overtimeHours,
          advanceOpen: (await db.transaction((tx) => staffAdvanceOpen(tx, bid, uid))).toFixed(2),
          rules: ded.rules, person: ded.person.get(uid), optOuts: ded.optOuts.get(uid), salaryIs: ded.salaryIs });
        if (r) base.due = { from, to, early: to > day, units: r.units, gross: r.gross, deductions: r.deductions, advance: r.advance, net: r.net, parts: r.parts as PayPart[], attendance: a?.summary ?? null };
      } catch { /* bad data on a pay row: listed as not due */ }
    }
    out.push(base);
  }
  return out.sort((a, b) => Number(!a.due) - Number(!b.due));
}

export type PaySalaryInput = {
  userId: number; periodFrom: string; periodTo: string; units: number | null; advance: number | null;
  paymentMethodId: number; accountId: number | null; paidOn: string; locationId: number | null; referenceNo: string | null;
};

/**
 * Pay one person's salary from Expenses: a one-person payroll run for the period, approved (salary expense, advance
 * set off) and paid in the same transaction — so it is on their payslips and Payroll, and no run pays those days again.
 */
export async function paySalaryDueTx(tx: Tx, session: Session, input: PaySalaryInput) {
  const posted = await postSalaryRunTx(tx, session, { userId: input.userId, periodFrom: input.periodFrom, periodTo: input.periodTo, units: input.units, advance: input.advance,
    payDate: input.paidOn, locationId: input.locationId, notes: null });
  const run = { id: posted.runId }, line = { id: posted.lineId }, runNo = posted.runNo;
  const [st] = await tx.select({ status: s.payrollRuns.status }).from(s.payrollRuns).where(eq(s.payrollRuns.id, run.id));
  let paid = "0.00";
  if (st?.status === "approved") paid = (await payRunTx(tx, session, { runId: run.id, lineIds: null, paymentMethodId: input.paymentMethodId, accountId: input.accountId, paidOn: input.paidOn, referenceNo: input.referenceNo })).total;
  const [l] = await tx.select({ docNo: s.documents.docNo, docId: s.documents.id }).from(s.payrollLines).leftJoin(s.documents, eq(s.documents.id, s.payrollLines.expenseDocumentId)).where(eq(s.payrollLines.id, line.id));
  return { runId: run.id, runNo, lineId: line.id, docNo: l?.docNo ?? null, documentId: l?.docId ?? null, paid };
}

/**
 * One person's salary for a stretch as a one-person payroll run, approved (salary expense, advance set off as given) —
 * Salary due pays it at once; a final settlement (H4) posts it and pays it with the rest. Refuses days already paid.
 */
export async function postSalaryRunTx(tx: Tx, session: Session, input: { userId: number; periodFrom: string; periodTo: string; units: number | null; advance: number | null; payDate: string; locationId: number | null; notes: string | null }) {

  const bid = session.business!.id;
  const u = await assertPerson(tx, bid, input.userId);
  if (input.periodTo < input.periodFrom) throw new AppError("The period ends before it starts", "periodTo");
  if (dayCount(input.periodFrom, input.periodTo) > 366) throw new AppError("Pay at most a year at a time", "periodFrom");
  // one person at a time: lock them, then check nothing covers these days already
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('payroll:' || ${bid} || ':' || ${input.userId}))`);
  const [clash] = await tx.execute<{ run_no: string }>(sql`select r.run_no from payroll_lines l join payroll_runs r on r.id = l.run_id
     where l.business_id = ${bid} and l.user_id = ${input.userId} and l.cancelled_at is null and r.period_from <= ${input.periodTo}::date and r.period_to >= ${input.periodFrom}::date limit 1`);
  if (clash) throw new AppError(`${u.name} is already in payroll run ${clash.run_no} for some of these days`);
  const [old] = await tx.execute<{ doc_no: string }>(sql`select d.doc_no from documents d where d.business_id = ${bid} and d.type = 'expense' and d.status = 'final'
     and d.expense_for_user_id = ${input.userId} and d.meta ? 'salaryMonth' and not d.meta ? 'payrollRunId'
     and (d.meta->>'salaryMonth') between ${input.periodFrom.slice(0, 7)} and ${input.periodTo.slice(0, 7)} limit 1`);
  if (old) throw new AppError(`Salary for that month was already posted (${old.doc_no}) — pay it from the expense`);
  const inputs = await payInputs(tx, bid, [input.userId]);
  const row = rowOn(inputs.get(input.userId)!.pay, input.periodTo);
  if (!row) throw new AppError(`${u.name} has no pay set for these days`);
  const perUnit = row.basis === "daily" || row.basis === "hourly";
  const a = (await fromAttendance(tx, bid, input, [input.userId], inputs)).get(input.userId);
  const e = attEdits(a, input.advance == null ? null : String(input.advance));
  // days / hours typed in the Pay box win over attendance's
  const typed = perUnit && input.units != null && !new Decimal(input.units).eq(e.units ?? -1);
  if (typed) e.units = String(input.units);
  const c = await computeLine(tx, bid, { periodFrom: input.periodFrom, periodTo: input.periodTo }, input.userId, e, inputs);
  if (!c) throw new AppError(`${u.name} has no pay for these days`);
  const runNo = await nextNumber(tx as never, { businessId: bid, locationId: input.locationId, docType: "payroll", timeZone: session.business!.timeZone, fyStartMonth: session.business!.fyStartMonth ?? 4 });
  const [run] = await tx.insert(s.payrollRuns).values({ businessId: bid, runNo, cycle: row.payCycle, periodFrom: input.periodFrom, periodTo: input.periodTo, payDate: input.payDate,
    locationId: input.locationId, notes: input.notes ?? `Salary due — ${u.name}`, createdBy: session.user.id }).returning({ id: s.payrollRuns.id });
  const [line] = await tx.insert(s.payrollLines).values({ businessId: bid, runId: run!.id, userId: input.userId, periodFrom: input.periodFrom, ...lineValues(c, e), typed, attendance: a?.summary ?? null }).returning({ id: s.payrollLines.id });
  await saveLineDeductions(tx, bid, line!.id, c);
  await approveRunTx(tx, session, run!.id);
  return { runId: run!.id, runNo, lineId: line!.id };
}

// ───────────────────────────── for the final settlement (H4) ─────────────────────────────

/** The last day someone's salary is paid up to: the latest run they are in (not cancelled) or Post salaries month. */
export async function paidUpToFor(db: Db, bid: number, userId: number): Promise<string | null> {
  const [r] = await db.execute<{ upto: string | null; month: string | null }>(sql`select
      (select max(r.period_to)::text from payroll_lines l join payroll_runs r on r.id = l.run_id where l.business_id = ${bid} and l.user_id = ${userId} and l.cancelled_at is null) as upto,
      (select max(d.meta->>'salaryMonth') from documents d where d.business_id = ${bid} and d.type = 'expense' and d.status = 'final' and d.expense_for_user_id = ${userId} and d.meta ? 'salaryMonth' and not d.meta ? 'payrollRunId') as month`);
  return [r?.upto, r?.month ? monthEnd(`${r.month}-01`) : null].filter(Boolean).sort().at(-1) ?? null;
}

/** Salary for a stretch, as a run row would work it out (attendance included, no advance set off). */
export async function salaryPreview(db: Db, bid: number, userId: number, from: string, to: string) {
  const inputs = await payInputs(db, bid, [userId]);
  const a = (await fromAttendance(db, bid, { periodFrom: from, periodTo: to }, [userId], inputs)).get(userId);
  const inp = inputs.get(userId)!;
  const ded = await deductionContext(db, bid, [userId]);
  try {
    const c = calcPay({ periodFrom: from, periodTo: to, joinedOn: inp.joinedOn, leftOn: null, pay: inp.pay, allowances: inp.allowances, items: inp.items,
      units: a?.figures.units, unpaidDays: a?.figures.unpaidDays, overtimeHours: a?.figures.overtimeHours, advance: "0", advanceOpen: "0",
      rules: ded.rules, person: ded.person.get(userId), optOuts: ded.optOuts.get(userId), salaryIs: ded.salaryIs });
    return c ? { ...c, amount: new Decimal(c.gross).minus(c.deductions).toFixed(2), attendance: a?.summary ?? null } : null;
  } catch { return null; }
}

/**
 * The month's wage end of service and leave pay are worked on, on a day: basic as a month (daily × 30, hourly ×
 * hours a day × 30, weekly ÷ 7 × 30, yearly ÷ 12) plus allowances on benefit types ticked "counts for end of service".
 */
export async function eosWage(db: Db, bid: number, userId: number, day: string) {
  const inputs = await payInputs(db, bid, [userId]);
  const row = rowOn(inputs.get(userId)?.pay ?? [], day);
  if (!row) return null;
  const r = new Decimal(row.rate);
  const basic = (row.basis === "monthly" ? r : row.basis === "yearly" ? r.div(12) : row.basis === "weekly" ? r.div(7).times(30) : row.basis === "daily" ? r.times(30) : r.times(row.hoursPerDay).times(30)).toDecimalPlaces(2);
  const allows = await db.select({ name: s.hrBenefitTypes.name, calc: s.hrBenefitTypes.calc, amount: s.staffBenefits.amount, startsOn: s.staffBenefits.startsOn, endsOn: s.staffBenefits.endsOn })
    .from(s.staffBenefits).innerJoin(s.hrBenefitTypes, eq(s.hrBenefitTypes.id, s.staffBenefits.benefitTypeId))
    .where(and(eq(s.staffBenefits.businessId, bid), eq(s.staffBenefits.userId, userId), isNull(s.staffBenefits.deletedAt), eq(s.staffBenefits.active, true),
      eq(s.hrBenefitTypes.kind, "allowance"), eq(s.hrBenefitTypes.inEos, true)));
  const parts = [{ name: "Basic", amount: basic.toFixed(2) }];
  let wage = basic;
  for (const a of allows) {
    if (a.amount == null || (a.startsOn && iso(a.startsOn)! > day) || (a.endsOn && iso(a.endsOn)! < day)) continue;
    const v = (a.calc === "percent_of_basic" ? basic.times(a.amount).div(100) : new Decimal(a.amount)).toDecimalPlaces(2);
    parts.push({ name: a.name, amount: v.toFixed(2) }); wage = wage.plus(v);
  }
  return { wage: wage.toFixed(2), basis: row.basis, parts };
}

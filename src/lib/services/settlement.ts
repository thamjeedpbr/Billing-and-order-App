import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import type { EosRuleKind, LeavingReason, SettlementLine, SettlementStatus } from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { assertServerSession, type Session } from "@/lib/auth/session";
import { assertAccountsMine, payingBranch } from "@/lib/auth/locations";
import { logEvent } from "@/lib/db/log";
import { REASON_LABELS } from "@/lib/hrm-labels";
import { businessCountry } from "@/lib/countries";
import { eosCalc, eosDefaults, eosKindFor, leaveOnLeaving, serviceWords, type EosRule } from "@/lib/eos-calc";
import { nextNumber } from "./numbering";
import { createExpenseTx } from "./expense-post";
import { cancelExpenseTx } from "./expense-cancel";
import { applyStaffAdvance, staffAdvanceOpen } from "./money-post";
import { refreshPaid } from "./documents";
import { paymentMethodsFor } from "./sale-post";
import { openRegisterFor } from "./register";
import { cancelRunTx, eosWage, paidUpToFor, postSalaryRunTx, salaryPreview } from "./payroll";
import { leaveBalances } from "./attendance";
import { today } from "./hrm";
import type { Tx } from "./stock";
import { atLocalDate } from "@/lib/dates";
import { assertDayOpen } from "./day-lock";
import { assertOpenPeriod } from "./period-lock";

/**
 * docs/32 §9 — Staff & HR, phase H4: the end-of-service rule, the final settlement when someone leaves (salary to the
 * last day, leave not taken, end-of-service money, extras, less advances), and what everyone would be owed today.
 * Approving posts like payroll: the salary as a one-person run, the rest as expenses "for" the person, the advance
 * set off; paying settles them through their staff ledger. Not a "use server" file: actions in settlement-actions.ts.
 */

type Db = Awaited<ReturnType<typeof getDb>> | Tx;
const iso = (v: unknown) => (v == null || v === "" ? null : String(v).slice(0, 10));
const f2 = (n: number) => String(Math.round(n * 100) / 100);
const addDay = (d: string) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };
const D = (v: Decimal.Value | null | undefined) => new Decimal(v == null || v === "" ? 0 : v);
const LEAVE_DAY = 30;

// ───────────────────────────── the rule ─────────────────────────────

export async function eosRule(db: Db, session: Pick<Session, "business">): Promise<EosRule & { saved: boolean }> {
  const bid = session.business!.id;
  const [r] = await db.select().from(s.hrEosRules).where(eq(s.hrEosRules.businessId, bid));
  if (!r) return { ...eosDefaults(eosKindFor(businessCountry(session.business).code)), saved: false };
  return { rule: r.rule, tiers: r.tiers, resign: r.resign, minYears: Number(r.minYears), dayDivisor: Number(r.dayDivisor), completedYears: r.completedYears,
    capMonths: r.capMonths == null ? null : Number(r.capMonths), capAmount: r.capAmount == null ? null : Number(r.capAmount), saved: true };
}

export async function saveEosRuleTx(tx: Tx, session: Session, input: EosRule & { inEosTypeIds: number[]; encashTypeIds: number[] }) {
  const bid = session.business!.id;
  const tiers = [...input.tiers].sort((a, b) => a.from - b.from);
  for (const [i, t] of tiers.entries()) {
    if (t.to != null && t.to <= t.from) throw new AppError(`Band ${i + 1}: "to" must be after "from"`);
    if (t.days < 0 || t.days > 366) throw new AppError(`Band ${i + 1}: days a year must be 0–366`);
  }
  if (input.rule !== "none" && !tiers.length) throw new AppError("Add at least one band, or pick None");
  const values = { rule: input.rule, tiers, resign: [...input.resign].sort((a, b) => a.from - b.from), minYears: String(input.minYears), dayDivisor: String(input.dayDivisor || 30),
    completedYears: input.completedYears, capMonths: input.capMonths == null ? null : String(input.capMonths), capAmount: input.capAmount == null ? null : String(input.capAmount), updatedAt: new Date() };
  await tx.insert(s.hrEosRules).values({ businessId: bid, ...values }).onConflictDoUpdate({ target: s.hrEosRules.businessId, set: values });
  await tx.update(s.hrBenefitTypes).set({ inEos: sql`${s.hrBenefitTypes.id} in (${sql.join([0, ...input.inEosTypeIds].map((i) => sql`${i}`), sql`, `)})` }).where(eq(s.hrBenefitTypes.businessId, bid));
  await tx.update(s.hrLeaveTypes).set({ encash: sql`${s.hrLeaveTypes.id} in (${sql.join([0, ...input.encashTypeIds].map((i) => sql`${i}`), sql`, `)})` }).where(eq(s.hrLeaveTypes.businessId, bid));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "hr_eos_rule", entityId: bid, action: "updated", changes: { rule: input.rule } });
  return { ok: true };
}

/** First use (once per business): the country's rule, housing counted in Saudi, annual / earned leave paid out on leaving. */
export async function ensureEosDefaults(session: Session) {
  const db = await getDb(); const bid = session.business!.id;
  const [any] = await db.select({ id: s.hrEosRules.id }).from(s.hrEosRules).where(eq(s.hrEosRules.businessId, bid)).limit(1);
  if (any) return;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('hr_eos'), ${bid}::int)`);
    const [again] = await tx.select({ id: s.hrEosRules.id }).from(s.hrEosRules).where(eq(s.hrEosRules.businessId, bid)).limit(1);
    if (again) return;
    const r = eosDefaults(eosKindFor(businessCountry(session.business).code));
    await tx.insert(s.hrEosRules).values({ businessId: bid, rule: r.rule, tiers: r.tiers, resign: r.resign, minYears: String(r.minYears), dayDivisor: String(r.dayDivisor),
      completedYears: r.completedYears, capMonths: r.capMonths == null ? null : String(r.capMonths), capAmount: r.capAmount == null ? null : String(r.capAmount) });
    if (r.rule === "SA") await tx.update(s.hrBenefitTypes).set({ inEos: true }).where(and(eq(s.hrBenefitTypes.businessId, bid), sql`lower(${s.hrBenefitTypes.name}) like 'housing%'`));
    await tx.update(s.hrLeaveTypes).set({ encash: true }).where(and(eq(s.hrLeaveTypes.businessId, bid), sql`lower(${s.hrLeaveTypes.name}) in ('annual leave', 'earned leave')`));
  });
}

// ───────────────────────────── working a settlement out ─────────────────────────────

const REASON_STATUS: Record<LeavingReason, s.StaffStatus> = { resigned: "resigned", terminated: "terminated", contract_end: "terminated" };

async function person(tx: Db, bid: number, userId: number) {
  const [u] = await tx.select({ id: s.users.id, name: sql<string>`trim(${s.users.firstName} || ' ' || coalesce(${s.users.lastName}, ''))`, isSuperAdmin: s.users.isSuperAdmin,
    joinedOn: s.staffProfiles.joinedOn, locationId: sql<number | null>`coalesce(${s.staffProfiles.locationId}, ${s.users.defaultLocationId})` })
    .from(s.users).leftJoin(s.staffProfiles, eq(s.staffProfiles.userId, s.users.id)).where(and(eq(s.users.id, userId), eq(s.users.businessId, bid), isNull(s.users.deletedAt)));
  if (!u || u.isSuperAdmin) throw new AppError("That staff member was not found");
  return { ...u, joinedOn: iso(u.joinedOn), locationId: u.locationId == null ? null : Number(u.locationId) };
}

/** Every worked-out line for this person leaving on `lastDay`; `keep` = lines already on the sheet (typed amounts, extras stay). */
async function workOut(tx: Db, session: Session, userId: number, lastDay: string, reason: LeavingReason, keep: SettlementLine[] = []) {
  const bid = session.business!.id;
  const p = await person(tx, bid, userId);
  if (p.joinedOn && lastDay < p.joinedOn) throw new AppError("The last day is before they joined", "lastDay");
  const [rule, w, upto, adv] = await Promise.all([eosRule(tx, session), eosWage(tx, bid, userId, lastDay), paidUpToFor(tx, bid, userId), staffAdvanceOpen(tx as Tx, bid, userId)]);
  const wage = D(w?.wage);
  const lines: SettlementLine[] = [];
  const kept = (k: SettlementLine["key"]) => keep.find((l) => l.key === k && l.typed);
  // salary from the day after they were paid up to, to the last day
  const from = upto ? addDay(upto) : p.joinedOn;
  let salaryFrom: string | null = null;
  if (from && from <= lastDay) {
    const c = await salaryPreview(tx, bid, userId, from, lastDay);
    if (c && D(c.amount).gt(0)) {
      salaryFrom = from;
      lines.push({ key: "salary", name: "Salary to the last day", amount: c.amount,
        note: `${from === lastDay ? from : `${from} – ${lastDay}`} · ${c.basis === "daily" || c.basis === "hourly" ? `${c.units} ${c.basis === "hourly" ? "hours" : "days"}` : `${c.paidDays} days`}${c.attendance ? " · from attendance" : ""}` });
    }
  } else if (upto && upto >= lastDay) lines.push({ key: "salary", name: "Salary to the last day", amount: "0.00", note: upto === lastDay ? `Already paid up to the last day` : `Already paid up to ${upto}, after the last day — take any overpaid salary back with a deduction` });
  // leave not taken (types paid out on leaving), at a day = month ÷ 30
  const encash = await tx.select({ id: s.hrLeaveTypes.id }).from(s.hrLeaveTypes).where(and(eq(s.hrLeaveTypes.businessId, bid), isNull(s.hrLeaveTypes.deletedAt), eq(s.hrLeaveTypes.encash, true)));
  if (encash.length) {
    const bal = (await leaveBalances(tx, bid, Number(lastDay.slice(0, 4)), [userId])).filter((b) => b.limited && encash.some((e) => e.id === b.leaveTypeId))
      .map((b) => leaveOnLeaving(b, p.joinedOn, lastDay)).filter((b) => b.left > 0);
    const days = bal.reduce((a, b) => a + b.left, 0);
    const t = kept("leave");
    const calc = wage.div(LEAVE_DAY).times(days).toFixed(2);
    if (days > 0 || t) lines.push({ key: "leave", name: "Leave not taken", typed: !!t, amount: t ? t.amount : calc, calc,
      note: `${bal.map((b) => b.words).join("; ") || "none left"} · ${f2(days)} days × ${wage.div(LEAVE_DAY).toFixed(2)} a day (month ÷ ${LEAVE_DAY})` });
  }
  // end of service
  const e = eosCalc(rule, wage, p.joinedOn, lastDay, reason);
  const te = kept("eos");
  if (rule.rule !== "none") lines.push({ key: "eos", name: "End of service", typed: !!te, amount: te ? te.amount : e.amount, calc: e.amount,
    note: `${p.joinedOn ? serviceWords(p.joinedOn, lastDay) : "no joining date"} · ${e.words}${e.shareWords ? ` · ${e.shareWords}` : ""}` });
  // what was added by hand
  for (const l of keep) if (l.key === "add" || l.key === "deduct") lines.push(l);
  // advance they still owe
  const ta = kept("advance");
  if (adv.gt(0) || ta) lines.push({ key: "advance", name: "Advance not set off", typed: !!ta, amount: ta ? ta.amount : adv.toFixed(2), calc: adv.toFixed(2), note: `Their staff account owes ${adv.toFixed(2)}` });
  return { person: p, wage: wage.toFixed(2), wageParts: w?.parts ?? [], salaryFrom, lines, total: totalOf(lines), eos: e, rule };
}

const minus = (k: SettlementLine["key"]) => k === "deduct" || k === "advance";
export const totalOf = (lines: SettlementLine[]) => lines.reduce((a, l) => (minus(l.key) ? a.minus(l.amount) : a.plus(l.amount)), new Decimal(0)).toFixed(2);

async function lock(tx: Tx, bid: number, id: number) {
  const [r] = await tx.select().from(s.staffSettlements).where(and(eq(s.staffSettlements.id, id), eq(s.staffSettlements.businessId, bid))).for("update");
  if (!r) throw new AppError("That settlement was not found");
  return { ...r, lastDay: iso(r.lastDay)!, joinedOn: iso(r.joinedOn), salaryFrom: iso(r.salaryFrom) };
}
const mustBeDraft = (r: { status: SettlementStatus }) => { if (r.status !== "draft") throw new AppError("This settlement is already approved — cancel it to change it"); };

export async function startSettlementTx(tx: Tx, session: Session, input: { userId: number; lastDay: string; reason: LeavingReason; notes: string | null }) {
  const bid = session.business!.id;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('settlement:' || ${bid} || ':' || ${input.userId}))`);
  const [open] = await tx.select({ id: s.staffSettlements.id, no: s.staffSettlements.settlementNo }).from(s.staffSettlements)
    .where(and(eq(s.staffSettlements.businessId, bid), eq(s.staffSettlements.userId, input.userId), sql`${s.staffSettlements.status} <> 'cancelled'`));
  if (open) throw new AppError(`They already have settlement ${open.no} — open it from their page`);
  const w = await workOut(tx, session, input.userId, input.lastDay, input.reason);
  const no = await nextNumber(tx as never, { businessId: bid, locationId: w.person.locationId, docType: "settlement", timeZone: session.business!.timeZone, fyStartMonth: session.business!.fyStartMonth ?? 4 });
  const [r] = await tx.insert(s.staffSettlements).values({ businessId: bid, settlementNo: no, userId: input.userId, joinedOn: w.person.joinedOn, lastDay: input.lastDay, reason: input.reason,
    wage: w.wage, salaryFrom: w.salaryFrom, lines: w.lines, total: w.total, locationId: w.person.locationId, notes: input.notes, createdBy: session.user.id }).returning({ id: s.staffSettlements.id });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "staff_settlement", entityId: r!.id, action: "created", changes: { no, userId: input.userId, lastDay: input.lastDay, total: w.total } });
  return { id: r!.id, no };
}

/** Draft: change the last day / reason / note, type an amount over, add or remove an extra — then everything is worked out again. */
export async function updateSettlementTx(tx: Tx, session: Session, id: number, input: {
  lastDay?: string; reason?: LeavingReason; notes?: string | null;
  set?: { key: "leave" | "eos" | "advance"; amount: number | null };
  add?: { key: "add" | "deduct"; name: string; amount: number; note: string | null };
  remove?: number;
}) {
  const bid = session.business!.id;
  const r = await lock(tx, bid, id);
  mustBeDraft(r);
  let keep = r.lines.filter((l) => l.typed || l.key === "add" || l.key === "deduct");
  if (input.set) {
    keep = keep.filter((l) => l.key !== input.set!.key);
    if (input.set.amount != null) keep.push({ key: input.set.key, name: "", note: null, amount: new Decimal(input.set.amount).toFixed(2), typed: true });
  }
  if (input.remove != null) { const l = r.lines[input.remove]; if (l && (l.key === "add" || l.key === "deduct")) keep = keep.filter((k) => k !== l); }
  if (input.add) keep.push({ key: input.add.key, name: input.add.name, note: input.add.note, amount: new Decimal(input.add.amount).toFixed(2) });
  const lastDay = input.lastDay ?? r.lastDay, reason = input.reason ?? r.reason;
  const w = await workOut(tx, session, r.userId, lastDay, reason, keep);
  await tx.update(s.staffSettlements).set({ lastDay, reason, notes: input.notes === undefined ? r.notes : input.notes, joinedOn: w.person.joinedOn, wage: w.wage, salaryFrom: w.salaryFrom,
    lines: w.lines, total: w.total, updatedAt: new Date() }).where(eq(s.staffSettlements.id, id));
  return { id, userId: r.userId, total: w.total };
}

/**
 * Approve: salary → a one-person payroll run (approved); leave, end of service and extras → expenses for the person
 * (deductions come off them, largest first); the advance is set off against them; their status, last day and
 * reason are set and their sign-in is turned off. Everything is in this transaction.
 */
export async function approveSettlementTx(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const r = await lock(tx, bid, id);
  mustBeDraft(r);
  // worked out again first, so nothing on the sheet is stale (a payment or attendance since)
  await updateSettlementTx(tx, session, id, {});
  const fresh = await lock(tx, bid, id);
  if (new Decimal(fresh.total).lt(0)) throw new AppError("They owe more than they get — reduce the deductions or the advance set off, and collect the rest from them");
  const p = await person(tx, bid, r.userId);
  const [firstLoc] = await tx.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt))).orderBy(s.locations.id).limit(1);
  const locationId = fresh.locationId ?? p.locationId ?? firstLoc?.id ?? 0;
  const lines = fresh.lines.map((l) => ({ ...l }));
  const docs: number[] = [];
  let runId: number | null = null;
  const salary = lines.find((l) => l.key === "salary");
  if (salary && fresh.salaryFrom && D(salary.amount).gt(0)) {
    const run = await postSalaryRunTx(tx, session, { userId: r.userId, periodFrom: fresh.salaryFrom, periodTo: fresh.lastDay, units: null, advance: 0, payDate: fresh.lastDay, locationId: fresh.locationId, notes: `Final settlement ${fresh.settlementNo} — ${p.name}` });
    runId = run.runId;
    const [l] = await tx.select({ doc: s.payrollLines.expenseDocumentId }).from(s.payrollLines).where(eq(s.payrollLines.id, run.lineId));
    if (l?.doc) { docs.push(l.doc); salary.documentId = l.doc; }
  }
  // the rest as expenses, deductions taken off the largest first
  const gets = lines.filter((l) => l.key === "leave" || l.key === "eos" || l.key === "add").filter((l) => D(l.amount).gt(0));
  let ded = lines.filter((l) => l.key === "deduct").reduce((a, l) => a.plus(l.amount), new Decimal(0));
  const net = new Map(gets.map((l) => [l, D(l.amount)]));
  for (const l of [...gets].sort((a, b) => D(b.amount).cmp(D(a.amount)))) { const take = Decimal.min(ded, net.get(l)!); net.set(l, net.get(l)!.minus(take)); ded = ded.minus(take); }
  if (ded.gt(0.005)) throw new AppError("The deductions are more than the leave, end of service and extras — take the rest from the salary on the run, or reduce them");
  const heads: Record<string, string[]> = { leave: ["Leave encashment"], eos: ["End of service benefits", "Gratuity"], add: ["Staff benefits"] };
  for (const l of gets) {
    const amount = net.get(l)!.toDecimalPlaces(2);
    if (amount.lte(0)) continue;
    const exp = await createExpenseTx(tx, session, {
      expenseCategoryId: await categoryByName(tx, bid, heads[l.key]!), locationId, docDate: fresh.lastDay, amount: amount.toNumber(), taxAmount: 0, contactId: null, expenseForUserId: r.userId,
      referenceNo: fresh.settlementNo, notes: `${l.name} — ${p.name} (final settlement)`, payNow: false, paymentMethodId: null, accountId: null, paymentRef: null,
      meta: { settlementId: id, settlementNo: fresh.settlementNo, settlementLine: l.key },
    });
    l.documentId = exp.id; docs.push(exp.id);
  }
  // advance set off, up to the sheet's figure
  let adv = D(lines.find((l) => l.key === "advance")?.amount);
  for (const d of docs) {
    if (adv.lte(0.005)) break;
    const [before] = await tx.select({ paid: s.documents.paidTotal }).from(s.documents).where(eq(s.documents.id, d));
    await applyStaffAdvance(tx, bid, r.userId, d, adv);
    const [after] = await tx.select({ paid: s.documents.paidTotal }).from(s.documents).where(eq(s.documents.id, d));
    adv = adv.minus(D(after?.paid).minus(D(before?.paid)));
  }
  // they have left
  await tx.insert(s.staffProfiles).values({ businessId: bid, userId: r.userId, status: REASON_STATUS[fresh.reason], leftOn: fresh.lastDay, leavingReason: REASON_LABELS[fresh.reason] })
    .onConflictDoUpdate({ target: s.staffProfiles.userId, set: { status: REASON_STATUS[fresh.reason], leftOn: fresh.lastDay, leavingReason: sql`coalesce(${s.staffProfiles.leavingReason}, ${REASON_LABELS[fresh.reason]})`, updatedAt: new Date() } });
  await tx.update(s.users).set({ allowLogin: false, updatedAt: new Date() }).where(eq(s.users.id, r.userId));
  const owed = await owedOn(tx, docs);
  await tx.update(s.staffSettlements).set({ status: owed.gt(0.005) ? "approved" : "paid", lines, payrollRunId: runId, approvedBy: session.user.id, approvedAt: new Date(), updatedAt: new Date() }).where(eq(s.staffSettlements.id, id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "staff_settlement", entityId: id, action: "approved", changes: { no: fresh.settlementNo, total: fresh.total } });
  return { id, userId: r.userId, owed: owed.toFixed(2) };
}

async function categoryByName(tx: Tx, bid: number, names: string[]) {
  for (const n of names) {
    const [c] = await tx.select({ id: s.expenseCategories.id }).from(s.expenseCategories).where(and(eq(s.expenseCategories.businessId, bid), sql`lower(${s.expenseCategories.name}) = lower(${n})`, isNull(s.expenseCategories.deletedAt))).limit(1);
    if (c) return c.id;
  }
  const [c] = await tx.insert(s.expenseCategories).values({ businessId: bid, name: names[0]! }).returning({ id: s.expenseCategories.id });
  return c!.id;
}

/** The settlement's documents (salary run line + its own expenses). */
function docsOf(r: { lines: SettlementLine[] }) { return r.lines.map((l) => l.documentId).filter((d): d is number => !!d); }
async function owedOn(tx: Db, docs: number[]) {
  if (!docs.length) return new Decimal(0);
  const [r] = await tx.execute<{ v: string }>(sql`select coalesce(sum(grand_total - paid_total), 0) as v from documents where id in (${sql.join(docs.map((d) => sql`${d}`), sql`, `)}) and status = 'final'`);
  return D(r?.v);
}

/** Pay what is left: one payment per document on their staff ledger. */
export async function paySettlementTx(tx: Tx, session: Session, input: { id: number; paymentMethodId: number; accountId: number | null; paidOn: string; referenceNo: string | null }) {
  const bid = session.business!.id;
  const r = await lock(tx, bid, input.id);
  if (r.status !== "approved") throw new AppError(r.status === "draft" ? "Approve the settlement before paying it" : r.status === "paid" ? "This settlement is already paid" : "This settlement is cancelled");
  const [m] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: input.paymentMethodId, accountId: input.accountId, amount: 1, referenceNo: null, tendered: null }], { locationId: payingBranch(session) });
  if (!m || m.kind === "credit") throw new AppError("Pick how it was paid", "paymentMethodId");
  await assertAccountsMine(tx, session, [input.accountId]);
  const reg = await openRegisterFor(tx, session.user.id);
  const docs = docsOf(r);
  const rows = docs.length ? await tx.select({ id: s.documents.id, locationId: s.documents.locationId, due: sql<string>`${s.documents.grandTotal} - ${s.documents.paidTotal}` })
    .from(s.documents).where(and(inArray(s.documents.id, docs), eq(s.documents.status, "final"))).for("update") : [];
  // the business's own day, and never into a locked period (review H5)
  const at = atLocalDate(input.paidOn, session.business!.timeZone);
  await assertOpenPeriod(tx, bid, at);
  for (const b of new Set(rows.map((d) => d.locationId))) await assertDayOpen(tx, bid, { id: b }, at);
  let total = new Decimal(0);
  for (const d of rows) {
    const due = D(d.due).toDecimalPlaces(2);
    if (due.lte(0)) continue;
    const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: d.locationId, contactId: null, ledgerKey: `staff:${r.userId}`, direction: "out", paymentMethodId: input.paymentMethodId,
      accountId: input.accountId ?? m.defaultAccountId ?? null, cashRegisterId: reg?.id ?? null, amount: due.toFixed(4), paidAt: at, referenceNo: input.referenceNo,
      note: `Final settlement · ${r.settlementNo}`, createdBy: session.user.id }).returning({ id: s.payments.id });
    await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: d.id, amount: due.toFixed(4) });
    await refreshPaid(tx, d.id);
    total = total.plus(due);
  }
  if (total.lte(0)) throw new AppError("Nothing is left to pay");
  await tx.update(s.staffSettlements).set({ status: "paid", updatedAt: new Date() }).where(eq(s.staffSettlements.id, r.id));
  if (r.payrollRunId) await tx.execute(sql`update payroll_runs set status = 'paid', updated_at = now() where id = ${r.payrollRunId} and status = 'approved'`);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "staff_settlement", entityId: r.id, action: "paid", changes: { total: total.toFixed(2) } });
  return { id: r.id, userId: r.userId, paid: total.toFixed(2) };
}

/** Cancel: a draft is dropped; an approved / paid one has its run and expenses cancelled (money paid stays as an advance). Status on the profile stays. */
export async function cancelSettlementTx(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const r = await lock(tx, bid, id);
  if (r.status === "cancelled") throw new AppError("This settlement is already cancelled");
  if (r.status !== "draft") {
    if (r.payrollRunId) await cancelRunTx(tx, session, r.payrollRunId);
    for (const d of docsOf(r)) {
      const [doc] = await tx.select().from(s.documents).where(and(eq(s.documents.id, d), eq(s.documents.businessId, bid))).for("update");
      if (doc && doc.status !== "cancelled" && !(doc.meta as Record<string, unknown>)?.payrollRunId) await cancelExpenseTx(tx, session, doc);
    }
  }
  await tx.update(s.staffSettlements).set({ status: "cancelled", cancelledAt: new Date(), updatedAt: new Date() }).where(eq(s.staffSettlements.id, id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "staff_settlement", entityId: id, action: "cancelled", changes: { was: r.status } });
  return { id, userId: r.userId };
}

// ───────────────────────────── reads ─────────────────────────────

export async function getSettlement(session: Session, id: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [r] = await db.select({ st: s.staffSettlements, name: sql<string>`trim(${s.users.firstName} || ' ' || coalesce(${s.users.lastName}, ''))`, designation: s.hrDesignations.name,
    location: s.locations.name, runNo: s.payrollRuns.runNo, approvedByName: sql<string | null>`(select trim(first_name || ' ' || coalesce(last_name, '')) from users where id = ${s.staffSettlements.approvedBy})` })
    .from(s.staffSettlements).innerJoin(s.users, eq(s.users.id, s.staffSettlements.userId))
    .leftJoin(s.staffProfiles, eq(s.staffProfiles.userId, s.staffSettlements.userId)).leftJoin(s.hrDesignations, eq(s.hrDesignations.id, s.staffProfiles.designationId))
    .leftJoin(s.locations, eq(s.locations.id, s.staffSettlements.locationId)).leftJoin(s.payrollRuns, eq(s.payrollRuns.id, s.staffSettlements.payrollRunId))
    .where(and(eq(s.staffSettlements.id, id), eq(s.staffSettlements.businessId, bid)));
  if (!r) return null;
  const docs = docsOf(r.st);
  const docRows = docs.length ? await db.select({ id: s.documents.id, docNo: s.documents.docNo, status: s.documents.status, grand: s.documents.grandTotal, paid: s.documents.paidTotal }).from(s.documents).where(inArray(s.documents.id, docs)) : [];
  const owed = docRows.filter((d) => d.status === "final").reduce((a, d) => a.plus(D(d.grand).minus(d.paid)), new Decimal(0));
  const wage = r.st.status === "draft" ? await eosWage(db, bid, r.st.userId, iso(r.st.lastDay)!) : null;
  return { ...r.st, lastDay: iso(r.st.lastDay)!, joinedOn: iso(r.st.joinedOn), salaryFrom: iso(r.st.salaryFrom), name: r.name, designation: r.designation, location: r.location, runNo: r.runNo,
    approvedByName: r.approvedByName, docs: docRows.map((d) => ({ ...d, due: D(d.grand).minus(d.paid).toFixed(2) })), owed: owed.toFixed(2), wageParts: wage?.parts ?? null,
    service: r.st.joinedOn ? serviceWords(iso(r.st.joinedOn)!, iso(r.st.lastDay)!) : null };
}

/** Settlements per page of the list; `total` on each row counts them all. */
export const SETTLEMENTS_PAGE = 200;

export async function listSettlements(session: Session, q: { userId?: number; page?: number } = {}) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  return db.select({ id: s.staffSettlements.id, no: s.staffSettlements.settlementNo, userId: s.staffSettlements.userId, lastDay: s.staffSettlements.lastDay, reason: s.staffSettlements.reason,
    status: s.staffSettlements.status, total: s.staffSettlements.total, name: sql<string>`trim(${s.users.firstName} || ' ' || coalesce(${s.users.lastName}, ''))`,
    count: sql<number>`(count(*) over ())::int` })
    .from(s.staffSettlements).innerJoin(s.users, eq(s.users.id, s.staffSettlements.userId))
    .where(and(eq(s.staffSettlements.businessId, bid), q.userId ? eq(s.staffSettlements.userId, q.userId) : undefined))
    .orderBy(desc(s.staffSettlements.id)).limit(SETTLEMENTS_PAGE).offset((Math.max(1, q.page ?? 1) - 1) * SETTLEMENTS_PAGE);
}

export type EosOwedRow = { userId: number; name: string; designation: string | null; joinedOn: string | null; service: string | null; wage: string; leaveDays: number; leaveValue: string; ifEnded: string; ifResigned: string; note: string | null };

/** If everyone still working left today: end of service when ended by us and when they resign, and leave to pay out. */
export async function eosOwed(session: Session, asOf?: string) {
  assertServerSession(session);
  return eosOwedIn(await getDb(), session, asOf);
}
/** The report's working, on a given connection (tests run it inside their rolled-back transaction). */
export async function eosOwedIn(db: Db, session: Session, asOf?: string) {
  const bid = session.business!.id;
  const day = asOf ?? today(session);
  const rule = await eosRule(db, session);
  const people = await db.execute<{ id: number; name: string; designation: string | null; joined_on: string | null }>(sql`
    select u.id, trim(u.first_name || ' ' || coalesce(u.last_name, '')) as name, d.name as designation, p.joined_on::text
      from users u left join staff_profiles p on p.user_id = u.id left join hr_designations d on d.id = p.designation_id
     where u.business_id = ${bid} and u.deleted_at is null and not u.is_super_admin and coalesce(p.status, 'active') in ('active', 'on_leave')
       and exists (select 1 from staff_pay sp where sp.user_id = u.id and sp.business_id = ${bid} and sp.effective_from <= ${day}::date)
     order by u.first_name, u.last_name, u.id`);
  const ids = people.map((p) => Number(p.id));
  const encash = await db.select({ id: s.hrLeaveTypes.id }).from(s.hrLeaveTypes).where(and(eq(s.hrLeaveTypes.businessId, bid), isNull(s.hrLeaveTypes.deletedAt), eq(s.hrLeaveTypes.encash, true)));
  const bals = encash.length ? await leaveBalances(db, bid, Number(day.slice(0, 4)), ids) : [];
  const rows: EosOwedRow[] = [];
  for (const p of people) {
    const uid = Number(p.id);
    const w = await eosWage(db, bid, uid, day);
    const wage = D(w?.wage);
    const ended = eosCalc(rule, wage, p.joined_on, day, "terminated"), resigned = eosCalc(rule, wage, p.joined_on, day, "resigned");
    const leaveDays = bals.filter((b) => b.userId === uid && b.limited && encash.some((e) => e.id === b.leaveTypeId)).reduce((a, b) => a + leaveOnLeaving(b, p.joined_on, day).left, 0);
    rows.push({ userId: uid, name: p.name, designation: p.designation, joinedOn: p.joined_on, service: p.joined_on ? serviceWords(p.joined_on, day) : null, wage: wage.toFixed(2), leaveDays,
      leaveValue: wage.div(LEAVE_DAY).times(leaveDays).toFixed(2), ifEnded: ended.amount, ifResigned: resigned.amount, note: Number(ended.amount) ? null : ended.words });
  }
  const sum = (k: "ifEnded" | "ifResigned" | "leaveValue") => rows.reduce((a, r) => a.plus(r[k]), new Decimal(0)).toFixed(2);
  return { day, rule, rows, totals: { ifEnded: sum("ifEnded"), ifResigned: sum("ifResigned"), leaveValue: sum("leaveValue") } };
}

/** HR settings › End of service: the rule and the benefit / leave types it ticks. */
export async function eosSettings(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [rule, benefits, leaves] = await Promise.all([
    eosRule(db, session),
    db.select({ id: s.hrBenefitTypes.id, name: s.hrBenefitTypes.name, on: s.hrBenefitTypes.inEos }).from(s.hrBenefitTypes).where(and(eq(s.hrBenefitTypes.businessId, bid), isNull(s.hrBenefitTypes.deletedAt), eq(s.hrBenefitTypes.kind, "allowance"))).orderBy(asc(s.hrBenefitTypes.sortOrder)),
    db.select({ id: s.hrLeaveTypes.id, name: s.hrLeaveTypes.name, on: s.hrLeaveTypes.encash, paid: s.hrLeaveTypes.paid }).from(s.hrLeaveTypes).where(and(eq(s.hrLeaveTypes.businessId, bid), isNull(s.hrLeaveTypes.deletedAt))).orderBy(asc(s.hrLeaveTypes.sortOrder)),
  ]);
  return { rule, benefits, leaves };
}
export type { EosRuleKind };

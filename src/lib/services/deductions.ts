import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import type { DeductionCondition, DeductionMethod, DeductionRounding, DeductionSlab, HrPaySettings } from "@/lib/db/schema";
import { getControlDb, getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { assertServerSession, type Session } from "@/lib/auth/session";
import { logEvent } from "@/lib/db/log";
import { businessCountry, countryByCode } from "@/lib/countries";
import { resolveBaseParts } from "@/lib/deduction-presets";
import type { PersonIn, RuleIn } from "@/lib/deduction-calc";
import { postMoneyVoucherTx } from "./money-post";
import { today } from "./hrm";
import type { Tx } from "./stock";

/**
 * docs/32 §7.6 — deduction rules (PF, ESI, professional tax, GOSI …), set once for the business and applied to every
 * payroll run: what each takes from salary, what the business pays on top, and where the money is owed until it is
 * paid to the government (a Provisions & Payables ledger per rule). The maths is in lib/deduction-calc.ts; posting on
 * approve is in payroll.ts; Government dues (owed per rule per month, and paying it) is here.
 */

type Db = Awaited<ReturnType<typeof getDb>> | Tx;
const iso = (v: unknown) => (v == null || v === "" ? null : String(v).slice(0, 10));

// ───────────────────────────── settings ─────────────────────────────

export function hrPaySettings(b: { settings?: unknown } | null | undefined): HrPaySettings {
  return (((b?.settings ?? {}) as Record<string, unknown>).hrPay as HrPaySettings | undefined) ?? {};
}
async function readPaySettings(tx: Db, bid: number): Promise<HrPaySettings> {
  const [b] = await tx.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bid));
  return hrPaySettings(b);
}
async function writePaySettings(tx: Tx, bid: number, patch: HrPaySettings) {
  const next = { ...(await readPaySettings(tx, bid)), ...patch };
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{hrPay}', ${JSON.stringify(next)}::jsonb), updated_at = now() where id = ${bid}`);
}

export async function setSalaryIsTx(tx: Tx, session: Session, salaryIs: "gross" | "ctc") {
  const bid = session.business!.id;
  await writePaySettings(tx, bid, { salaryIs });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "business", entityId: bid, action: "updated", changes: { hrPay: { salaryIs } } });
  return { salaryIs };
}

// ───────────────────────────── accounts a rule posts to ─────────────────────────────

/** A Provisions & Payables ledger by name: the one that exists, else a new one. */
async function payableLedger(tx: Tx, bid: number, name: string) {
  const [l] = await tx.select({ id: s.ledgers.id }).from(s.ledgers).where(and(eq(s.ledgers.businessId, bid), sql`lower(${s.ledgers.name}) = lower(${name})`, isNull(s.ledgers.deletedAt))).limit(1);
  if (l) return l.id;
  const [n] = await tx.insert(s.ledgers).values({ businessId: bid, name, groupKey: "provisions", note: "Deductions held for the government until paid (Staff & HR › Government dues)" }).returning({ id: s.ledgers.id });
  return n!.id;
}
async function expenseHead(tx: Tx, bid: number, name: string) {
  const [c] = await tx.select({ id: s.expenseCategories.id }).from(s.expenseCategories).where(and(eq(s.expenseCategories.businessId, bid), sql`lower(${s.expenseCategories.name}) = lower(${name})`, isNull(s.expenseCategories.deletedAt))).limit(1);
  if (c) return c.id;
  const [n] = await tx.insert(s.expenseCategories).values({ businessId: bid, name }).returning({ id: s.expenseCategories.id });
  return n!.id;
}

// ───────────────────────────── presets ─────────────────────────────

type Starter = typeof s.deductionStarterRules.$inferSelect;

/** The country's starter rules (Super admin › Payroll rules), from the platform database. */
export async function starterRules(countryCode: string): Promise<Starter[]> {
  const db = await getControlDb();
  return db.select().from(s.deductionStarterRules)
    .where(and(eq(s.deductionStarterRules.countryCode, countryCode.toUpperCase()), eq(s.deductionStarterRules.isActive, true)))
    .orderBy(asc(s.deductionStarterRules.sortOrder), asc(s.deductionStarterRules.id));
}
const starterCountry = async (code: string) => ((await starterRules(code)).length ? countryByCode(code)?.name ?? code : null);

async function allowanceTypes(tx: Db, bid: number) {
  return tx.select({ id: s.hrBenefitTypes.id, name: s.hrBenefitTypes.name }).from(s.hrBenefitTypes)
    .where(and(eq(s.hrBenefitTypes.businessId, bid), eq(s.hrBenefitTypes.kind, "allowance"), isNull(s.hrBenefitTypes.deletedAt))).orderBy(asc(s.hrBenefitTypes.sortOrder));
}

const presetValues = (p: Starter, types: { id: number; name: string }[]) => ({
  name: p.name, shortName: p.shortName, baseParts: resolveBaseParts(p.baseParts, types), method: p.method,
  employeePct: p.employeePct, employerPct: p.employerPct, employeeFixed: p.employeeFixed, employerFixed: p.employerFixed,
  slabs: p.slabs ?? [], baseMin: p.baseMin, baseMax: p.baseMax, rounding: p.rounding, conditions: p.conditions, dueDay: p.dueDay,
});

/**
 * Load (or load again) the country's standard rules: missing ones are added (with their payable ledger and business
 * share head); ones already there get the standard figures back, keeping their on/off and accounts.
 */
export async function loadPresetsTx(tx: Tx, session: Session) {
  const bid = session.business!.id;
  const code = businessCountry(session.business).code;
  const presets = await starterRules(code);
  const types = await allowanceTypes(tx, bid);
  if (!presets.length) throw new AppError("There are no standard rules for this country — add your own with New rule");
  const have = await tx.select().from(s.hrDeductionRules).where(and(eq(s.hrDeductionRules.businessId, bid), isNull(s.hrDeductionRules.deletedAt)));
  let added = 0, reset = 0;
  for (const [i, p] of presets.entries()) {
    const old = have.find((r) => r.preset === p.key);
    if (old) { await tx.update(s.hrDeductionRules).set({ ...presetValues(p, types), updatedAt: new Date() }).where(eq(s.hrDeductionRules.id, old.id)); reset++; continue; }
    // a rule of the business's own with the same name keeps it; the preset takes a "(standard)" name
    const clash = have.some((r) => r.name.toLowerCase() === p.name.toLowerCase());
    await tx.insert(s.hrDeductionRules).values({
      businessId: bid, ...presetValues(p, types), name: clash ? `${p.name} (standard)` : p.name, preset: p.key, active: p.onWhenLoaded, sortOrder: i,
      payableLedgerId: await payableLedger(tx, bid, p.payableName),
      employerCategoryId: p.employerHeadName ? await expenseHead(tx, bid, p.employerHeadName) : null,
    });
    added++;
  }
  await writePaySettings(tx, bid, { presetsLoaded: code });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "deduction_rules", entityId: bid, action: "presets_loaded", changes: { country: code, added, reset } });
  return { added, reset, country: countryByCode(code)?.name ?? code };
}

/** First visit to the rules: a business whose country has standard rules gets them, once. */
export async function ensureDeductionDefaults(session: Session) {
  const db = await getDb(); const bid = session.business!.id;
  if (hrPaySettings(session.business as never).presetsLoaded) return;
  const code = businessCountry(session.business).code;
  if (!(await starterRules(code)).length) return;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('hr_deductions'), ${bid}::int)`);
    if ((await readPaySettings(tx, bid)).presetsLoaded) return;
    const [any] = await tx.select({ id: s.hrDeductionRules.id }).from(s.hrDeductionRules).where(eq(s.hrDeductionRules.businessId, bid)).limit(1);
    if (any) { await writePaySettings(tx, bid, { presetsLoaded: code }); return; }
    await loadPresetsTx(tx, session);
  });
}

// ───────────────────────────── rules ─────────────────────────────

export type RuleInput = {
  name: string; shortName: string | null; baseParts: string[]; method: DeductionMethod;
  employeePct: number; employerPct: number; employeeFixed: number; employerFixed: number; slabs: DeductionSlab[];
  baseMin: number | null; baseMax: number | null; rounding: DeductionRounding; conditions: DeductionCondition[];
  startsOn: string | null; endsOn: string | null; active: boolean;
  /** null = a new "<name> payable" ledger */
  payableLedgerId: number | null; employerCategoryId: number | null; dueDay: number;
};

/** The checks on a rule's figures, for business rules and the super admin's starter rules alike. */
export function checkFigures(input: Pick<RuleInput, "method" | "employeePct" | "employerPct" | "employeeFixed" | "employerFixed" | "slabs" | "baseMin" | "baseMax">) {
  if (input.method === "percent" && input.employeePct <= 0 && input.employerPct <= 0) throw new AppError("Enter what is taken from salary or what the business pays", "employeePct");
  if (input.method === "fixed" && input.employeeFixed <= 0 && input.employerFixed <= 0) throw new AppError("Enter what is taken from salary or what the business pays", "employeeFixed");
  if (input.method === "slab") {
    if (!input.slabs.length) throw new AppError("Add at least one slab", "slabs");
    const sorted = [...input.slabs].sort((a, b) => a.from - b.from);
    for (const [i, sl] of sorted.entries()) {
      if (sl.to != null && sl.to < sl.from) throw new AppError(`Slab ${i + 1} ends before it starts`, "slabs");
      const next = sorted[i + 1];
      if (next && (sl.to == null || sl.to >= next.from)) throw new AppError("Slabs overlap — each must end before the next starts", "slabs");
    }
  }
  if (input.baseMin != null && input.baseMax != null && input.baseMax < input.baseMin) throw new AppError("'At most' is below 'at least'", "baseMax");
}

async function checkRule(tx: Tx, bid: number, input: RuleInput) {
  if (!input.baseParts.length && input.method !== "fixed") throw new AppError("Pick what it is worked out on", "baseParts");
  for (const p of input.baseParts) {
    if (["basic", "all_allowances", "overtime", "extras"].includes(p)) continue;
    const m = /^allowance:(\d+)$/.exec(p);
    if (!m) throw new AppError("Pick what it is worked out on", "baseParts");
    const [t] = await tx.select({ id: s.hrBenefitTypes.id }).from(s.hrBenefitTypes).where(and(eq(s.hrBenefitTypes.id, Number(m[1])), eq(s.hrBenefitTypes.businessId, bid)));
    if (!t) throw new AppError("Pick a valid allowance", "baseParts");
  }
  checkFigures(input);
  if (input.startsOn && input.endsOn && input.endsOn < input.startsOn) throw new AppError("It ends before it starts", "endsOn");
  if (input.payableLedgerId != null) {
    const [l] = await tx.select({ id: s.ledgers.id }).from(s.ledgers).where(and(eq(s.ledgers.id, input.payableLedgerId), eq(s.ledgers.businessId, bid), isNull(s.ledgers.deletedAt)));
    if (!l) throw new AppError("Pick a valid account", "payableLedgerId");
  }
  if (input.employerCategoryId != null) {
    const [c] = await tx.select({ id: s.expenseCategories.id }).from(s.expenseCategories).where(and(eq(s.expenseCategories.id, input.employerCategoryId), eq(s.expenseCategories.businessId, bid)));
    if (!c) throw new AppError("Pick a valid expense head", "employerCategoryId");
  }
}

export async function saveRuleTx(tx: Tx, session: Session, id: number | null, input: RuleInput) {
  const bid = session.business!.id;
  await checkRule(tx, bid, input);
  const [dup] = await tx.select({ id: s.hrDeductionRules.id }).from(s.hrDeductionRules)
    .where(and(eq(s.hrDeductionRules.businessId, bid), sql`lower(${s.hrDeductionRules.name}) = lower(${input.name})`, isNull(s.hrDeductionRules.deletedAt), id ? sql`${s.hrDeductionRules.id} <> ${id}` : undefined));
  if (dup) throw new AppError("There is already a rule with that name", "name");
  const pays = input.method === "fixed" ? input.employerFixed > 0 : input.employerPct > 0 || (input.method === "slab" && input.employerFixed > 0);
  const values = {
    name: input.name, shortName: input.shortName, baseParts: input.baseParts, method: input.method,
    employeePct: String(input.employeePct), employerPct: String(input.employerPct), employeeFixed: String(input.employeeFixed), employerFixed: String(input.employerFixed),
    slabs: [...input.slabs].sort((a, b) => a.from - b.from), baseMin: input.baseMin == null ? null : String(input.baseMin), baseMax: input.baseMax == null ? null : String(input.baseMax),
    rounding: input.rounding, conditions: input.conditions, startsOn: input.startsOn, endsOn: input.endsOn, active: input.active, dueDay: input.dueDay,
    payableLedgerId: input.payableLedgerId ?? await payableLedger(tx, bid, `${input.shortName || input.name} payable`),
    employerCategoryId: input.employerCategoryId ?? (pays ? await expenseHead(tx, bid, `${input.shortName || input.name} — business share`) : null),
  };
  if (id) {
    const [r] = await tx.update(s.hrDeductionRules).set({ ...values, updatedAt: new Date() })
      .where(and(eq(s.hrDeductionRules.id, id), eq(s.hrDeductionRules.businessId, bid), isNull(s.hrDeductionRules.deletedAt))).returning({ id: s.hrDeductionRules.id });
    if (!r) throw new AppError("That rule was not found");
  } else {
    const [mx] = await tx.select({ n: sql<number>`coalesce(max(${s.hrDeductionRules.sortOrder}), -1) + 1` }).from(s.hrDeductionRules).where(eq(s.hrDeductionRules.businessId, bid));
    const [r] = await tx.insert(s.hrDeductionRules).values({ businessId: bid, ...values, sortOrder: Number(mx?.n ?? 0) }).returning({ id: s.hrDeductionRules.id });
    id = r!.id;
  }
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "deduction_rule", entityId: id, action: "saved", changes: { name: input.name, active: input.active } });
  return { id };
}

export async function setRuleActiveTx(tx: Tx, session: Session, id: number, active: boolean) {
  const bid = session.business!.id;
  const [r] = await tx.update(s.hrDeductionRules).set({ active, updatedAt: new Date() })
    .where(and(eq(s.hrDeductionRules.id, id), eq(s.hrDeductionRules.businessId, bid), isNull(s.hrDeductionRules.deletedAt))).returning({ name: s.hrDeductionRules.name });
  if (!r) throw new AppError("That rule was not found");
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "deduction_rule", entityId: id, action: active ? "turned_on" : "turned_off", changes: { name: r.name } });
  return { id, active };
}

/** Delete: runs already approved keep what it took (their rows point at it); it stops applying to new runs. */
export async function removeRuleTx(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const [r] = await tx.update(s.hrDeductionRules).set({ deletedAt: new Date(), active: false })
    .where(and(eq(s.hrDeductionRules.id, id), eq(s.hrDeductionRules.businessId, bid), isNull(s.hrDeductionRules.deletedAt))).returning({ name: s.hrDeductionRules.name });
  if (!r) throw new AppError("That rule was not found");
  await tx.delete(s.staffDeductionOptouts).where(eq(s.staffDeductionOptouts.ruleId, id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "deduction_rule", entityId: id, action: "deleted", changes: { name: r.name } });
  return { id };
}

export async function setOptOutTx(tx: Tx, session: Session, input: { userId: number; ruleId: number; off: boolean; reason: string | null }) {
  const bid = session.business!.id;
  const [[u], [r]] = await Promise.all([
    tx.select({ id: s.users.id }).from(s.users).where(and(eq(s.users.id, input.userId), eq(s.users.businessId, bid), isNull(s.users.deletedAt))),
    tx.select({ id: s.hrDeductionRules.id, name: s.hrDeductionRules.name }).from(s.hrDeductionRules).where(and(eq(s.hrDeductionRules.id, input.ruleId), eq(s.hrDeductionRules.businessId, bid), isNull(s.hrDeductionRules.deletedAt))),
  ]);
  if (!u) throw new AppError("That staff member was not found");
  if (!r) throw new AppError("That rule was not found");
  if (input.off) await tx.insert(s.staffDeductionOptouts).values({ businessId: bid, userId: input.userId, ruleId: input.ruleId, reason: input.reason, createdBy: session.user.id }).onConflictDoUpdate({ target: [s.staffDeductionOptouts.userId, s.staffDeductionOptouts.ruleId], set: { reason: input.reason, updatedAt: new Date() } });
  else await tx.delete(s.staffDeductionOptouts).where(and(eq(s.staffDeductionOptouts.userId, input.userId), eq(s.staffDeductionOptouts.ruleId, input.ruleId)));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "staff", entityId: input.userId, action: input.off ? "deduction_off" : "deduction_on", changes: { rule: r.name, reason: input.reason } });
  return { userId: input.userId };
}

// ───────────────────────────── what payroll needs ─────────────────────────────

export const toRuleIn = (r: typeof s.hrDeductionRules.$inferSelect): RuleIn => ({
  id: r.id, name: r.name, shortName: r.shortName, baseParts: r.baseParts, method: r.method,
  employeePct: r.employeePct, employerPct: r.employerPct, employeeFixed: r.employeeFixed, employerFixed: r.employerFixed,
  slabs: r.slabs, baseMin: r.baseMin, baseMax: r.baseMax, rounding: r.rounding, conditions: r.conditions, startsOn: iso(r.startsOn), endsOn: iso(r.endsOn),
});

/** Rules in force, the CTC switch, and each person's nationality / location / type and rules turned off. */
export async function deductionContext(tx: Db, bid: number, userIds: number[]) {
  const [rules, settings, people, offs] = await Promise.all([
    tx.select().from(s.hrDeductionRules).where(and(eq(s.hrDeductionRules.businessId, bid), eq(s.hrDeductionRules.active, true), isNull(s.hrDeductionRules.deletedAt))).orderBy(asc(s.hrDeductionRules.sortOrder), asc(s.hrDeductionRules.id)),
    readPaySettings(tx, bid),
    userIds.length ? tx.select({ userId: s.users.id, nationality: s.staffProfiles.nationality, employmentType: s.staffProfiles.employmentType, locationId: sql<number | null>`coalesce(${s.staffProfiles.locationId}, ${s.users.defaultLocationId})` })
      .from(s.users).leftJoin(s.staffProfiles, eq(s.staffProfiles.userId, s.users.id)).where(and(eq(s.users.businessId, bid), inArray(s.users.id, userIds))) : Promise.resolve([]),
    userIds.length ? tx.select({ userId: s.staffDeductionOptouts.userId, ruleId: s.staffDeductionOptouts.ruleId }).from(s.staffDeductionOptouts).where(and(eq(s.staffDeductionOptouts.businessId, bid), inArray(s.staffDeductionOptouts.userId, userIds))) : Promise.resolve([]),
  ]);
  const person = new Map<number, PersonIn>(people.map((p) => [Number(p.userId), { nationality: p.nationality, employmentType: p.employmentType, locationId: p.locationId == null ? null : Number(p.locationId) }]));
  const optOuts = new Map<number, number[]>();
  for (const o of offs) (optOuts.get(o.userId) ?? optOuts.set(o.userId, []).get(o.userId)!).push(o.ruleId);
  return { rules: rules.map(toRuleIn), salaryIs: settings.salaryIs ?? "gross" as const, person, optOuts };
}

// ───────────────────────────── reads ─────────────────────────────

export async function listRules(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [rules, last, types, ledgers, heads, settings] = await Promise.all([
    db.select({ r: s.hrDeductionRules, ledger: s.ledgers.name, head: s.expenseCategories.name }).from(s.hrDeductionRules)
      .leftJoin(s.ledgers, eq(s.ledgers.id, s.hrDeductionRules.payableLedgerId)).leftJoin(s.expenseCategories, eq(s.expenseCategories.id, s.hrDeductionRules.employerCategoryId))
      .where(and(eq(s.hrDeductionRules.businessId, bid), isNull(s.hrDeductionRules.deletedAt))).orderBy(asc(s.hrDeductionRules.sortOrder), asc(s.hrDeductionRules.id)),
    // the latest approved / paid run each rule was on: its month, people and total
    db.execute<{ rule_id: number; period_to: string; people: number; employee: string; employer: string }>(sql`
      select distinct on (d.rule_id) d.rule_id, r.period_to::text, count(*) over (partition by d.rule_id, r.id)::int as people,
             sum(d.employee) over (partition by d.rule_id, r.id) as employee, sum(d.employer) over (partition by d.rule_id, r.id) as employer
        from payroll_line_deductions d join payroll_lines l on l.id = d.line_id join payroll_runs r on r.id = l.run_id
       where d.business_id = ${bid} and l.cancelled_at is null and r.status in ('approved','paid')
       order by d.rule_id, r.period_to desc, r.id desc`),
    db.select({ id: s.hrBenefitTypes.id, name: s.hrBenefitTypes.name }).from(s.hrBenefitTypes).where(and(eq(s.hrBenefitTypes.businessId, bid), eq(s.hrBenefitTypes.kind, "allowance"), isNull(s.hrBenefitTypes.deletedAt))).orderBy(asc(s.hrBenefitTypes.sortOrder), asc(s.hrBenefitTypes.name)),
    db.select({ id: s.ledgers.id, name: s.ledgers.name }).from(s.ledgers).where(and(eq(s.ledgers.businessId, bid), inArray(s.ledgers.groupKey, ["provisions", "duties"]), isNull(s.ledgers.deletedAt))).orderBy(asc(s.ledgers.name)),
    db.select({ id: s.expenseCategories.id, name: s.expenseCategories.name }).from(s.expenseCategories).where(and(eq(s.expenseCategories.businessId, bid), isNull(s.expenseCategories.deletedAt))).orderBy(asc(s.expenseCategories.name)),
    readPaySettings(db, bid),
  ]);
  const lastBy = new Map(last.map((l) => [Number(l.rule_id), l]));
  const locations = await db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt))).orderBy(asc(s.locations.name));
  const code = businessCountry(session.business).code;
  return {
    rules: rules.map(({ r, ledger, head }) => {
      const l = lastBy.get(r.id);
      return { ...r, startsOn: iso(r.startsOn), endsOn: iso(r.endsOn), ledger, head, last: l ? { month: l.period_to.slice(0, 7), people: Number(l.people), employee: l.employee, employer: l.employer } : null };
    }),
    types, ledgers, heads, locations,
    salaryIs: settings.salaryIs ?? "gross", presetCountry: await starterCountry(code), country: code,
  };
}

/**
 * The staff page's Deductions card: each rule in force and whether it applies to them this month (and why not),
 * using this month's pay as it stands.
 */
export async function staffDeductions(session: Session, userId: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [ctx, offs] = await Promise.all([
    deductionContext(db, bid, [userId]),
    db.select({ ruleId: s.staffDeductionOptouts.ruleId, reason: s.staffDeductionOptouts.reason }).from(s.staffDeductionOptouts).where(and(eq(s.staffDeductionOptouts.businessId, bid), eq(s.staffDeductionOptouts.userId, userId))),
  ]);
  const day = today(session), from = `${day.slice(0, 7)}-01`;
  const to = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7), 0)).toISOString().slice(0, 10);
  const { salaryPreview } = await import("./payroll");
  const pay = await salaryPreview(db, bid, userId, from, to);
  return {
    month: day.slice(0, 7), salaryIs: ctx.salaryIs, hasPay: !!pay, gross: pay?.gross ?? null,
    rules: ctx.rules.map((r) => {
      const line = pay?.deductionLines.find((l) => l.ruleId === r.id) ?? null;
      const off = offs.find((o) => o.ruleId === r.id);
      return { id: r.id, name: r.name, shortName: r.shortName ?? null, line, off: off ? { reason: off.reason } : null,
        why: line ? null : off ? "turned off for them" : pay?.skipped.find((x) => x.ruleId === r.id)?.why ?? (pay ? null : "no pay set for this month") };
    }),
  };
}

// ───────────────────────────── government dues ─────────────────────────────

export type DueRow = {
  ruleId: number; rule: string; shortName: string | null; ledgerId: number | null; ledger: string | null; month: string;
  people: number; employee: string; employer: string; total: string; paid: string; owed: string; dueOn: string; late: boolean;
};

const dueDate = (month: string, day: number) => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
};

/**
 * Owed per rule per month (the month a run's period ends in), from approved / paid runs. What was paid is the money
 * paid out of the rule's payable ledger, set against the oldest month first.
 */
export async function governmentDues(db: Db, bid: number, asOf: string, o: { from?: string | null; to?: string | null; ruleId?: number | null } = {}): Promise<DueRow[]> {
  const rows = await db.execute<{ rule_id: number; name: string; short_name: string | null; ledger_id: number | null; ledger: string | null; due_day: number; month: string; people: number; employee: string; employer: string }>(sql`
    select d.rule_id, h.name, h.short_name, h.payable_ledger_id as ledger_id, lg.name as ledger, h.due_day, to_char(r.period_to, 'YYYY-MM') as month,
           count(distinct l.user_id)::int as people, sum(d.employee) as employee, sum(d.employer) as employer
      from payroll_line_deductions d join payroll_lines l on l.id = d.line_id join payroll_runs r on r.id = l.run_id
      join hr_deduction_rules h on h.id = d.rule_id left join ledgers lg on lg.id = h.payable_ledger_id
     where d.business_id = ${bid} and l.cancelled_at is null and r.status in ('approved','paid')
       ${o.ruleId ? sql`and d.rule_id = ${o.ruleId}` : sql``}
     group by d.rule_id, h.name, h.short_name, h.payable_ledger_id, lg.name, h.due_day, to_char(r.period_to, 'YYYY-MM')
     order by month, d.rule_id`);
  const ledgerIds = [...new Set(rows.map((r) => r.ledger_id).filter((x): x is number => x != null).map(Number))];
  const paidBy = new Map<number, Decimal>();
  if (ledgerIds.length) {
    const p = await db.execute<{ key: string; v: string }>(sql`
      select ledger_key as key, sum(case when direction = 'out' then amount else -amount end) as v from payments
       where business_id = ${bid} and deleted_at is null and ledger_key in (${sql.join(ledgerIds.map((i) => sql`${`ledger:${i}`}`), sql`, `)}) group by ledger_key`);
    for (const r of p) paidBy.set(Number(r.key.slice(7)), new Decimal(r.v));
  }
  // rules sharing one payable ledger (GOSI for Saudis and others) share its payments, oldest month first
  const out: DueRow[] = [];
  for (const r of rows) {
    const total = new Decimal(r.employee).plus(r.employer);
    const lid = r.ledger_id == null ? null : Number(r.ledger_id);
    const pool = lid != null ? paidBy.get(lid) ?? new Decimal(0) : new Decimal(0);
    const paid = Decimal.max(Decimal.min(pool, total), 0);
    if (lid != null) paidBy.set(lid, pool.minus(paid));
    const owed = total.minus(paid);
    const dueOn = dueDate(r.month, Number(r.due_day));
    out.push({ ruleId: Number(r.rule_id), rule: r.name, shortName: r.short_name, ledgerId: lid, ledger: r.ledger, month: r.month, people: Number(r.people),
      employee: new Decimal(r.employee).toFixed(2), employer: new Decimal(r.employer).toFixed(2), total: total.toFixed(2), paid: paid.toFixed(2), owed: owed.toFixed(2),
      dueOn, late: owed.gt(0.005) && dueOn < asOf });
  }
  return out.filter((r) => (!o.from || r.month >= o.from) && (!o.to || r.month <= o.to)).reverse();
}

/** One rule, one month: each person, for the Detail list and its CSV. */
export async function duesDetail(session: Session, ruleId: number, month: string) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [rule] = await db.select({ name: s.hrDeductionRules.name }).from(s.hrDeductionRules).where(and(eq(s.hrDeductionRules.id, ruleId), eq(s.hrDeductionRules.businessId, bid)));
  if (!rule) return null;
  const rows = await db.execute<{ user_id: number; name: string; code: string | null; nationality: string | null; run_no: string; gross: string; base: string; employee: string; employer: string }>(sql`
    select l.user_id, trim(u.first_name || ' ' || coalesce(u.last_name, '')) as name, p.employee_code as code, p.nationality, r.run_no, l.gross, d.base, d.employee, d.employer
      from payroll_line_deductions d join payroll_lines l on l.id = d.line_id join payroll_runs r on r.id = l.run_id join users u on u.id = l.user_id
      left join staff_profiles p on p.user_id = l.user_id
     where d.business_id = ${bid} and d.rule_id = ${ruleId} and l.cancelled_at is null and r.status in ('approved','paid') and to_char(r.period_to, 'YYYY-MM') = ${month}
     order by u.first_name, u.last_name, r.period_to`);
  return { rule: rule.name, month, rows: rows.map((r) => ({ userId: Number(r.user_id), name: r.name, code: r.code, nationality: r.nationality, runNo: r.run_no, gross: r.gross, base: r.base, employee: r.employee, employer: r.employer })) };
}

export async function duesPage(session: Session, q: { from?: string | null; to?: string | null; ruleId?: number | null; owedOnly?: boolean } = {}) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const rows = await governmentDues(db, bid, today(session), q);
  const list = q.owedOnly ? rows.filter((r) => new Decimal(r.owed).gt(0.005)) : rows;
  const sum = (k: "employee" | "employer" | "total" | "owed") => list.reduce((a, r) => a.plus(r[k]), new Decimal(0)).toFixed(2);
  return { rows: list, totals: { employee: sum("employee"), employer: sum("employer"), total: sum("total"), owed: sum("owed"), late: list.filter((r) => r.late).length } };
}

/** Pay a month's dues to the government: money out of the rule's payable ledger (a PV, like any Money › Pay row). */
export async function payDuesTx(tx: Tx, session: Session, input: { ruleId: number; month: string; amount: number; date: string; locationId: number; paymentMethodId: number; accountId: number | null; referenceNo: string | null }) {
  const bid = session.business!.id;
  const [r] = await tx.select({ name: s.hrDeductionRules.name, ledgerId: s.hrDeductionRules.payableLedgerId }).from(s.hrDeductionRules).where(and(eq(s.hrDeductionRules.id, input.ruleId), eq(s.hrDeductionRules.businessId, bid)));
  if (!r) throw new AppError("That rule was not found");
  if (!r.ledgerId) throw new AppError("Pick the account this rule is owed to first (HR settings › Deduction rules)");
  const v = await postMoneyVoucherTx(tx, session, {
    direction: "out", date: input.date, locationId: input.locationId, note: `${r.name} · ${input.month}`,
    rows: [{ partyKind: "ledger", partyId: r.ledgerId, mode: "ledger", amount: input.amount, paymentMethodId: input.paymentMethodId, accountId: input.accountId, referenceNo: input.referenceNo, narration: `${r.name} for ${input.month}` }],
  });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "deduction_rule", entityId: input.ruleId, action: "dues_paid", changes: { month: input.month, amount: input.amount } });
  return v;
}

/** The months a rule was last on, newest first — for the report's filters. */
export async function ruleOptions(session: Session) {
  const db = await getDb(); const bid = session.business!.id;
  return db.select({ id: s.hrDeductionRules.id, name: s.hrDeductionRules.name }).from(s.hrDeductionRules).where(eq(s.hrDeductionRules.businessId, bid)).orderBy(desc(s.hrDeductionRules.active), asc(s.hrDeductionRules.sortOrder));
}

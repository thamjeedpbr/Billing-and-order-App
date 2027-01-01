import "server-only";
import { plModulesOn, type PlModule } from "@/lib/pl-modules";
import { and, asc, eq, isNull, sql, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import type { EmploymentType, StaffStatus, NotifiedStages } from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { assertServerSession, can, type Session } from "@/lib/auth/session";
import { localDay } from "@/lib/dates";
import { businessCountry } from "@/lib/countries";
import { normalizePhone } from "@/lib/phone";
import { logEvent } from "@/lib/db/log";
import { nextNumber } from "./numbering";
import { createExpenseTx } from "./expense-post";
import { listAttachments, listAttachmentsMany } from "./attachments";
import type { Tx } from "./stock";

/**
 * docs/32 — Staff & HR, phase H1: the HR side of a person in `users` (sign-in or not), their papers with expiry dates,
 * free reminders, and the one list of everything coming up (alerts) that the dashboard tile, the reminders page, the
 * staff page strip and the daily digest all read. Not a "use server" file: actions live in hrm-actions.ts.
 */

type Db = Awaited<ReturnType<typeof getDb>> | Tx;
export const LEAVING_STATUSES: readonly StaffStatus[] = ["resigned", "terminated", "absconded"];
/** Contract / probation end: how many days ahead they show (H1 fixed; a setting later). */
export const END_DATE_LEAD_DAYS = 30;

export const today = (session: Pick<Session, "business">) => localDay(new Date(), session.business?.timeZone);
const iso = (v: unknown) => (v == null || v === "" ? null : String(v).slice(0, 10));

// ───────────────────────────── defaults (seeded the first time HR is opened) ─────────────────────────────

const GULF = new Set(["SA", "AE", "KW", "QA", "BH", "OM"]);
/** Paper types a new HR setup starts with, by the business's country. [name, has expiry, remind days, required] */
export function defaultDocumentTypes(countryCode: string): Array<[string, boolean, number, boolean]> {
  if (GULF.has(countryCode)) {
    const id = countryCode === "SA" ? "Iqama" : countryCode === "AE" ? "Emirates ID" : countryCode === "KW" || countryCode === "BH" ? "Civil ID" : "Residence permit (QID)";
    return [["Passport", true, 90, true], [id, true, 30, true], ["Visa", true, 30, false], ["Work permit / labour card", true, 30, false],
      ["Health card", true, 30, false], ["Medical insurance", true, 30, false], ["Driving licence", true, 30, false], ["Employment contract", true, 60, false]];
  }
  if (countryCode === "IN") return [["Aadhaar", false, 30, true], ["PAN", false, 30, false], ["Passport", true, 90, false], ["Driving licence", true, 30, false], ["Police verification", true, 30, false], ["Health / food handler certificate", true, 30, false]];
  return [["National ID", true, 30, true], ["Passport", true, 90, false], ["Work permit", true, 30, false], ["Driving licence", true, 30, false], ["Health certificate", true, 30, false]];
}
/** First use: the common benefit types, by country (an air ticket home and medical insurance are the Gulf norm). */
export function defaultBenefitTypes(countryCode: string): Array<{ name: string; kind: "allowance" | "entitlement" | "cover"; everyMonths?: number }> {
  return [
    { name: "Housing allowance", kind: "allowance" }, { name: "Transport allowance", kind: "allowance" }, { name: "Food allowance", kind: "allowance" },
    GULF.has(countryCode) ? { name: "Air ticket home", kind: "entitlement", everyMonths: 24 } : { name: "Annual bonus", kind: "entitlement", everyMonths: 12 },
    { name: "Uniform", kind: "entitlement", everyMonths: 6 },
    { name: "Medical insurance", kind: "cover" },
  ];
}

/** H3 first use: leave types by country. daysPerYear null = no limit (unpaid). carryMax = days that move to next year. */
export function defaultLeaveTypes(countryCode: string): Array<{ name: string; paid: boolean; daysPerYear: number | null; carryMax: number }> {
  if (GULF.has(countryCode)) return [
    { name: "Annual leave", paid: true, daysPerYear: countryCode === "AE" ? 30 : 21, carryMax: 10 }, { name: "Sick leave", paid: true, daysPerYear: 10, carryMax: 0 },
    { name: "Emergency leave", paid: true, daysPerYear: 3, carryMax: 0 }, { name: "Unpaid leave", paid: false, daysPerYear: null, carryMax: 0 }];
  if (countryCode === "IN") return [
    { name: "Casual leave", paid: true, daysPerYear: 12, carryMax: 0 }, { name: "Sick leave", paid: true, daysPerYear: 12, carryMax: 0 },
    { name: "Earned leave", paid: true, daysPerYear: 15, carryMax: 30 }, { name: "Unpaid leave", paid: false, daysPerYear: null, carryMax: 0 }];
  return [{ name: "Annual leave", paid: true, daysPerYear: 14, carryMax: 0 }, { name: "Sick leave", paid: true, daysPerYear: 10, carryMax: 0 }, { name: "Unpaid leave", paid: false, daysPerYear: null, carryMax: 0 }];
}

const DEFAULT_DESIGNATIONS = ["Manager", "Cashier", "Salesman", "Helper", "Driver", "Cleaner"];

/** First visit: paper types by country and a few designations. Once per business (an advisory lock keeps two tabs from doubling it). */
export async function ensureHrDefaults(session: Session) {
  const db = await getDb(); const bid = session.business!.id;
  const [[any], [anyBenefit], [anyLeave]] = await Promise.all([
    db.select({ id: s.hrDocumentTypes.id }).from(s.hrDocumentTypes).where(eq(s.hrDocumentTypes.businessId, bid)).limit(1),
    db.select({ id: s.hrBenefitTypes.id }).from(s.hrBenefitTypes).where(eq(s.hrBenefitTypes.businessId, bid)).limit(1),
    db.select({ id: s.hrLeaveTypes.id }).from(s.hrLeaveTypes).where(eq(s.hrLeaveTypes.businessId, bid)).limit(1),
  ]);
  // H3: leave types, same way (deleted ones count, so removing them all doesn't bring them back)
  if (!anyLeave) await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('hr_leave_types'), ${bid}::int)`);
    const [again] = await tx.select({ id: s.hrLeaveTypes.id }).from(s.hrLeaveTypes).where(eq(s.hrLeaveTypes.businessId, bid)).limit(1);
    if (again) return;
    await tx.insert(s.hrLeaveTypes).values(defaultLeaveTypes(businessCountry(session.business).code).map((x, i) => ({ businessId: bid, name: x.name, paid: x.paid,
      daysPerYear: x.daysPerYear == null ? null : String(x.daysPerYear), carryMax: String(x.carryMax), sortOrder: i })));
  });
  // H2: benefit types arrive on their own, so a business that set up H1 already still gets them
  if (!anyBenefit) await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('hr_benefit_types'), ${bid}::int)`);
    const [again] = await tx.select({ id: s.hrBenefitTypes.id }).from(s.hrBenefitTypes).where(eq(s.hrBenefitTypes.businessId, bid)).limit(1);
    if (again) return;
    await tx.insert(s.hrBenefitTypes).values(defaultBenefitTypes(businessCountry(session.business).code).map((x, i) => ({ businessId: bid, name: x.name, kind: x.kind, everyMonths: x.everyMonths ?? null, sortOrder: i })));
  });
  if (any) return;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('hr_defaults'), ${bid}::int)`);
    const [again] = await tx.select({ id: s.hrDocumentTypes.id }).from(s.hrDocumentTypes).where(eq(s.hrDocumentTypes.businessId, bid)).limit(1);
    if (again) return;
    const types = defaultDocumentTypes(businessCountry(session.business).code);
    await tx.insert(s.hrDocumentTypes).values(types.map(([name, hasExpiry, remindDays, isRequired], i) => ({ businessId: bid, name, hasExpiry, remindDays, isRequired, sortOrder: i })));
    const [d] = await tx.select({ id: s.hrDesignations.id }).from(s.hrDesignations).where(eq(s.hrDesignations.businessId, bid)).limit(1);
    if (!d) await tx.insert(s.hrDesignations).values(DEFAULT_DESIGNATIONS.map((name, i) => ({ businessId: bid, name, sortOrder: i })));
  });
}

// ───────────────────────────── alerts: everything coming up ─────────────────────────────

export type AlertKind = "document" | "missing" | "contract" | "probation" | "reminder" | "entitlement" | "cover";
export type AlertSeverity = "expired" | "missing" | "due" | "upcoming";
export type HrAlert = {
  kind: AlertKind; refId: number; userId: number | null; name: string | null; title: string; detail: string | null;
  dueOn: string | null; daysLeft: number | null; lead: number; severity: AlertSeverity; notified: NotifiedStages;
};

/**
 * Every date that needs attention for active staff (status active / on leave, user active): papers expiring within
 * their lead time (or expired), required papers missing, contract / probation ending, open reminders. `horizon` widens
 * the window to show what is further away too (the reminders page "next 90 days"). Sorted: missing, then by date.
 */
export async function hrAlerts(db: Db, businessId: number, todayIso: string, o: { userId?: number; horizon?: number } = {}): Promise<HrAlert[]> {
  const h = Math.max(0, o.horizon ?? 0);
  const who = o.userId ? sql`and u.id = ${o.userId}` : sql``;
  const rows = await db.execute<{ kind: AlertKind; ref_id: number; user_id: number | null; name: string | null; title: string; detail: string | null; due_on: string | null; days_left: number | null; lead: number; notified: NotifiedStages | null }>(sql`
    with st as (
      select u.id, trim(u.first_name || ' ' || coalesce(u.last_name, '')) as name, (p.user_id is not null) as in_hr, p.contract_ends_on, p.probation_ends_on, p.notified
        from users u left join staff_profiles p on p.user_id = u.id
       where u.business_id = ${businessId} and u.deleted_at is null and u.is_active and not u.is_super_admin
         and coalesce(p.status, 'active') in ('active', 'on_leave') ${who}
    )
    select 'document' as kind, d.id as ref_id, st.id as user_id, st.name, t.name as title, d.number as detail, d.expires_on::text as due_on,
           (d.expires_on - ${todayIso}::date) as days_left, coalesce(d.remind_days, t.remind_days) as lead, d.notified
      from staff_documents d join hr_document_types t on t.id = d.document_type_id join st on st.id = d.user_id
     where d.business_id = ${businessId} and d.status = 'current' and d.expires_on is not null and t.has_expiry
       and d.expires_on - ${todayIso}::date <= greatest(coalesce(d.remind_days, t.remind_days), ${h}::int)
    union all
    select 'missing', t.id, st.id, st.name, t.name, null, null, null, 0, null
      from hr_document_types t cross join st
     where t.business_id = ${businessId} and t.deleted_at is null and t.is_required and st.in_hr
       and not exists (select 1 from staff_documents d where d.user_id = st.id and d.document_type_id = t.id and d.status = 'current')
    union all
    select 'contract', st.id, st.id, st.name, 'Contract ends', null, st.contract_ends_on::text, (st.contract_ends_on - ${todayIso}::date), ${END_DATE_LEAD_DAYS}::int, st.notified -> 'contract'
      from st where st.contract_ends_on is not null and st.contract_ends_on - ${todayIso}::date <= greatest(${END_DATE_LEAD_DAYS}::int, ${h}::int)
    union all
    select 'probation', st.id, st.id, st.name, 'Probation ends', null, st.probation_ends_on::text, (st.probation_ends_on - ${todayIso}::date), ${END_DATE_LEAD_DAYS}::int, st.notified -> 'probation'
      from st where st.probation_ends_on is not null and st.probation_ends_on - ${todayIso}::date <= greatest(${END_DATE_LEAD_DAYS}::int, ${h}::int)
    union all
    select case when t.kind = 'cover' then 'cover' else 'entitlement' end, b.id, st.id, st.name, t.name,
           case when t.kind = 'cover' then nullif(concat_ws(' · ', b.provider, b.policy_no), '') else null end,
           (case when t.kind = 'cover' then b.ends_on else b.next_due_on end)::text,
           (case when t.kind = 'cover' then b.ends_on else b.next_due_on end) - ${todayIso}::date, t.remind_days, b.notified
      from staff_benefits b join hr_benefit_types t on t.id = b.benefit_type_id join st on st.id = b.user_id
     where b.business_id = ${businessId} and b.deleted_at is null and b.active and t.kind in ('cover', 'entitlement')
       and (case when t.kind = 'cover' then b.ends_on else b.next_due_on end) is not null
       and (case when t.kind = 'cover' then b.ends_on else b.next_due_on end) - ${todayIso}::date <= greatest(t.remind_days, ${h}::int)
    union all
    select 'reminder', r.id, r.user_id, st.name, r.title, r.notes, r.due_on::text, (r.due_on - ${todayIso}::date), r.remind_days, r.notified
      from staff_reminders r left join st on st.id = r.user_id
     where r.business_id = ${businessId} and r.done_at is null and r.deleted_at is null
       and ${o.userId ? sql`r.user_id = ${o.userId}` : sql`(r.user_id is null or st.id is not null)`}
       and r.due_on - ${todayIso}::date <= greatest(r.remind_days, ${h}::int)
     order by days_left nulls first, name`);
  return rows.map((r) => {
    const daysLeft = r.days_left == null ? null : Number(r.days_left), lead = Number(r.lead);
    const severity: AlertSeverity = r.kind === "missing" ? "missing" : daysLeft! < 0 ? "expired" : daysLeft! <= lead ? "due" : "upcoming";
    return { kind: r.kind, refId: Number(r.ref_id), userId: r.user_id == null ? null : Number(r.user_id), name: r.name, title: r.title, detail: r.detail, dueOn: r.due_on, daysLeft, lead, severity, notified: r.notified ?? {} };
  });
}

/** Dashboard tile / menu badge: counts, plus the most urgent few. Upcoming (beyond their lead) are never counted. */
export async function hrAlertSummary(session: Session) {
  assertServerSession(session);
  const all = (await hrAlerts(await getDb(), session.business!.id, today(session))).filter((a) => a.severity !== "upcoming");
  const n = (f: (a: HrAlert) => boolean) => all.filter(f).length;
  return {
    expired: n((a) => a.severity === "expired"),
    week: n((a) => a.severity === "due" && (a.daysLeft ?? 99) <= 7),
    month: n((a) => a.severity === "due"),
    missing: n((a) => a.severity === "missing"),
    top: all.filter((a) => a.severity !== "missing").slice(0, 5).concat(all.filter((a) => a.severity === "missing").slice(0, 2)),
  };
}

export { dueWords } from "@/lib/hrm-labels";
import { dueWords } from "@/lib/hrm-labels";

// ───────────────────────────── staff list ─────────────────────────────

export type StaffListQuery = {
  search?: string; status?: "active" | "left" | "all"; type?: string; designationId?: number | null; locationId?: number | null;
  papers?: "all" | "attention"; login?: "yes" | "no" | "all"; sort?: string; page?: number; pageSize?: number;
};

export async function listStaff(session: Session, q: StaffListQuery) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id; const t = today(session);
  const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 25;
  const conds: SQL[] = [sql`u.business_id = ${bid}`, sql`u.deleted_at is null`, sql`not u.is_super_admin`];
  const leaving = sql`(not u.is_active or coalesce(p.status, 'active') in ('resigned', 'terminated', 'absconded'))`;
  if ((q.status ?? "active") === "active") conds.push(sql`not ${leaving}`);
  else if (q.status === "left") conds.push(leaving);
  if (q.type) conds.push(sql`p.employment_type = ${q.type}`);
  if (q.designationId) conds.push(sql`p.designation_id = ${q.designationId}`);
  if (q.locationId) conds.push(sql`coalesce(p.location_id, u.default_location_id) = ${q.locationId}`);
  if (q.login && q.login !== "all") conds.push(sql`u.allow_login = ${q.login === "yes"}`);
  if (q.search) { const like = `%${q.search}%`; conds.push(sql`(u.first_name ilike ${like} or u.last_name ilike ${like} or u.mobile ilike ${like} or p.employee_code ilike ${like} or trim(u.first_name || ' ' || coalesce(u.last_name, '')) ilike ${like})`); }
  // papers: expired, due within the lead, missing required
  const expired = sql`(select count(*) from staff_documents d join hr_document_types dt on dt.id = d.document_type_id where d.user_id = u.id and d.status = 'current' and dt.has_expiry and d.expires_on < ${t}::date)`;
  const due = sql`(select count(*) from staff_documents d join hr_document_types dt on dt.id = d.document_type_id where d.user_id = u.id and d.status = 'current' and dt.has_expiry and d.expires_on >= ${t}::date and d.expires_on - ${t}::date <= coalesce(d.remind_days, dt.remind_days))`;
  const missing = sql`(case when p.user_id is null then 0 else (select count(*) from hr_document_types dt where dt.business_id = ${bid} and dt.deleted_at is null and dt.is_required and not exists (select 1 from staff_documents d where d.user_id = u.id and d.document_type_id = dt.id and d.status = 'current')) end)`;
  const nextExpiry = sql`(select min(d.expires_on)::text from staff_documents d join hr_document_types dt on dt.id = d.document_type_id where d.user_id = u.id and d.status = 'current' and dt.has_expiry)`;
  if (q.papers === "attention") conds.push(sql`(${expired} + ${due} + ${missing}) > 0`);
  const where = sql.join(conds, sql` and `);
  const dir = q.sort?.startsWith("-") ? sql`desc` : sql`asc`;
  const key = (q.sort ?? "name").replace(/^-/, "");
  const order = key === "code" ? sql`p.employee_code ${dir} nulls last` : key === "joined" ? sql`p.joined_on ${dir} nulls last` : key === "id" ? sql`u.id ${dir}` : sql`lower(u.first_name) ${dir}, lower(coalesce(u.last_name, '')) ${dir}`;
  const rows = await db.execute<{
    id: number; firstName: string; lastName: string | null; mobile: string | null; isActive: boolean; allowLogin: boolean; inHr: boolean;
    employeeCode: string | null; designation: string | null; department: string | null; location: string | null; employmentType: EmploymentType | null;
    status: StaffStatus | null; joinedOn: string | null; expired: number; due: number; missing: number; nextExpiry: string | null;
  }>(sql`
    select u.id, u.first_name as "firstName", u.last_name as "lastName", u.mobile, u.is_active as "isActive", u.allow_login as "allowLogin",
           (p.user_id is not null) as "inHr", p.employee_code as "employeeCode", g.name as designation, dp.name as department,
           l.name as location, p.employment_type as "employmentType", p.status, p.joined_on::text as "joinedOn",
           ${expired}::int as expired, ${due}::int as due, ${missing}::int as missing, ${nextExpiry} as "nextExpiry"
      from users u left join staff_profiles p on p.user_id = u.id
      left join hr_designations g on g.id = p.designation_id left join hr_departments dp on dp.id = p.department_id
      left join locations l on l.id = coalesce(p.location_id, u.default_location_id)
     where ${where} order by ${order}, u.id desc limit ${pageSize} offset ${(page - 1) * pageSize}`);
  const [cnt] = await db.execute<{ n: number }>(sql`select count(*)::int as n from users u left join staff_profiles p on p.user_id = u.id where ${where}`);
  return { rows: rows.map((r) => ({ ...r, id: Number(r.id), expired: Number(r.expired), due: Number(r.due), missing: Number(r.missing) })), total: Number(cnt?.n ?? 0), page, pageSize };
}

// ───────────────────────────── one person ─────────────────────────────

const BANK_KEYS = ["bankName", "bankAccountName", "bankAccountNo", "bankIban", "bankIfsc", "bankRouting"] as const;

export async function getStaff(session: Session, userId: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [u] = await db.select({
    id: s.users.id, firstName: s.users.firstName, lastName: s.users.lastName, mobile: s.users.mobile, email: s.users.email, username: s.users.username,
    isActive: s.users.isActive, allowLogin: s.users.allowLogin, isSuperAdmin: s.users.isSuperAdmin, defaultLocationId: s.users.defaultLocationId, lastLoginAt: s.users.lastLoginAt,
  }).from(s.users).where(and(eq(s.users.id, userId), eq(s.users.businessId, bid), isNull(s.users.deletedAt)));
  if (!u || u.isSuperAdmin) return null;
  const [p] = await db.select().from(s.staffProfiles).where(and(eq(s.staffProfiles.userId, userId), eq(s.staffProfiles.businessId, bid)));
  const profile = p ? { ...p } : null;
  const payDetails = can(session, "hrm.pay_details");
  if (profile && !payDetails) for (const k of BANK_KEYS) profile[k] = profile[k] ? "••••" : null; // masked, never sent
  const [designation, department, location] = await Promise.all([
    p?.designationId ? db.select({ name: s.hrDesignations.name }).from(s.hrDesignations).where(eq(s.hrDesignations.id, p.designationId)).then((r) => r[0]?.name ?? null) : null,
    p?.departmentId ? db.select({ name: s.hrDepartments.name }).from(s.hrDepartments).where(eq(s.hrDepartments.id, p.departmentId)).then((r) => r[0]?.name ?? null) : null,
    (p?.locationId ?? u.defaultLocationId) ? db.select({ name: s.locations.name }).from(s.locations).where(eq(s.locations.id, (p?.locationId ?? u.defaultLocationId)!)).then((r) => r[0]?.name ?? null) : null,
  ]);
  const docs = await db.select({
    id: s.staffDocuments.id, typeId: s.staffDocuments.documentTypeId, type: s.hrDocumentTypes.name, hasExpiry: s.hrDocumentTypes.hasExpiry, typeRemind: s.hrDocumentTypes.remindDays,
    number: s.staffDocuments.number, issuedOn: s.staffDocuments.issuedOn, expiresOn: s.staffDocuments.expiresOn, issuedBy: s.staffDocuments.issuedBy, remindDays: s.staffDocuments.remindDays,
    status: s.staffDocuments.status, notes: s.staffDocuments.notes, expenseDocumentId: s.staffDocuments.expenseDocumentId, expenseNo: s.documents.docNo, fee: s.documents.grandTotal, createdAt: s.staffDocuments.createdAt,
  }).from(s.staffDocuments).innerJoin(s.hrDocumentTypes, eq(s.hrDocumentTypes.id, s.staffDocuments.documentTypeId)).leftJoin(s.documents, eq(s.documents.id, s.staffDocuments.expenseDocumentId))
    .where(and(eq(s.staffDocuments.businessId, bid), eq(s.staffDocuments.userId, userId), sql`${s.staffDocuments.status} <> 'cancelled'`))
    .orderBy(asc(s.hrDocumentTypes.sortOrder), asc(s.hrDocumentTypes.name), sql`${s.staffDocuments.status} = 'current' desc`, sql`${s.staffDocuments.expiresOn} desc nulls last`);
  const [files, photos] = await db.transaction(async (tx) => Promise.all([listAttachmentsMany(tx, bid, "staff_document", docs.map((d) => d.id)), listAttachments(tx, bid, "staff", userId)]));
  const reminders = await db.select().from(s.staffReminders)
    .where(and(eq(s.staffReminders.businessId, bid), eq(s.staffReminders.userId, userId), isNull(s.staffReminders.deletedAt), isNull(s.staffReminders.doneAt))).orderBy(asc(s.staffReminders.dueOn));
  const alerts = (await hrAlerts(db, bid, today(session), { userId })).filter((a) => a.severity !== "upcoming");
  return {
    user: u, profile, designation, department, location, payDetails, alerts, reminders,
    documents: docs.map((d) => ({ ...d, files: files.get(d.id) ?? [] })),
    photo: photos.filter((f) => f.kind === "photo").at(-1) ?? null, files: photos.filter((f) => f.kind !== "photo"),
  };
}

export async function hrOptions(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [designations, departments, documentTypes, locations] = await Promise.all([
    db.select({ id: s.hrDesignations.id, name: s.hrDesignations.name }).from(s.hrDesignations)
      .where(and(eq(s.hrDesignations.businessId, bid), isNull(s.hrDesignations.deletedAt))).orderBy(asc(s.hrDesignations.sortOrder), asc(s.hrDesignations.name)),
    db.select({ id: s.hrDepartments.id, name: s.hrDepartments.name }).from(s.hrDepartments)
      .where(and(eq(s.hrDepartments.businessId, bid), isNull(s.hrDepartments.deletedAt))).orderBy(asc(s.hrDepartments.sortOrder), asc(s.hrDepartments.name)),
    db.select({ id: s.hrDocumentTypes.id, name: s.hrDocumentTypes.name, hasExpiry: s.hrDocumentTypes.hasExpiry, remindDays: s.hrDocumentTypes.remindDays, isRequired: s.hrDocumentTypes.isRequired })
      .from(s.hrDocumentTypes).where(and(eq(s.hrDocumentTypes.businessId, bid), isNull(s.hrDocumentTypes.deletedAt))).orderBy(asc(s.hrDocumentTypes.sortOrder), asc(s.hrDocumentTypes.name)),
    db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt))).orderBy(s.locations.id),
  ]);
  return { designations, departments, documentTypes, locations };
}

// ───────────────────────────── writes (inside the caller's transaction) ─────────────────────────────

async function assertStaff(tx: Tx, bid: number, userId: number) {
  const [u] = await tx.select({ id: s.users.id, name: sql<string>`trim(${s.users.firstName} || ' ' || coalesce(${s.users.lastName}, ''))`, isSuperAdmin: s.users.isSuperAdmin, defaultLocationId: s.users.defaultLocationId })
    .from(s.users).where(and(eq(s.users.id, userId), eq(s.users.businessId, bid), isNull(s.users.deletedAt)));
  if (!u || u.isSuperAdmin) throw new AppError("That staff member was not found");
  return u;
}

/** A typed name becomes a list entry: found case-insensitively, else added (the HR lists grow from the form). */
async function listEntry(tx: Tx, bid: number, t: typeof s.hrDesignations | typeof s.hrDepartments, name: string | null) {
  const n = name?.trim();
  if (!n) return null;
  const [hit] = await tx.select({ id: t.id }).from(t).where(and(eq(t.businessId, bid), isNull(t.deletedAt), sql`lower(${t.name}) = lower(${n})`)).limit(1);
  if (hit) return hit.id;
  const [row] = await tx.insert(t).values({ businessId: bid, name: n.slice(0, 60) }).returning({ id: t.id });
  return row!.id;
}

export type ProfileInput = {
  userId: number; employeeCode: string | null; designation: string | null; department: string | null; locationId: number | null;
  employmentType: EmploymentType; joinedOn: string | null; probationEndsOn: string | null; contractEndsOn: string | null;
  status: StaffStatus; leftOn: string | null; leavingReason: string | null; dateOfBirth: string | null; gender: string | null; nationality: string | null;
  address: string | null; emergencyName: string | null; emergencyPhone: string | null; notes: string | null;
  bankName?: string | null; bankAccountName?: string | null; bankAccountNo?: string | null; bankIban?: string | null; bankIfsc?: string | null; bankRouting?: string | null;
  /** Profit & loss by module: the module their pay counts under; null = whole business, undefined = unchanged */
  plModule?: PlModule | null;
};

/**
 * Create or update a person's HR profile. Bank details change only with `hrm.pay_details` (others never see them, so
 * they can't send them back). Marking someone resigned / terminated / absconded switches their user off as well (they
 * leave the pickers and can't sign in), except the business's only active Admin.
 */
export async function saveProfileTx(tx: Tx, session: Session, input: ProfileInput) {
  const bid = session.business!.id;
  const u = await assertStaff(tx, bid, input.userId);
  const [cur] = await tx.select().from(s.staffProfiles).where(and(eq(s.staffProfiles.userId, input.userId), eq(s.staffProfiles.businessId, bid))).for("update");
  if (input.locationId) {
    const [l] = await tx.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.id, input.locationId), eq(s.locations.businessId, bid), isNull(s.locations.deletedAt)));
    if (!l) throw new AppError("Pick a location of this business", "locationId");
  }
  const phone = normalizePhone(input.emergencyPhone, businessCountry(session.business));
  if (!phone.ok) throw new AppError(phone.message, "emergencyPhone");
  const leaving = LEAVING_STATUSES.includes(input.status);
  if (leaving && !input.leftOn) throw new AppError("When did they leave?", "leftOn");
  for (const [a, b, f] of [[input.joinedOn, input.leftOn, "leftOn"], [input.joinedOn, input.contractEndsOn, "contractEndsOn"], [input.joinedOn, input.probationEndsOn, "probationEndsOn"]] as const)
    if (a && b && b < a) throw new AppError("Can't be before the joining date", f);
  let code = input.employeeCode?.trim() || cur?.employeeCode || null;
  if (!code) code = await nextNumber(tx as never, { businessId: bid, docType: "staff", timeZone: session.business!.timeZone, fyStartMonth: session.business!.fyStartMonth ?? 4 });
  const [dup] = await tx.select({ id: s.staffProfiles.userId }).from(s.staffProfiles).where(and(eq(s.staffProfiles.businessId, bid), eq(s.staffProfiles.employeeCode, code), sql`${s.staffProfiles.userId} <> ${input.userId}`)).limit(1);
  if (dup) throw new AppError("Another staff member has this code", "employeeCode");
  if (input.plModule && !plModulesOn(session.business?.enabledModules).includes(input.plModule)) throw new AppError("That module is switched off", "plModule");
  const bank = can(session, "hrm.pay_details")
    ? Object.fromEntries(BANK_KEYS.map((k) => [k, input[k]?.trim() || null]))
    : {};
  const fields = {
    employeeCode: code, designationId: await listEntry(tx, bid, s.hrDesignations, input.designation), departmentId: await listEntry(tx, bid, s.hrDepartments, input.department),
    locationId: input.locationId, employmentType: input.employmentType, joinedOn: input.joinedOn, probationEndsOn: input.probationEndsOn, contractEndsOn: input.contractEndsOn,
    status: input.status, leftOn: leaving ? input.leftOn : null, leavingReason: leaving ? input.leavingReason : null,
    dateOfBirth: input.dateOfBirth, gender: input.gender, nationality: input.nationality, address: input.address,
    emergencyName: input.emergencyName, emergencyPhone: phone.value, notes: input.notes, ...bank,
    ...(input.plModule !== undefined ? { plModule: input.plModule } : {}),
    // a moved end date is a new alert: send it again
    notified: { contract: cur && cur.contractEndsOn === input.contractEndsOn ? cur.notified?.contract : undefined, probation: cur && cur.probationEndsOn === input.probationEndsOn ? cur.notified?.probation : undefined },
  };
  if (cur) await tx.update(s.staffProfiles).set({ ...fields, updatedAt: new Date() }).where(eq(s.staffProfiles.userId, input.userId));
  else await tx.insert(s.staffProfiles).values({ ...fields, userId: input.userId, businessId: bid });

  if (leaving && (!cur || !LEAVING_STATUSES.includes(cur.status))) {
    if (input.userId === session.user.id) throw new AppError("You can't mark yourself as left", "status");
    const [only] = await tx.execute<{ admin: boolean; others: number }>(sql`
      select exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = ${input.userId} and r.is_system) as admin,
             (select count(*)::int from users x join user_roles ur on ur.user_id = x.id join roles r on r.id = ur.role_id
               where x.business_id = ${bid} and x.id <> ${input.userId} and x.deleted_at is null and x.is_active and x.allow_login and r.is_system) as others`);
    if (only?.admin && Number(only.others) === 0) throw new AppError("This is the only active Admin — give another user the Admin role first", "status");
    await tx.update(s.users).set({ isActive: false, updatedAt: new Date() }).where(eq(s.users.id, input.userId));
  }
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "staff_profile", entityId: input.userId, action: cur ? "updated" : "created", changes: { name: u.name, code, status: input.status, type: input.employmentType } });
  return { userId: input.userId, employeeCode: code };
}

export type DocumentInput = {
  userId: number; documentTypeId: number; number: string | null; issuedOn: string | null; expiresOn: string | null; issuedBy: string | null;
  remindDays: number | null; notes: string | null;
  /** renewing this paper: it becomes `replaced` (history), the new one is current */
  renewOfId?: number | null;
  /** the fee for issuing / renewing it, paid now: an expense "for" the person */
  fee?: { amount: number; categoryId: number | null; paymentMethodId: number; accountId: number | null; locationId: number | null } | null;
};

async function feeCategory(tx: Tx, bid: number, chosen: number | null) {
  if (chosen) return chosen;
  const name = "Staff papers & visas";
  let [cat] = await tx.select({ id: s.expenseCategories.id }).from(s.expenseCategories).where(and(eq(s.expenseCategories.businessId, bid), eq(s.expenseCategories.name, name), isNull(s.expenseCategories.deletedAt))).limit(1);
  if (!cat) [cat] = await tx.insert(s.expenseCategories).values({ businessId: bid, name }).returning({ id: s.expenseCategories.id });
  return cat!.id;
}

/**
 * Add a paper, or renew one. One current paper per type per person: adding a type they already have renews it (the old
 * one stays as history). A fee posts as a paid expense "for" the person in the same transaction (needs expense.create
 * and expense.pay), so iqama renewals and visa fees land in the expense reports and the P&L.
 */
export async function saveDocumentTx(tx: Tx, session: Session, input: DocumentInput) {
  const bid = session.business!.id;
  const u = await assertStaff(tx, bid, input.userId);
  const [type] = await tx.select().from(s.hrDocumentTypes).where(and(eq(s.hrDocumentTypes.id, input.documentTypeId), eq(s.hrDocumentTypes.businessId, bid), isNull(s.hrDocumentTypes.deletedAt)));
  if (!type) throw new AppError("Pick the kind of paper", "documentTypeId");
  if (type.hasExpiry && !input.expiresOn) throw new AppError(`When does the ${type.name} expire?`, "expiresOn");
  if (input.issuedOn && input.expiresOn && input.expiresOn < input.issuedOn) throw new AppError("Expiry can't be before the issue date", "expiresOn");
  const prev = await tx.select({ id: s.staffDocuments.id }).from(s.staffDocuments)
    .where(and(eq(s.staffDocuments.businessId, bid), eq(s.staffDocuments.userId, input.userId), input.renewOfId ? eq(s.staffDocuments.id, input.renewOfId) : eq(s.staffDocuments.documentTypeId, type.id), eq(s.staffDocuments.status, "current"))).for("update");
  if (input.renewOfId && !prev.length) throw new AppError("That paper was already renewed or removed");

  let expenseDocumentId: number | null = null;
  if (input.fee && input.fee.amount > 0) {
    if (!can(session, "expense.create")) throw new AppError("You need permission: expense.create (to record the fee)", "fee");
    const [p] = await tx.select({ locationId: s.staffProfiles.locationId }).from(s.staffProfiles).where(eq(s.staffProfiles.userId, input.userId));
    const locationId = input.fee.locationId ?? p?.locationId ?? session.user.defaultLocationId ?? session.locationIds[0] ?? null;
    if (!locationId) throw new AppError("Pick the location that paid the fee", "fee");
    const exp = await createExpenseTx(tx, session, {
      expenseCategoryId: await feeCategory(tx, bid, input.fee.categoryId), locationId, docDate: today(session), amount: new Decimal(input.fee.amount).toDecimalPlaces(2).toNumber(), taxAmount: 0,
      contactId: null, expenseForUserId: input.userId, referenceNo: input.number, notes: `${type.name} for ${u.name}`,
      payNow: true, paymentMethodId: input.fee.paymentMethodId, accountId: input.fee.accountId, paymentRef: null, meta: { hrDocumentType: type.name },
    });
    expenseDocumentId = exp.id;
  }
  const [row] = await tx.insert(s.staffDocuments).values({
    businessId: bid, userId: input.userId, documentTypeId: type.id, number: input.number, issuedOn: input.issuedOn, expiresOn: type.hasExpiry ? input.expiresOn : null,
    issuedBy: input.issuedBy, remindDays: input.remindDays, notes: input.notes, expenseDocumentId, createdBy: session.user.id,
  }).returning({ id: s.staffDocuments.id });
  for (const p of prev) await tx.update(s.staffDocuments).set({ status: "replaced", replacedById: row!.id, updatedAt: new Date() }).where(eq(s.staffDocuments.id, p.id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "staff_document", entityId: row!.id, action: prev.length ? "renewed" : "created", changes: { staff: u.name, type: type.name, expiresOn: input.expiresOn, fee: input.fee?.amount ?? null } });
  return { id: row!.id, renewed: prev.length > 0, expenseDocumentId };
}

/** Fix a paper's details (no fee here). A changed expiry or lead is a new alert, so the digest sends it again. */
export async function updateDocumentTx(tx: Tx, session: Session, id: number, input: Omit<DocumentInput, "userId" | "documentTypeId" | "renewOfId" | "fee">) {
  const bid = session.business!.id;
  const [d] = await tx.select({ id: s.staffDocuments.id, expiresOn: s.staffDocuments.expiresOn, remindDays: s.staffDocuments.remindDays, notified: s.staffDocuments.notified, hasExpiry: s.hrDocumentTypes.hasExpiry, type: s.hrDocumentTypes.name })
    .from(s.staffDocuments).innerJoin(s.hrDocumentTypes, eq(s.hrDocumentTypes.id, s.staffDocuments.documentTypeId))
    .where(and(eq(s.staffDocuments.id, id), eq(s.staffDocuments.businessId, bid), sql`${s.staffDocuments.status} <> 'cancelled'`)).for("update");
  if (!d) throw new AppError("That paper was not found");
  if (d.hasExpiry && !input.expiresOn) throw new AppError(`When does the ${d.type} expire?`, "expiresOn");
  if (input.issuedOn && input.expiresOn && input.expiresOn < input.issuedOn) throw new AppError("Expiry can't be before the issue date", "expiresOn");
  const same = d.expiresOn === input.expiresOn && d.remindDays === input.remindDays;
  await tx.update(s.staffDocuments).set({ number: input.number, issuedOn: input.issuedOn, expiresOn: d.hasExpiry ? input.expiresOn : null, issuedBy: input.issuedBy, remindDays: input.remindDays, notes: input.notes, notified: same ? d.notified : {}, updatedAt: new Date() }).where(eq(s.staffDocuments.id, id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "staff_document", entityId: id, action: "updated", changes: { expiresOn: input.expiresOn } });
  return { id };
}

/**
 * Remove a paper entered by mistake. The one it replaced (if any) becomes current again. Its fee stays an expense —
 * cancel that on the expense itself if it was wrong too.
 */
export async function removeDocumentTx(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const [d] = await tx.update(s.staffDocuments).set({ status: "cancelled", updatedAt: new Date() })
    .where(and(eq(s.staffDocuments.id, id), eq(s.staffDocuments.businessId, bid), sql`${s.staffDocuments.status} <> 'cancelled'`)).returning({ id: s.staffDocuments.id, status: s.staffDocuments.status, userId: s.staffDocuments.userId });
  if (!d) throw new AppError("That paper was not found");
  await tx.update(s.staffDocuments).set({ status: "current", replacedById: null, updatedAt: new Date() }).where(and(eq(s.staffDocuments.businessId, bid), eq(s.staffDocuments.replacedById, id), eq(s.staffDocuments.status, "replaced")));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "staff_document", entityId: id, action: "removed" });
  return { id, userId: d.userId };
}

export type ReminderInput = { userId: number | null; title: string; dueOn: string; remindDays: number; repeatMonths: number | null; notes: string | null };

export async function saveReminderTx(tx: Tx, session: Session, id: number | null, input: ReminderInput) {
  const bid = session.business!.id;
  if (input.userId) await assertStaff(tx, bid, input.userId);
  if (id) {
    const [r] = await tx.update(s.staffReminders).set({ ...input, notified: {}, updatedAt: new Date() })
      .where(and(eq(s.staffReminders.id, id), eq(s.staffReminders.businessId, bid), isNull(s.staffReminders.deletedAt))).returning({ id: s.staffReminders.id });
    if (!r) throw new AppError("That reminder was not found");
    return { id };
  }
  const [r] = await tx.insert(s.staffReminders).values({ ...input, businessId: bid, createdBy: session.user.id }).returning({ id: s.staffReminders.id });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "staff_reminder", entityId: r!.id, action: "created", changes: { title: input.title, dueOn: input.dueOn } });
  return { id: r!.id };
}

/** Add whole months to a date, keeping the day (31 Jan + 1 → 28/29 Feb). */
export function addMonths(isoDate: string, months: number) {
  const [y, m, d] = isoDate.split("-").map(Number) as [number, number, number];
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return `${first.getUTCFullYear()}-${String(first.getUTCMonth() + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/** Done: a repeating reminder moves on (from its own due date, never drifting) and alerts again; a one-off is closed. */
export async function doneReminderTx(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const [r] = await tx.select().from(s.staffReminders).where(and(eq(s.staffReminders.id, id), eq(s.staffReminders.businessId, bid), isNull(s.staffReminders.deletedAt), isNull(s.staffReminders.doneAt))).for("update");
  if (!r) throw new AppError("That reminder was already done or removed");
  if (r.repeatMonths) {
    let next = addMonths(r.dueOn, r.repeatMonths);
    while (next <= today(session)) next = addMonths(next, r.repeatMonths); // done late: the next one still lands ahead
    await tx.update(s.staffReminders).set({ dueOn: next, notified: {}, updatedAt: new Date() }).where(eq(s.staffReminders.id, id));
    return { id, nextDueOn: next };
  }
  await tx.update(s.staffReminders).set({ doneAt: new Date(), doneBy: session.user.id, updatedAt: new Date() }).where(eq(s.staffReminders.id, id));
  return { id, nextDueOn: null };
}

export async function removeReminderTx(tx: Tx, session: Session, id: number) {
  const [r] = await tx.update(s.staffReminders).set({ deletedAt: new Date() }).where(and(eq(s.staffReminders.id, id), eq(s.staffReminders.businessId, session.business!.id), isNull(s.staffReminders.deletedAt))).returning({ id: s.staffReminders.id, userId: s.staffReminders.userId });
  if (!r) throw new AppError("That reminder was not found");
  return r;
}

// ───────────────────────────── daily digest (job hrm_daily) ─────────────────────────────

/** Which stage an alert is in for the digest: 30 days, 7 days, or expired / due today. Each is sent once. */
export function stageOf(a: Pick<HrAlert, "daysLeft" | "severity">): "30" | "7" | "0" | null {
  if (a.severity === "missing" || a.severity === "upcoming" || a.daysLeft == null) return null;
  return a.daysLeft <= 0 ? "0" : a.daysLeft <= 7 ? "7" : "30";
}

/**
 * One business's digest: the alerts that reached a new stage since the last run. Marks them sent, and returns them with
 * the people to tell (active sign-ins with an email who hold hrm.reminders.notify, or the Admin role).
 */
export async function hrDigestTx(tx: Tx, b: { id: number; timeZone: string | null }) {
  const t = localDay(new Date(), b.timeZone);
  const fresh = (await hrAlerts(tx, b.id, t)).filter((a) => { const st = stageOf(a); return st && !a.notified[st]; });
  if (!fresh.length) return { alerts: [] as HrAlert[], to: [] as Array<{ email: string; name: string }> };
  const to = await tx.execute<{ email: string; name: string }>(sql`
    select distinct u.email, trim(u.first_name || ' ' || coalesce(u.last_name, '')) as name from users u
     where u.business_id = ${b.id} and u.deleted_at is null and u.is_active and u.allow_login and u.email is not null
       and not exists (select 1 from user_permission_overrides o where o.user_id = u.id and o.permission_key = 'hrm.reminders.notify' and o.effect = 'deny')
       and (exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id and r.is_system)
         or exists (select 1 from user_roles ur join role_permissions rp on rp.role_id = ur.role_id where ur.user_id = u.id and rp.permission_key = 'hrm.reminders.notify')
         or exists (select 1 from user_permission_overrides o where o.user_id = u.id and o.permission_key = 'hrm.reminders.notify' and o.effect = 'allow'))`);
  // nobody to tell yet: keep them unsent, so the first person who gets the key also gets the backlog
  if (!to.length) return { alerts: [] as HrAlert[], to: [] as Array<{ email: string; name: string }> };
  const now = new Date().toISOString();
  for (const a of fresh) {
    const mark = sql`jsonb_set(coalesce(notified, '{}'::jsonb), ${`{${stageOf(a)}}`}::text[], to_jsonb(${now}::text))`;
    if (a.kind === "document") await tx.execute(sql`update staff_documents set notified = ${mark} where id = ${a.refId} and business_id = ${b.id}`);
    else if (a.kind === "reminder") await tx.execute(sql`update staff_reminders set notified = ${mark} where id = ${a.refId} and business_id = ${b.id}`);
    else if (a.kind === "entitlement" || a.kind === "cover") await tx.execute(sql`update staff_benefits set notified = ${mark} where id = ${a.refId} and business_id = ${b.id}`);
    else await tx.execute(sql`update staff_profiles set notified = jsonb_set(coalesce(notified, '{}'::jsonb), ${`{${a.kind}}`}::text[],
      coalesce(notified -> ${a.kind}, '{}'::jsonb) || jsonb_build_object(${stageOf(a)}::text, ${now}::text)) where user_id = ${a.refId} and business_id = ${b.id}`);
  }
  return { alerts: fresh, to: [...to] };
}

const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function digestMail(businessName: string, alerts: HrAlert[], appUrl: string) {
  const line = (a: HrAlert) => `${a.name ? `${a.name} — ` : ""}${a.title}${a.detail && (a.kind === "document" || a.kind === "cover") ? ` (${a.detail})` : ""}: ${dueWords(a)}`;
  const text = [`Staff papers and dates for ${businessName}:`, "", ...alerts.map((a) => `• ${line(a)}`), "", `Open: ${appUrl}/staff/reminders`].join("\n");
  const html = `<p>Staff papers and dates for <b>${esc(businessName)}</b>:</p><ul>${alerts.map((a) => `<li${a.severity === "expired" ? ' style="color:#b91c1c"' : ""}>${esc(line(a))}</li>`).join("")}</ul><p><a href="${esc(appUrl)}/staff/reminders">Open papers &amp; reminders</a></p>`;
  const expired = alerts.filter((a) => a.severity === "expired").length;
  return { subject: `${expired ? `${expired} expired · ` : ""}${alerts.length} staff date${alerts.length === 1 ? "" : "s"} need attention — ${businessName}`, text, html };
}

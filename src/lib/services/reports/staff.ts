import "server-only";
import { sql, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import { can, type Session } from "@/lib/auth/session";
import type { Column, ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { locScope, n2, capRows } from "@/lib/reports/sql";
import { calendars, balancesFor } from "@/lib/services/attendance";
import { hrAlerts, today } from "@/lib/services/hrm";
import { staffAdvanceOpen } from "@/lib/services/money-post";
import { governmentDues } from "@/lib/services/deductions";
import { summarise } from "@/lib/attendance-calc";
import { BASIS_NAMES, EMPLOYMENT_LABELS, STATUS_LABELS } from "@/lib/hrm-labels";

/**
 * docs/32 H4 — Reports › Staff & HR. Pay figures (register, salary cost, advances, benefits) need `hrm.pay_details`;
 * the rest `hrm.view`. Salaries count once a run is approved (cancelled runs and lines are left out). A person's
 * location is the run's location, else their HR profile's.
 */

const bidOf = (s: Session) => s.business!.id;
const MAX = 3000;
/** A date column inside the window (dates, not timestamps: payroll periods, paper expiry, benefit use). */
const days = (f: ReportFilters, col: string): SQL => {
  const c = sql.raw(col);
  return sql`${f.from ? sql`${c} >= ${f.from}::date` : sql`true`} and ${f.to ? sql`${c} <= ${f.to}::date` : sql`true`}`;
};
const NAME = sql.raw(`trim(u.first_name || ' ' || coalesce(u.last_name, ''))`);
const monthOf = (iso: string) => new Date(`${iso.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
/** Staff locations the viewer may see: their profile location (people with none are shown to everyone). */
const staffLoc = (s: Session, f: ReportFilters, col = "p.location_id") => sql`(${sql.raw(col)} is null or ${locScope(s, f, col)})`;

// ───────── payroll register ─────────
async function payrollRegister(session: Session, f: ReportFilters): Promise<ReportResult> {
  const part = (types: string, extra = "") => sql.raw(`coalesce((select sum((x->>'amount')::numeric) from jsonb_array_elements(l.breakdown) x where x->>'type' in (${types})${extra}), 0)`);
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select ${NAME} as name, '/staff/' || u.id as _href, p.employee_code as code, coalesce(lr.name, lp.name) as location, r.run_no, '/staff/payroll/' || r.id as _rhref,
      r.period_from::text as period_from, r.period_to::text as period_to,
      ${part("'basic'")} as basic, ${part("'allowance'")} as allowances, ${part("'overtime','earning'")} as extras, ${part("'unpaid_leave'")} as unpaid,
      l.gross, l.deductions, l.advance_recovery, l.net, coalesce(d.paid_total, 0) as paid, greatest(coalesce(d.grand_total, 0) - coalesce(d.paid_total, 0), 0) as due
      from payroll_lines l join payroll_runs r on r.id = l.run_id join users u on u.id = l.user_id
      left join staff_profiles p on p.user_id = l.user_id left join locations lr on lr.id = r.location_id left join locations lp on lp.id = p.location_id
      left join documents d on d.id = l.expense_document_id
     where l.business_id = ${bidOf(session)} and l.cancelled_at is null and r.status in ('approved', 'paid') and ${days(f, "r.period_from")}
       and ${locScope(session, f, "coalesce(r.location_id, p.location_id, 0)")} ${f.params.userId ? sql`and l.user_id = ${Number(f.params.userId)}` : sql``}
     order by r.period_from desc, 1`, MAX, ["basic", "allowances", "extras", "unpaid", "gross", "deductions", "advance_recovery", "net", "paid", "due"]);
  for (const r of rows) { r.month = String(r.period_from).endsWith("-01") ? monthOf(String(r.period_from)) : `${r.period_from} – ${r.period_to}`; r.unpaid = -Math.abs(Number(r.unpaid)); }
  const t = (k: string) => all.reduce((a, r) => a.plus(String(r[k] ?? 0)), new Decimal(0)).toFixed(2);
  return {
    columns: [
      { key: "name", label: "Staff member", href: "_href" }, { key: "code", label: "Code", kind: "mono" }, { key: "location", label: "Location" }, { key: "month", label: "Period" },
      { key: "run_no", label: "Run", kind: "mono", href: "_rhref" },
      { key: "basic", label: "Basic", kind: "money" }, { key: "allowances", label: "Allowances", kind: "money" }, { key: "extras", label: "Overtime & extras", kind: "money" }, { key: "unpaid", label: "Unpaid leave", kind: "money" },
      { key: "gross", label: "Gross", kind: "money" }, { key: "deductions", label: "Deductions", kind: "money" }, { key: "advance_recovery", label: "Advance set off", kind: "money" },
      { key: "net", label: "Net", kind: "money" }, { key: "paid", label: "Paid", kind: "money" }, { key: "due", label: "Still to pay", kind: "money" },
    ],
    rows, truncated, whole,
    kpis: [
      { label: "Payslips", value: String(all.length), kind: "int" }, { label: "Gross", value: t("gross") }, { label: "Net", value: t("net") },
      { label: "Still to pay", value: t("due"), tone: Number(t("due")) > 0.005 ? "amber" : "neutral" },
    ],
    note: "One row per person per approved payroll run whose period starts in the window. Gross = basic + allowances + overtime and extras − unpaid leave; Net = gross − deductions − advance set off.",
  };
}

// ───────── salary cost by location / department ─────────
async function salaryCost(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const by = f.params.groupBy === "department" ? "department" : f.params.groupBy === "designation" ? "designation" : "location";
  const key = by === "department" ? sql.raw("coalesce(dp.name, 'No department')") : by === "designation" ? sql.raw("coalesce(dg.name, 'No designation')") : sql.raw("coalesce(lr.name, lp.name, 'No location')");
  const rows = await db.execute<{ grp: string; month: string; gross: string; net: string; people: number }>(sql`
    select ${key} as grp, to_char(r.period_from, 'YYYY-MM') as month, sum(l.gross) as gross, sum(l.net) as net, count(distinct l.user_id)::int as people
      from payroll_lines l join payroll_runs r on r.id = l.run_id
      left join staff_profiles p on p.user_id = l.user_id left join hr_departments dp on dp.id = p.department_id left join hr_designations dg on dg.id = p.designation_id
      left join locations lr on lr.id = r.location_id left join locations lp on lp.id = p.location_id
     where l.business_id = ${bidOf(session)} and l.cancelled_at is null and r.status in ('approved', 'paid') and ${days(f, "r.period_from")}
       and ${locScope(session, f, "coalesce(r.location_id, p.location_id, 0)")}
     group by 1, 2 order by 1, 2`);
  const months = [...new Set(rows.map((r) => r.month))].sort().slice(-24);
  const groups = [...new Set(rows.map((r) => r.grp))];
  const out: Row[] = groups.map((g) => {
    const o: Row = { grp: g };
    let tot = new Decimal(0);
    for (const m of months) { const v = rows.find((r) => r.grp === g && r.month === m)?.gross ?? 0; o[m] = n2(v); tot = tot.plus(v); }
    o.total = tot.toFixed(2);
    o.people = Math.max(0, ...rows.filter((r) => r.grp === g).map((r) => Number(r.people)));
    return o;
  });
  const label = by === "department" ? "Department" : by === "designation" ? "Designation" : "Location";
  return {
    columns: [{ key: "grp", label }, { key: "people", label: "Most people", kind: "int", noTotal: true }, ...months.map((m): Column => ({ key: m, label: monthOf(`${m}-01`), kind: "money" })), { key: "total", label: "Total", kind: "money" }],
    rows: out,
    kpis: [{ label: "Salary cost (gross)", value: out.reduce((a, r) => a.plus(String(r.total)), new Decimal(0)).toFixed(2) }, { label: label + "s", value: String(out.length), kind: "int" }],
    note: "Gross salary of approved payroll runs, by the month the run's period starts. Final settlements' leave and end of service are expenses, not in here.",
  };
}

// ───────── advances outstanding ─────────
async function advances(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb(); const bid = bidOf(session);
  const people = await db.execute<{ id: number; name: string; code: string | null; location: string | null; status: string | null; recovery: string | null }>(sql`
    select u.id, ${NAME} as name, p.employee_code as code, l.name as location, p.status,
      (select sp.advance_recovery from staff_pay sp where sp.user_id = u.id and sp.business_id = ${bid} and sp.effective_from <= current_date order by sp.effective_from desc limit 1) as recovery
      from users u left join staff_profiles p on p.user_id = u.id left join locations l on l.id = p.location_id
     where u.business_id = ${bid} and u.deleted_at is null and not u.is_super_admin and ${staffLoc(session, f)}
       and exists (select 1 from payments pm where pm.business_id = ${bid} and pm.ledger_key = 'staff:' || u.id)
     order by 2`);
  const rows: Row[] = [];
  for (const p of people) {
    const open = await staffAdvanceOpen(db as never, bid, Number(p.id));
    if (open.lte(0.005)) continue;
    const rec = Number(p.recovery ?? 0);
    rows.push({ name: p.name, _href: `/staff/${p.id}`, code: p.code, location: p.location, status: p.status ? STATUS_LABELS[p.status as keyof typeof STATUS_LABELS] : null,
      owed: open.toFixed(2), recovery: rec ? n2(rec) : null, months: rec ? Math.ceil(open.div(rec).toNumber()) : null, _lhref: `/accounts/ledger?key=${encodeURIComponent(`staff:${p.id}`)}`, ledger: "Statement" });
  }
  return {
    columns: [{ key: "name", label: "Staff member", href: "_href" }, { key: "code", label: "Code", kind: "mono" }, { key: "location", label: "Location" }, { key: "status", label: "Status" },
      { key: "owed", label: "Advance owed", kind: "money" }, { key: "recovery", label: "Set off a month", kind: "money", noTotal: true }, { key: "months", label: "Months to clear", kind: "int", noTotal: true }, { key: "ledger", label: "", href: "_lhref" }],
    rows,
    kpis: [{ label: "People owing", value: String(rows.length), kind: "int" }, { label: "Total owed", value: rows.reduce((a, r) => a.plus(String(r.owed)), new Decimal(0)).toFixed(2), tone: rows.length ? "amber" : "neutral" }],
    note: "Money paid to staff that is not yet set off against salary or a settlement, as of now. Set off a month = the advance recovery on their current pay.",
  };
}

// ───────── government deductions (deduction rules) ─────────
async function governmentDeductions(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const rule = f.params?.rule ? Number(f.params.rule) : null;
  const rows = await governmentDues(db as never, bidOf(session), today(session), { from: f.from?.slice(0, 7) ?? null, to: f.to?.slice(0, 7) ?? null, ruleId: rule });
  const out: Row[] = rows.map((r) => ({
    month: monthOf(`${r.month}-01`), rule: r.rule, people: r.people, employee: r.employee, employer: r.employer, total: r.total, paid: r.paid, owed: r.owed,
    due_on: r.dueOn, state: Number(r.owed) <= 0.005 ? "Paid" : r.late ? "Late" : "Due", _href: "/staff/dues",
  }));
  const sum = (k: "owed" | "total") => rows.reduce((a, r) => a.plus(r[k]), new Decimal(0)).toFixed(2);
  return {
    columns: [{ key: "month", label: "Month" }, { key: "rule", label: "Rule", href: "_href" }, { key: "people", label: "People", kind: "int", noTotal: true },
      { key: "employee", label: "From salaries", kind: "money" }, { key: "employer", label: "Business share", kind: "money" }, { key: "total", label: "Total", kind: "money" },
      { key: "paid", label: "Paid", kind: "money" }, { key: "owed", label: "Owed", kind: "money" }, { key: "due_on", label: "Due by", kind: "date" }, { key: "state", label: "" }],
    rows: out,
    kpis: [{ label: "Total for the period", value: sum("total") }, { label: "Still owed", value: sum("owed"), tone: rows.some((r) => r.late) ? "red" : "neutral" }, { label: "Late", value: String(rows.filter((r) => r.late).length), kind: "int", tone: rows.some((r) => r.late) ? "red" : "neutral" }],
    note: "Per deduction rule and month (the month a payroll period ends in), from approved runs. Paid = money paid out of the rule's payable account, set against the oldest month first.",
  };
}

// ───────── benefits & tickets cost ─────────
async function benefitCost(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const rows = await db.execute<Row>(sql`
    select bt.name as benefit, ${NAME} as name, '/staff/' || u.id as _href, count(*)::int as uses, sum(coalesce(bu.amount, 0)) as amount, max(bu.used_on)::text as last_used
      from staff_benefit_uses bu join staff_benefits sb on sb.id = bu.staff_benefit_id join hr_benefit_types bt on bt.id = sb.benefit_type_id
      join users u on u.id = sb.user_id left join staff_profiles p on p.user_id = u.id
     where bu.business_id = ${bidOf(session)} and ${days(f, "bu.used_on")} and ${staffLoc(session, f)}
       ${f.params.benefit ? sql`and bt.id = ${Number(f.params.benefit)}` : sql``}
     group by bt.name, bt.sort_order, u.id, 2 order by bt.sort_order, bt.name, 2 limit ${MAX}`);
  return {
    columns: [{ key: "benefit", label: "Benefit", group: true }, { key: "name", label: "Staff member", href: "_href" }, { key: "uses", label: "Times", kind: "int" }, { key: "amount", label: "Cost", kind: "money" }, { key: "last_used", label: "Last", kind: "date" }],
    rows,
    kpis: [{ label: "Uses", value: String(rows.reduce((a, r) => a + Number(r.uses), 0)), kind: "int" }, { label: "Cost", value: rows.reduce((a, r) => a.plus(String(r.amount ?? 0)), new Decimal(0)).toFixed(2) }],
    note: "Tickets, uniforms, insurance and other benefits used in the window (each use is also an expense). Allowances paid with salary are in the payroll register.",
  };
}

// ───────── attendance summary ─────────
async function attendanceSummary(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb(); const bid = bidOf(session);
  const to = f.to || today(session), from = f.from || `${to.slice(0, 7)}-01`;
  const people = await db.execute<{ id: number; name: string; code: string | null; location: string | null; joined: string | null; left_on: string | null; hpd: string | null }>(sql`
    select u.id, ${NAME} as name, p.employee_code as code, l.name as location, p.joined_on::text as joined, p.left_on::text as left_on,
      (select sp.hours_per_day from staff_pay sp where sp.user_id = u.id and sp.business_id = ${bid} order by sp.effective_from desc limit 1) as hpd
      from users u join staff_profiles p on p.user_id = u.id left join locations l on l.id = p.location_id
     where u.business_id = ${bid} and u.deleted_at is null and not u.is_super_admin and ${staffLoc(session, f)}
       and (p.joined_on is null or p.joined_on <= ${to}::date) and (p.left_on is null or p.left_on >= ${from}::date)
     order by 2 limit 500`);
  const cal = await calendars(db, bid, people.map((p) => Number(p.id)), from, to);
  const rows: Row[] = [];
  for (const p of people) {
    const c = cal.get(Number(p.id)); if (!c) continue;
    const a = from < (p.joined ?? from) ? p.joined! : from, b = p.left_on && p.left_on < to ? p.left_on : to;
    const s = summarise(c, a, b, Number(p.hpd ?? 8)).summary;
    rows.push({ name: p.name, _href: `/staff/${p.id}`, code: p.code, location: p.location, worked: s.worked + s.offWorked, off_worked: s.offWorked || null, absent: s.absent, half: s.half,
      paid_leave: s.paidLeave, unpaid_leave: s.unpaidLeave, overtime: s.overtime });
  }
  return {
    columns: [{ key: "name", label: "Staff member", href: "_href" }, { key: "code", label: "Code", kind: "mono" }, { key: "location", label: "Location" },
      { key: "worked", label: "Worked", kind: "qty" }, { key: "off_worked", label: "On days off", kind: "qty" }, { key: "absent", label: "Absent", kind: "qty" }, { key: "half", label: "Half days", kind: "qty" },
      { key: "paid_leave", label: "Paid leave", kind: "qty" }, { key: "unpaid_leave", label: "Unpaid leave", kind: "qty" }, { key: "overtime", label: "Overtime h", kind: "qty" }],
    rows,
    note: `From the attendance grid, ${from} to ${to}. Unmarked working days count as worked; week-offs and holidays are left out.`,
  };
}

// ───────── leave balances ─────────
async function leaveBalancesReport(session: Session, f: ReportFilters): Promise<ReportResult> {
  const year = Number(f.params.year) || Number(today(session).slice(0, 4));
  const { people, balances } = await balancesFor(session, year);
  const rows: Row[] = [];
  for (const p of people) for (const b of balances.filter((x) => x.userId === p.userId)) {
    rows.push({ name: p.name, _href: `/staff/${p.userId}`, designation: p.designation, leave: b.name, given: b.limited ? b.entitled : null, carried: b.limited ? b.carried : null,
      taken: b.taken, waiting: b.pending || null, left: b.limited ? b.left : null });
  }
  return {
    columns: [{ key: "name", label: "Staff member", href: "_href", group: true }, { key: "designation", label: "Designation" }, { key: "leave", label: "Leave" },
      { key: "given", label: "Given", kind: "qty" }, { key: "carried", label: "Carried", kind: "qty" }, { key: "taken", label: "Taken", kind: "qty" }, { key: "waiting", label: "Waiting", kind: "qty" }, { key: "left", label: "Left", kind: "qty" }],
    rows, note: `Leave in ${year}. Blank Given / Left = a type with no limit (unpaid leave).`,
  };
}

// ───────── papers & expiry ─────────
async function papers(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb(); const bid = bidOf(session); const day = today(session);
  const view = f.view || "all";
  const docs = await db.execute<Row>(sql`
    select ${NAME} as name, '/staff/' || u.id as _href, t.name as paper, d.number, d.issued_on::text as issued_on, d.expires_on::text as expires_on,
      coalesce(d.remind_days, t.remind_days) as lead, (d.expires_on - ${day}::date) as days_left
      from staff_documents d join hr_document_types t on t.id = d.document_type_id join users u on u.id = d.user_id left join staff_profiles p on p.user_id = u.id
     where d.business_id = ${bid} and d.status = 'current' and u.deleted_at is null and coalesce(p.status, 'active') in ('active', 'on_leave') and ${staffLoc(session, f)}
     order by d.expires_on nulls last, 1 limit ${MAX}`);
  const rows: Row[] = docs.map((d) => {
    const left = d.days_left == null ? null : Number(d.days_left), lead = Number(d.lead ?? 30);
    const status = left == null ? "No expiry" : left < 0 ? "Expired" : left <= lead ? `Expires in ${left} days` : "Valid";
    return { ...d, status, days_left: left };
  });
  if (view !== "valid") {
    const missing = (await hrAlerts(db, bid, day, {})).filter((a) => a.kind === "missing");
    for (const m of missing) rows.unshift({ name: m.name, _href: m.userId ? `/staff/${m.userId}` : null, paper: m.title, status: "Missing" });
  }
  const shown = view === "due" ? rows.filter((r) => r.status === "Missing" || r.status === "Expired" || String(r.status).startsWith("Expires")) : rows;
  const count = (st: (v: string) => boolean) => rows.filter((r) => st(String(r.status))).length;
  return {
    columns: [{ key: "name", label: "Staff member", href: "_href" }, { key: "paper", label: "Paper" }, { key: "number", label: "Number", kind: "mono" },
      { key: "issued_on", label: "Issued", kind: "date" }, { key: "expires_on", label: "Expires", kind: "date" }, { key: "days_left", label: "Days left", kind: "int", noTotal: true }, { key: "status", label: "Status" }],
    rows: shown,
    kpis: [{ label: "Expired", value: String(count((v) => v === "Expired")), kind: "int", tone: count((v) => v === "Expired") ? "red" : "neutral" },
      { label: "Due soon", value: String(count((v) => v.startsWith("Expires"))), kind: "int", tone: "amber" }, { label: "Missing", value: String(count((v) => v === "Missing")), kind: "int", tone: count((v) => v === "Missing") ? "amber" : "neutral" }],
    note: "Current papers of people still working. Due soon = inside the paper's reminder window; Missing = a required paper type they don't have.",
  };
}

// ───────── staff list ─────────
async function staffList(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb(); const bid = bidOf(session);
  const pay = can(session, "hrm.pay_details");
  const st = f.params.status || "working";
  const rows = await db.execute<Row>(sql`
    select ${NAME} as name, '/staff/' || u.id as _href, p.employee_code as code, dg.name as designation, dp.name as department, l.name as location,
      p.joined_on::text as joined_on, p.employment_type, coalesce(p.status, 'active') as status, p.left_on::text as left_on, p.nationality,
      case when u.allow_login then 'Yes' else 'No' end as sign_in, u.mobile,
      cp.basis, cp.rate
      from users u left join staff_profiles p on p.user_id = u.id left join hr_designations dg on dg.id = p.designation_id left join hr_departments dp on dp.id = p.department_id
      left join locations l on l.id = p.location_id
      left join lateral (select sp.basis, sp.rate from staff_pay sp where sp.user_id = u.id and sp.business_id = ${bid} and sp.effective_from <= current_date order by sp.effective_from desc limit 1) cp on true
     where u.business_id = ${bid} and u.deleted_at is null and not u.is_super_admin and ${staffLoc(session, f)}
       ${st === "working" ? sql`and coalesce(p.status, 'active') in ('active', 'on_leave') and u.is_active` : st === "left" ? sql`and p.status in ('resigned', 'terminated', 'absconded')` : sql``}
     order by 2 limit ${MAX}`);
  for (const r of rows) {
    r.employment_type = r.employment_type ? EMPLOYMENT_LABELS[r.employment_type as keyof typeof EMPLOYMENT_LABELS] : null;
    r.status = STATUS_LABELS[r.status as keyof typeof STATUS_LABELS] ?? r.status;
    r.pay = pay && r.basis ? `${n2(r.rate)} · ${BASIS_NAMES[r.basis as keyof typeof BASIS_NAMES]}` : null;
  }
  return {
    columns: [{ key: "name", label: "Staff member", href: "_href" }, { key: "code", label: "Code", kind: "mono" }, { key: "designation", label: "Designation" }, { key: "department", label: "Department" },
      { key: "location", label: "Location" }, { key: "joined_on", label: "Joined", kind: "date" }, { key: "employment_type", label: "Type" }, { key: "status", label: "Status" },
      ...(st !== "working" ? [{ key: "left_on", label: "Left", kind: "date" } as Column] : []), { key: "nationality", label: "Nationality" }, { key: "mobile", label: "Mobile" }, { key: "sign_in", label: "Signs in" },
      ...(pay ? [{ key: "pay", label: "Pay" } as Column] : [])],
    rows, kpis: [{ label: "People", value: String(rows.length), kind: "int" }],
  };
}

const PAY = "hrm.pay_details";
export const STAFF_REPORTS: ReportDef[] = [
  { slug: "payroll-register", title: "Payroll register", group: "staff", module: "hrm", perm: PAY, defaultRange: "this_month", ranges: ["this_month", "month", "quarter", "fy", "all"],
    description: "Per person per payroll run: basic, allowances, overtime, unpaid leave, deductions, advance set off, net, paid and still to pay.",
    links: [{ label: "Payroll", href: "/staff/payroll", perm: "hrm.payroll.create" }], run: payrollRegister },
  { slug: "salary-cost", title: "Salary cost by location / department", group: "staff", module: "hrm", perm: PAY, defaultRange: "fy", ranges: ["this_month", "quarter", "fy", "all"],
    description: "Gross salary of approved runs by location, department or designation, a column per month.",
    params: async () => [{ key: "groupBy", label: "By", options: [{ value: "location", label: "Location" }, { value: "department", label: "Department" }, { value: "designation", label: "Designation" }], default: "location" }],
    run: salaryCost },
  { slug: "staff-advances", title: "Advances outstanding", group: "staff", module: "hrm", perm: PAY, dated: false,
    description: "Who owes what from salary advances, how much is set off each month and how long it takes to clear.", run: advances },
  { slug: "benefit-cost", title: "Benefits & tickets cost", group: "staff", module: "hrm", perm: PAY, defaultRange: "fy",
    description: "Air tickets, uniforms, insurance and other benefits used, per benefit and person.",
    params: async (s) => {
      const db = await getDb();
      const t = await db.execute<{ id: number; name: string }>(sql`select id, name from hr_benefit_types where business_id = ${s.business!.id} and deleted_at is null order by sort_order, name`);
      return [{ key: "benefit", label: "Benefit", options: t.map((x) => ({ value: String(x.id), label: x.name })), any: "All benefits" }];
    }, run: benefitCost },
  { slug: "attendance-summary", title: "Attendance summary", group: "staff", module: "hrm", perm: "hrm.view", defaultRange: "this_month", ranges: ["this_month", "month", "quarter", "fy"],
    description: "Per person: days worked, on days off, absent, half days, paid and unpaid leave, overtime.", links: [{ label: "Attendance", href: "/staff/attendance", perm: "hrm.view" }], run: attendanceSummary },
  { slug: "leave-balances", title: "Leave balances", group: "staff", module: "hrm", perm: "hrm.view", dated: false,
    description: "Every person and leave type: given, carried over, taken, waiting and left for a year.",
    params: async (s) => { const y = Number(today(s).slice(0, 4)); return [{ key: "year", label: "Year", options: [y + 1, y, y - 1, y - 2].map((v) => ({ value: String(v), label: String(v) })), default: String(y) }]; },
    links: [{ label: "Leave", href: "/staff/leave", perm: "hrm.view" }], run: leaveBalancesReport },
  { slug: "staff-papers", title: "Papers & expiry", group: "staff", module: "hrm", perm: "hrm.view", dated: false,
    description: "Every current paper (Iqama, visa, passport, licence…) with its expiry and status; required papers that are missing.",
    views: [{ value: "all", label: "All papers", hint: "Every current paper and the missing ones" }, { value: "due", label: "Expired, due & missing", hint: "Only what needs action" }],
    links: [{ label: "Papers & reminders", href: "/staff/reminders", perm: "hrm.view" }], run: papers },
  { slug: "staff-list", title: "Staff list", group: "staff", module: "hrm", perm: "hrm.view", dated: false,
    description: "Code, designation, department, location, joining date, type, status, sign-in and (with pay access) pay.",
    params: async () => [{ key: "status", label: "Who", options: [{ value: "working", label: "Working" }, { value: "left", label: "Left" }, { value: "all", label: "Everyone" }], default: "working" }],
    run: staffList },
  { slug: "government-deductions", title: "Government deductions", group: "staff", module: "hrm", perm: PAY, defaultRange: "fy",
    description: "PF, ESI, GOSI and other deduction rules per month: taken from salaries, the business share, paid and still owed.",
    params: async (s) => {
      const db = await getDb();
      const t = await db.execute<{ id: number; name: string }>(sql`select id, name from hr_deduction_rules where business_id = ${s.business!.id} order by deleted_at nulls first, sort_order, name`);
      return [{ key: "rule", label: "Rule", options: t.map((x) => ({ value: String(x.id), label: x.name })), any: "All rules" }];
    },
    links: [{ label: "Government dues", href: "/staff/dues", perm: "hrm.pay_details" }], run: governmentDeductions },
  { slug: "end-of-service-owed", title: "End of service owed", group: "staff", module: "hrm", perm: PAY, dated: false, href: "/staff/end-of-service",
    description: "If everyone left today: end of service if ended by us and if they resign, and leave to pay out." },
];

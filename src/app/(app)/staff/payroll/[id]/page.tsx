import { payingBranch } from "@/lib/auth/locations";
import { notFound } from "next/navigation";
import { requirePermission, can } from "@/lib/auth/session";
import { getRun } from "@/lib/services/payroll";
import { expenseOptions } from "@/lib/services/expenses";
import { bankSettings, paperTypes } from "@/lib/services/bank-file";
import { Badge, RecordHeader } from "@/components/ui";
import { RunGrid } from "@/components/hrm/PayrollRun";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { CYCLE_LABELS, RUN_STATUS_LABELS, RUN_STATUS_TONE } from "@/lib/hrm-labels";

/** docs/32 §7.3 — one payroll run: draft (check, change, approve) → approved (pay all / per person) → paid. */
export default async function PayrollRunPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("hrm.payroll.create");
  const r = await getRun(session, Number((await params).id));
  if (!r) notFound();
  const { run } = r;
  const tz = session.business!.timeZone;
  const canPay = can(session, "hrm.payroll.pay") && can(session, "expense.pay");
  const opts = canPay && run.status === "approved" ? await expenseOptions(session, payingBranch(session)) : null;
  const bank = can(session, "hrm.payroll.pay") && (run.status === "approved" || run.status === "paid") ? { settings: bankSettings(session), paperTypes: await paperTypes(session) } : null;
  const period = run.cycle === "monthly" && run.periodFrom.endsWith("-01")
    ? new Date(`${run.periodFrom}T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })
    : `${fmtDate(run.periodFrom, tz)} – ${fmtDate(run.periodTo, tz)}`;
  const docs = r.lines.map((l) => l.docNo).filter(Boolean) as string[];
  return (
    <div>
      <RecordHeader backHref="/staff/payroll" title={period} code={run.runNo}
        meta={`${CYCLE_LABELS[run.cycle]} · ${run.location ?? "all locations"} · pay date ${fmtDate(run.payDate, tz)}`}
        pills={<Badge tone={RUN_STATUS_TONE[run.status]}>{RUN_STATUS_LABELS[run.status]}</Badge>} />
      {(run.approvedAt || docs.length > 0) && <p className="mb-2 text-[12.5px] text-ink-soft">{run.approvedAt && `Approved ${fmtDateTime(run.approvedAt, tz)}`}{docs.length > 0 && ` · salary expenses ${docs[0]}${docs.length > 1 ? ` … ${docs.at(-1)}` : ""}`}</p>}
      {run.notes && <p className="mb-2 text-[13px] text-ink-soft">{run.notes}</p>}
      {run.status === "draft" && <p className="mb-2 text-[12.5px] text-ink-soft">Type days or hours (daily and hourly pay), unpaid days, overtime and the advance to set off — the money is worked out again. Click a name to see how.</p>}
      <RunGrid runId={run.id} status={run.status} runNo={run.runNo} period={period} payDate={run.payDate} sym={session.business!.currencySymbol}
        lines={r.lines.map((l) => ({ id: l.id, userId: l.userId, name: l.name, code: l.code, mobile: l.mobile, basis: l.basis, rate: l.rate, units: l.units, unpaidDays: l.unpaidDays, overtimeHours: l.overtimeHours, typed: l.typed, attendance: l.attendance,
          gross: l.gross, deductions: l.deductions, statutory: l.statutory, employer: l.employer, advanceRecovery: l.advanceRecovery, net: l.net, breakdown: l.breakdown, docNo: l.docNo, paid: l.paid, due: l.due, notes: l.notes }))}
        rules={r.rules}
        totals={r.totals} canEdit={can(session, "hrm.payroll.create")} canApprove={can(session, "hrm.payroll.approve")} canPay={canPay}
        pay={opts && { methods: opts.methods, accounts: opts.accounts }} bank={bank} />
    </div>
  );
}

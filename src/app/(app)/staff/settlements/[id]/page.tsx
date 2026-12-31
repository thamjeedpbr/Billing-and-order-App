import { payingBranch } from "@/lib/auth/locations";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission, can } from "@/lib/auth/session";
import { getSettlement } from "@/lib/services/settlement";
import { expenseOptions } from "@/lib/services/expenses";
import { today } from "@/lib/services/hrm";
import { Badge, RecordHeader } from "@/components/ui";
import { SettlementSheet } from "@/components/hrm/Settlement";
import { fmtDate, fmtDateTime, num2 } from "@/lib/format";
import { REASON_LABELS, SETTLEMENT_STATUS_LABELS, SETTLEMENT_STATUS_TONE } from "@/lib/hrm-labels";

/** docs/32 §9 — one final settlement: draft (check, type over, add extras) → approved (posted) → paid. */
export default async function SettlementPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("hrm.payroll.create");
  const st = await getSettlement(session, Number((await params).id));
  if (!st) notFound();
  const tz = session.business!.timeZone, sym = session.business!.currencySymbol;
  const canPay = can(session, "hrm.payroll.pay") && can(session, "expense.pay");
  const opts = canPay && st.status === "approved" ? await expenseOptions(session, payingBranch(session)) : null;
  const wage = st.wageParts?.length ? st.wageParts.map((p) => `${p.name} ${num2(p.amount)}`).join(" + ") : null;
  return (
    <div>
      <RecordHeader backHref="/staff/settlements" title={st.name} code={st.settlementNo}
        meta={[st.designation, `${REASON_LABELS[st.reason]} · last day ${fmtDate(st.lastDay, tz)}`, st.service && `${st.service} of service`].filter(Boolean).join(" · ")}
        pills={<Badge tone={SETTLEMENT_STATUS_TONE[st.status]}>{SETTLEMENT_STATUS_LABELS[st.status]}</Badge>} />
      <p className="mb-2 text-[12.5px] text-ink-soft">
        Joined {st.joinedOn ? fmtDate(st.joinedOn, tz) : "— (no joining date on the HR profile)"} · wage for end of service <b className="text-ink">{sym}{num2(st.wage)}</b> a month{wage && ` (${wage})`}
        {st.approvedAt && ` · approved ${fmtDateTime(st.approvedAt, tz)}${st.approvedByName ? ` by ${st.approvedByName}` : ""}`}
        {" · "}<Link href={`/staff/${st.userId}`} className="font-semibold text-accent hover:underline">Staff page →</Link>
      </p>
      {st.status === "draft" && <p className="mb-2 text-[12.5px] text-ink-soft">Check each line. Edit types over an amount (↺ puts the worked-out one back); add an air ticket, bonus or a deduction. Approve posts it.</p>}
      <SettlementSheet id={st.id} no={st.settlementNo} name={st.name} status={st.status} lines={st.lines} total={String(st.total)} owed={st.owed} lastDay={st.lastDay} reason={st.reason} notes={st.notes}
        sym={sym} canEdit={can(session, "hrm.payroll.create")} canApprove={can(session, "hrm.payroll.approve")} canPay={canPay} pay={opts && { methods: opts.methods, accounts: opts.accounts }} today={today(session)} />
      {(st.docs.length > 0 || st.runNo) && (
        <div className="gbox mt-3 text-[12.5px]">
          <h3 className="mb-1 text-[13px] font-semibold">Posted</h3>
          <ul className="flex flex-col gap-0.5">
            {st.runNo && <li>Salary run <Link href={`/staff/payroll/${st.payrollRunId}`} className="font-mono font-semibold text-brand hover:underline">{st.runNo}</Link></li>}
            {st.docs.map((d) => <li key={d.id}><Link href={`/expenses/${d.id}`} className="font-mono font-semibold text-brand hover:underline">{d.docNo}</Link> · {num2(d.grand)} · {d.status === "cancelled" ? "cancelled" : Number(d.due) > 0.005 ? `to pay ${num2(d.due)}` : "paid"}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}

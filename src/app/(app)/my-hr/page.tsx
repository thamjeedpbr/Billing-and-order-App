import { requirePermission } from "@/lib/auth/session";
import { myHr } from "@/lib/services/my-hr";
import { today } from "@/lib/services/hrm";
import { Badge, Card, PageHeader } from "@/components/ui";
import { AskLeaveButton, TakeBackLeave } from "@/components/hrm/MyHr";
import { serviceWords } from "@/lib/eos-calc";
import { fmtDate, num2 } from "@/lib/format";
import { dueWords } from "@/lib/hrm-labels";

const STATUS = { pending: { label: "waiting", tone: "amber" }, approved: { label: "approved", tone: "blue" }, rejected: { label: "not approved", tone: "neutral" }, cancelled: { label: "taken back", tone: "neutral" } } as const;

/** docs/32 H4 — My HR: the signed-in person's own payslips, papers, attendance, leave and advance. Nothing about anyone else. */
export default async function MyHrPage() {
  const session = await requirePermission("hrm.self");
  const m = await myHr(session);
  const tz = session.business!.timeZone, day = today(session);
  const monthName = new Date(`${m.month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" });
  const period = (p: { cycle: string; periodFrom: string; periodTo: string }) => p.cycle === "monthly" && p.periodFrom.endsWith("-01")
    ? new Date(`${p.periodFrom}T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })
    : `${fmtDate(p.periodFrom, tz)} – ${fmtDate(p.periodTo, tz)}`;
  const types = m.leaveTypes.map((t) => ({ ...t, limited: m.leave.balances.find((b) => b.leaveTypeId === t.id)?.limited ?? false }));
  const a = m.attendance;
  const dash = (v: string | number | null | undefined) => (Number(v) ? num2(v) : "—");
  return (
    <div>
      <PageHeader title={`My HR — ${m.name}`}
        desc={[m.designation, m.location, m.joinedOn && `joined ${fmtDate(m.joinedOn, tz)} (${serviceWords(m.joinedOn, day)})`].filter(Boolean).join(" · ") || undefined}
        actions={<AskLeaveButton types={types} today={day} />} />
      {m.alerts.length > 0 && (
        <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-800">
          {m.alerts.map((x, i) => <div key={i}>Your {x.title} {dueWords(x)}{x.dueOn ? ` (${fmtDate(x.dueOn, tz)})` : ""}. HR has been reminded.</div>)}
        </div>
      )}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-3">
          <Card className="!p-0">
            <h2 className="border-b border-line-soft px-3 py-2">Payslips</h2>
            {m.payslips.length === 0 ? <p className="px-3 py-3 text-[13px] text-ink-soft">No payslips yet.</p> : (
              <div className="overflow-x-auto"><table className="dt">
                <thead><tr><th>Period</th><th className="text-right">Gross</th><th className="text-right">Deductions</th><th className="text-right">Advance</th><th className="text-right">Net</th><th>Paid</th><th /></tr></thead>
                <tbody>{m.payslips.map((p) => (
                  <tr key={p.id}>
                    <td>{period(p)}</td><td className="text-right tabular-nums">{num2(p.gross)}</td><td className="text-right tabular-nums">{dash(p.deductions)}</td><td className="text-right tabular-nums">{dash(p.advance)}</td>
                    <td className="text-right font-semibold tabular-nums">{num2(p.net)}</td>
                    <td>{Number(p.due) > 0.005 ? <Badge tone="amber">to pay {num2(p.due)}</Badge> : <Badge tone="blue">paid</Badge>}</td>
                    <td className="text-right"><a className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel" href={`/print/payslip/${p.id}`} target="_blank" rel="noreferrer">Payslip</a></td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
          </Card>
          <Card>
            <h2 className="mb-1">{monthName} attendance</h2>
            {a ? <p className="text-[13.5px]">{a.worked + a.offWorked} worked{a.absent ? ` · ${a.absent} absent` : ""}{a.half ? ` · ${a.half} half` : ""}{a.paidLeave + a.unpaidLeave ? ` · ${a.paidLeave + a.unpaidLeave} leave` : ""}{a.overtime ? ` · ${a.overtime} h overtime` : ""} <span className="text-ink-soft">· to today</span></p>
              : <p className="text-[13px] text-ink-soft">Nothing marked yet.</p>}
          </Card>
          <Card className="!p-0">
            <h2 className="border-b border-line-soft px-3 py-2">My leave requests</h2>
            {m.leave.requests.length === 0 ? <p className="px-3 py-3 text-[13px] text-ink-soft">None yet — use Ask for leave.</p> : (
              <table className="dt"><thead><tr><th>Leave</th><th>Days</th><th className="text-right" /><th>Status</th><th /></tr></thead>
                <tbody>{m.leave.requests.map((r) => (
                  <tr key={r.id}>
                    <td>{r.typeName}{r.reason && <div className="text-[11.5px] text-ink-soft">{r.reason}</div>}</td>
                    <td>{r.fromDay === r.toDay ? fmtDate(r.fromDay, tz) : `${fmtDate(r.fromDay, tz)} – ${fmtDate(r.toDay, tz)}`}</td>
                    <td className="text-right tabular-nums">{r.halfDay ? "½ day" : `${r.days} ${r.days === 1 ? "day" : "days"}`}</td>
                    <td><Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>{r.decisionNote && <div className="text-[11.5px] text-ink-soft">{r.decisionNote}</div>}</td>
                    <td className="text-right">{r.status === "pending" && <TakeBackLeave id={r.id} label={`${r.typeName}, ${fmtDate(r.fromDay, tz)}${r.fromDay === r.toDay ? "" : ` – ${fmtDate(r.toDay, tz)}`}`} />}</td>
                  </tr>
                ))}</tbody></table>
            )}
          </Card>
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <Card className="!p-0">
            <h2 className="border-b border-line-soft px-3 py-2">Leave left in {m.leave.year}</h2>
            <table className="dt"><tbody>{m.leave.balances.map((b) => (
              <tr key={b.leaveTypeId}><td>{b.name}</td><td className="text-right tabular-nums">{b.limited ? <><b>{b.left}</b> of {b.entitled + b.carried}{b.pending ? <div className="text-[11.5px] text-ink-soft">{b.pending} waiting</div> : null}</> : <span className="text-ink-soft">no limit</span>}</td></tr>
            ))}</tbody></table>
          </Card>
          <Card className="!p-0">
            <h2 className="border-b border-line-soft px-3 py-2">My papers</h2>
            {m.papers.length === 0 ? <p className="px-3 py-3 text-[13px] text-ink-soft">None on file.</p> : (
              <table className="dt"><tbody>{m.papers.map((p) => (
                <tr key={p.id}><td>{p.type}{p.number && <div className="font-mono text-[11.5px] text-ink-soft">{p.number}</div>}</td>
                  <td className="text-right">{p.expiresOn == null ? <span className="text-ink-soft">no expiry</span>
                    : p.daysLeft! < 0 ? <Badge tone="red">expired</Badge> : p.daysLeft! <= 30 ? <Badge tone="red">{p.daysLeft} days</Badge> : <Badge tone="blue">valid · {fmtDate(p.expiresOn, tz)}</Badge>}</td></tr>
              ))}</tbody></table>
            )}
          </Card>
          <Card>
            <h2 className="mb-1">Salary &amp; advance</h2>
            <dl className="text-[13px]">
              <div className="flex justify-between py-0.5"><dt className="text-ink-soft">Advance owed</dt><dd className="tabular-nums">{Number(m.advance) > 0 ? `${num2(m.advance)}${Number(m.recovery) ? ` · ${num2(m.recovery)} a month` : ""}` : "none"}</dd></div>
              {m.bank && <div className="flex justify-between py-0.5"><dt className="text-ink-soft">Paid to</dt><dd>{m.bank}</dd></div>}
            </dl>
          </Card>
        </div>
      </div>
      <p className="mt-2 text-[12px] text-ink-soft">Something wrong? Ask your manager — pay, papers and attendance are changed by HR.</p>
    </div>
  );
}

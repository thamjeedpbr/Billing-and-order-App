import Link from "next/link";
import { requirePermission, can } from "@/lib/auth/session";
import { listRuns } from "@/lib/services/payroll";
import { hrOptions, today } from "@/lib/services/hrm";
import { Badge, Card, EmptyState, LinkButton, PageHeader, Segmented, Toolbar } from "@/components/ui";
import { NewRunButton } from "@/components/hrm/PayrollRun";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { str, num } from "@/lib/list-params";
import { fmtDate, num2 } from "@/lib/format";
import { CYCLE_LABELS, RUN_STATUS_LABELS, RUN_STATUS_TONE } from "@/lib/hrm-labels";

/** docs/32 §7.3 — Staff › Payroll: one run per period, worked out, approved (salary expenses), then paid. */
export default async function PayrollPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("hrm.payroll.create");
  const sp = await searchParams;
  const status = str(sp, "status", "open"), page = num(sp, "page") ?? 1;
  const list = await listRuns(session, { status: status === "open" ? null : status, page });
  const o = await hrOptions(session);
  const tz = session.business!.timeZone;
  const link = (v: Record<string, string | number>) => `/staff/payroll?${new URLSearchParams({ status, ...Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x)])) })}`;
  const period = (r: { cycle: string; periodFrom: string; periodTo: string }) => r.cycle === "monthly" && r.periodFrom.endsWith("-01")
    ? new Date(`${r.periodFrom}T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })
    : `${fmtDate(r.periodFrom, tz)} – ${fmtDate(r.periodTo, tz)}`;
  return (
    <div>
      <PageHeader title="Payroll" desc="Salaries worked out for a period, posted as expenses, then paid"
        actions={<>
          <LinkButton href="/staff">Staff</LinkButton>
          <NewRunButton today={today(session)} locations={o.locations} />
        </>} />
      <Toolbar>
        <Segmented value={status} href={(v) => `/staff/payroll?status=${v}`} options={[
          { value: "open", label: "All runs" }, { value: "draft", label: "Draft" }, { value: "approved", label: "To pay", tone: "amber" }, { value: "paid", label: "Paid", tone: "blue" }, { value: "cancelled", label: "Cancelled" },
        ]} />
      </Toolbar>
      {list.rows.length === 0 ? (
        <EmptyState title="No payroll runs here" hint="Set each person's pay on their staff page, then start a run for the month (or week)." />
      ) : (
        <Card className="!p-0">
          <div className="overflow-x-auto"><table className="dt">
            <thead><tr><th>Run</th><th>Period</th><th>Paid every</th><th>Location</th><th className="text-right">People</th><th className="text-right">Gross</th><th className="text-right">Net</th><th className="text-right">Still to pay</th><th>Status</th></tr></thead>
            <tbody>{list.rows.map((r) => (
              <tr key={r.id}>
                <td><Link href={`/staff/payroll/${r.id}`} className="font-mono text-[12.5px] font-semibold text-brand hover:underline">{r.runNo}</Link></td>
                <td><Link href={`/staff/payroll/${r.id}`} className="hover:underline">{period(r)}</Link><div className="text-[11.5px] text-ink-soft">pay date {fmtDate(r.payDate, tz)}</div></td>
                <td>{CYCLE_LABELS[r.cycle]}</td><td>{r.location ?? "All"}</td>
                <td className="text-right tabular-nums">{r.people}</td><td className="text-right tabular-nums">{num2(r.gross)}</td><td className="text-right tabular-nums">{num2(r.net)}</td>
                <td className={`text-right tabular-nums ${Number(r.owed) > 0 ? "font-semibold text-amber-800" : "text-ink-soft"}`}>{Number(r.owed) > 0 ? num2(r.owed) : "—"}</td>
                <td><Badge tone={RUN_STATUS_TONE[r.status]}>{RUN_STATUS_LABELS[r.status]}</Badge></td>
              </tr>
            ))}</tbody>
          </table></div>
          {(page > 1 || list.hasMore) && (
            <div className="flex justify-end gap-1 border-t border-line-soft px-3 py-1.5">
              {page > 1 && <LinkButton href={link({ page: page - 1 })} className="!h-6 !px-2 !text-[12px]">‹ Newer</LinkButton>}
              {list.hasMore && <LinkButton href={link({ page: page + 1 })} className="!h-6 !px-2 !text-[12px]">Older ›</LinkButton>}
            </div>
          )}
        </Card>
      )}
      {!can(session, "hrm.payroll.approve") && <p className="mt-2 text-[12px] text-ink-soft">You can prepare runs; someone with “Approve payroll” posts them.</p>}
    </div>
  );
}

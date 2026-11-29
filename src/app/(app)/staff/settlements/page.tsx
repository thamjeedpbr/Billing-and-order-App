import Link from "next/link";
import { requirePermission } from "@/lib/auth/session";
import { listSettlements } from "@/lib/services/settlement";
import { Badge, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { fmtDate, num2 } from "@/lib/format";
import { REASON_LABELS, SETTLEMENT_STATUS_LABELS, SETTLEMENT_STATUS_TONE } from "@/lib/hrm-labels";

/** docs/32 §9 — Staff › Final settlements: everyone who left (or is leaving) and what they were paid. */
export default async function SettlementsPage() {
  const session = await requirePermission("hrm.payroll.create");
  const rows = await listSettlements(session);
  const tz = session.business!.timeZone;
  return (
    <div>
      <PageHeader title="Final settlements" desc="Salary to the last day, leave not taken and end of service for people leaving — start one with Leaving… on their staff page"
        actions={<><LinkButton href="/staff/end-of-service">End of service owed</LinkButton><LinkButton href="/staff">Staff</LinkButton></>} />
      {rows.length === 0 ? (
        <EmptyState title="No final settlements yet" hint="Open the person on Staff and press Leaving… to work one out." />
      ) : (
        <Card className="!p-0">
          <div className="overflow-x-auto"><table className="dt">
            <thead><tr><th>No.</th><th>Staff member</th><th>Last day</th><th>Why</th><th className="text-right">Total</th><th>Status</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td><Link href={`/staff/settlements/${r.id}`} className="font-mono text-[12.5px] font-semibold text-brand hover:underline">{r.no}</Link></td>
                <td><Link href={`/staff/${r.userId}`} className="hover:underline">{r.name}</Link></td>
                <td>{fmtDate(String(r.lastDay), tz)}</td><td>{REASON_LABELS[r.reason]}</td>
                <td className="text-right tabular-nums">{num2(r.total)}</td>
                <td><Badge tone={SETTLEMENT_STATUS_TONE[r.status]}>{SETTLEMENT_STATUS_LABELS[r.status]}</Badge></td>
              </tr>
            ))}</tbody>
          </table></div>
        </Card>
      )}
    </div>
  );
}

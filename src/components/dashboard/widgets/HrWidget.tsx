import Link from "next/link";
import type { Session } from "@/lib/auth/session";
import { Badge, Card } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { hrAlertSummary } from "@/lib/services/hrm";
import { dueWords, SEVERITY_TONE } from "@/lib/hrm-labels";

/**
 * Dashboard tile "Staff papers & dates" (docs/32 §6): expired, due this week, due within their reminder, missing, and
 * the most urgent rows. Shows when the HR module is on and the user has hrm.view. Hidden when there is nothing to do.
 */
export async function HrWidget({ session }: { session: Session }) {
  const d = await hrAlertSummary(session);
  if (!d.expired && !d.month && !d.missing) return null;
  const tz = session.business!.timeZone;
  const tile = (label: string, value: number, tone = "") => (
    <Link href="/staff/reminders" className="rounded-md border border-line-soft px-3 py-2 hover:bg-zebra">
      <div className="text-[11.5px] text-ink-soft">{label}</div>
      <div className={`text-[20px] font-semibold tabular-nums leading-tight ${value ? tone : ""}`}>{value}</div>
    </Link>
  );
  return (
    <Card>
      <div className="gbox-title flex items-center justify-between gap-2"><span>Staff papers &amp; dates</span><Link href="/staff/reminders" className="text-[13px] font-semibold normal-case tracking-normal text-accent hover:underline">Open</Link></div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {tile("Expired", d.expired, "text-red-700")}
        {tile("This week", d.week, "text-amber-700")}
        {tile("This month", d.month)}
        {tile("Missing", d.missing, "text-amber-700")}
      </div>
      {d.top.length > 0 && (
        <ul className="mt-2 divide-y divide-line-soft text-[13px]">{d.top.map((a) => (
          <li key={`${a.kind}${a.refId}${a.userId}`} className="flex items-center gap-2 py-1">
            <Badge tone={SEVERITY_TONE[a.severity]}>{dueWords(a)}</Badge>
            <span className="min-w-0 flex-1 truncate">{a.title}{a.name && <> · {a.userId ? <Link href={`/staff/${a.userId}`} className="text-brand hover:underline">{a.name}</Link> : a.name}</>}</span>
            {a.dueOn && <span className="tabular-nums text-ink-soft">{fmtDate(a.dueOn, tz)}</span>}
          </li>
        ))}</ul>
      )}
    </Card>
  );
}

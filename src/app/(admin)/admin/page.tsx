import Link from "next/link";
import { Card, PageHeader, Stat } from "@/components/ui";
import { listBusinessesAdmin } from "@/lib/services/platform";
import { fmtDate } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function AdminHome() {
  const rows = await listBusinessesAdmin();
  const count = (f: (r: (typeof rows)[number]) => boolean) => rows.filter(f).length;
  const soon = rows.filter((r) => (r.sub.state === "active" || r.sub.state === "trial") && r.sub.daysLeft != null && r.sub.daysLeft <= 7)
    .concat(rows.filter((r) => r.sub.state === "past_due"));
  return (
    <div>
      <PageHeader title="Dashboard" subtitle="Every business on the platform" />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Businesses" value={rows.length} href="/admin/businesses" />
        <Stat label="Active" value={count((r) => r.sub.state === "active")} tone="green" />
        <Stat label="On trial" value={count((r) => r.sub.state === "trial")} tone="blue" />
        <Stat label="Past due / expired" value={count((r) => r.sub.state === "past_due" || r.sub.state === "expired")} tone="amber" />
        <Stat label="No plan yet" value={count((r) => r.sub.state === "unmanaged")} />
      </div>
      <Card>
        <h2>Ending soon or overdue</h2>
        {soon.length === 0 ? <p className="text-[12.5px] text-ink-soft">Nothing ends in the next 7 days.</p> : (
          <table className="dt"><thead><tr><th>Business</th><th>Plan</th><th>Status</th><th>Ends</th><th className="num">Days left</th></tr></thead>
            <tbody>{soon.map((r) => <tr key={r.id}><td><Link className="font-medium text-brand hover:underline" href={`/admin/businesses/${r.id}`}>{r.name}</Link></td><td>{r.plan}</td><td>{r.sub.state}</td><td>{fmtDate(r.sub.periodEnd)}</td><td className="num">{r.sub.daysLeft}</td></tr>)}</tbody></table>
        )}
      </Card>
    </div>
  );
}

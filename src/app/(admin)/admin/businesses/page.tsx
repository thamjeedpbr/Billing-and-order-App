import Link from "next/link";
import { Card, LinkButton, PageHeader } from "@/components/ui";
import { listBusinessesAdmin } from "@/lib/services/platform";
import { SubBadge } from "@/components/admin/SubBadge";
import { fmtDate } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function BusinessesPage() {
  const rows = await listBusinessesAdmin();
  return (
    <div>
      <PageHeader title="Businesses" subtitle="Every customer, its plan and how far it has paid" actions={<LinkButton variant="primary" href="/admin/businesses/new">+ New business</LinkButton>} />
      <Card>
        <table className="dt">
          <thead><tr><th>Business</th><th>Owner</th><th>Plan</th><th>Status</th><th>Paid until</th><th className="num">Users</th><th className="num">Shops</th><th>Last sale</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}>
              <td><Link className="font-medium text-brand hover:underline" href={`/admin/businesses/${r.id}`}>{r.name}</Link><div className="text-[11.5px] text-ink-soft">#{r.id} · since {fmtDate(r.created_at)}</div></td>
              <td className="text-[12px]">{r.owner ?? "—"}</td>
              <td>{r.plan ?? "—"}</td>
              <td><SubBadge state={r.sub.state} /></td>
              <td>{r.sub.periodEnd ? fmtDate(r.sub.periodEnd) : r.plan ? "no end" : "—"}</td>
              <td className="num">{r.users}</td><td className="num">{r.locations}</td>
              <td>{r.last_sale ? fmtDate(r.last_sale) : "—"}</td>
            </tr>
          ))}</tbody>
        </table>
      </Card>
    </div>
  );
}

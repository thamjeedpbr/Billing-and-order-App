import Link from "next/link";
import { Badge, Card, LinkButton, PageHeader } from "@/components/ui";
import { companyCapacity, listBusinessesAdmin } from "@/lib/services/platform";
import { SubBadge } from "@/components/admin/SubBadge";
import { fmtDate } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function BusinessesPage() {
  const [rows, cap] = await Promise.all([listBusinessesAdmin(), companyCapacity()]);
  const limitNote = cap.max == null ? `${cap.used} companies · no limit${cap.issuedTo ? ` (licensed to ${cap.issuedTo})` : ""}` : `${cap.used} of ${cap.max} compan${cap.max === 1 ? "y" : "ies"} allowed${cap.issuedTo ? ` (licensed to ${cap.issuedTo})` : " (no deployment licence)"}`;
  return (
    <div>
      <PageHeader title="Businesses" subtitle={`Every customer, its plan and how far it has paid — ${limitNote}`} actions={cap.full ? <span className="text-[12.5px] text-ink-soft">Company limit reached ({cap.used} of {cap.max})</span> : <LinkButton variant="primary" href="/admin/businesses/new">+ New business</LinkButton>} />
      <Card>
        <table className="dt">
          <thead><tr><th>Business</th><th>Owner</th><th>Data</th><th>Plan</th><th>Status</th><th>Paid until</th><th className="num">Users</th><th className="num">Shops</th><th>Last sale</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}>
              <td><Link className="font-medium text-brand hover:underline" href={`/admin/businesses/${r.id}`}>{r.name}</Link><div className="text-[11.5px] text-ink-soft">#{r.id} · since {fmtDate(r.created_at)}</div></td>
              <td className="text-[12px]">{r.owner ?? "—"}</td>
              <td className="text-[12px]">{r.data_kind === "cloud" ? <>Own database{r.data_status !== "ready" && <> · <Badge tone={r.data_status === "provisioning" ? "blue" : "red"}>{r.data_status}</Badge></>}</> : r.data_kind === "offline" ? "Offline (PCs)" : "Main database"}{r.subdomain && <div className="text-ink-soft">{r.subdomain}.…</div>}</td>
              <td>{r.plan ?? "—"}</td>
              <td><SubBadge state={r.sub.state} />{!r.is_active && <span className="ml-1"><Badge tone="red">Off</Badge></span>}</td>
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

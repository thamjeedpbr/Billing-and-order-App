import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { repairScope } from "@/lib/services/repair";
import { openPartRequests } from "@/lib/services/repair-extras";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui";
import { fmtDate } from "@/lib/format";

/** Parts to order across open repair jobs (docs/30 §2): what to buy, for which job, oldest first. */
export default async function PartsToOrderPage() {
  const session = await requireSession();
  if (repairScope(session) === "none") notFound();
  const rows = await openPartRequests(await getDb(), session);
  const tz = session.business!.timeZone;
  // one line per part name for the shopping list
  const totals = new Map<string, number>();
  for (const r of rows.filter((x) => x.status === "requested")) totals.set(r.name, (totals.get(r.name) ?? 0) + r.quantity);
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Parts to order" subtitle="Parts asked for on repair jobs that haven't arrived yet" />
      {!rows.length ? <EmptyState title="Nothing to order" hint="Add a part to order on a repair job and it shows here." /> : (
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_280px]">
          <Card className="overflow-x-auto p-0">
            <table className="dt">
              <thead><tr><th>Asked</th><th>Job</th><th>Part</th><th className="text-right">Qty</th><th>Supplier</th><th>State</th><th>By</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>{fmtDate(r.createdAt, tz)}</td>
                    <td><Link href={`/repairs/${r.jobId}`} className="font-semibold text-accent hover:underline">{r.jobNo}</Link><div className="text-[12px] text-ink-soft">{[r.brand, r.model].filter(Boolean).join(" ")}</div></td>
                    <td>{r.name}{r.note ? <div className="text-[12px] text-ink-soft">{r.note}</div> : null}</td>
                    <td className="text-right">{r.quantity}</td>
                    <td>{r.supplier ?? "—"}</td>
                    <td><Badge tone={r.status === "ordered" ? "blue" : "amber"}>{r.status === "ordered" ? "Ordered" : "To order"}</Badge></td>
                    <td>{r.by ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <Card className="flex flex-col gap-1 text-[13.5px]">
            <h2 className="mb-1 text-[15px] font-semibold">Shopping list</h2>
            {[...totals.entries()].map(([n, q]) => <div key={n} className="flex"><span className="flex-1">{n}</span><b>{q}</b></div>)}
            {!totals.size && <span className="text-ink-soft">Everything is ordered.</span>}
          </Card>
        </div>
      )}
    </div>
  );
}

import Link from "next/link";
import { requirePermission, can } from "@/lib/auth/session";
import { listTrips } from "@/lib/services/trips";
import { laneOptions } from "@/lib/services/lanes";
import { Badge, EmptyState, LinkButton, PageHeader, Segmented, Toolbar } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { str, num, linker, type SPRec } from "@/lib/list-params";

/** Rounds that have been run: mine, or everyone's with `lanes.trip.view_all`. */
export default async function TripsPage({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requirePermission("lanes.view");
  const sp = await searchParams;
  const status = str(sp, "status"); const laneId = num(sp, "laneId");
  const [rows, lanes] = await Promise.all([listTrips(session, { status, laneId }), laneOptions(session)]);
  const sym = session.business!.currencySymbol;
  const href = linker("/lanes/trips", { status, laneId });
  const all = can(session, "lanes.trip.view_all");

  return (
    <div>
      <PageHeader
        title="Trips"
        subtitle={all ? "Every round that has been run" : "The rounds you have run"}
        actions={<LinkButton href="/lanes">Lanes</LinkButton>}
      />

      <Toolbar>
        <Segmented value={status} href={(v) => href({ status: v })} options={[{ value: "", label: "All" }, { value: "in_progress", label: "Running", tone: "green" }, { value: "completed", label: "Completed" }, { value: "cancelled", label: "Cancelled", tone: "red" }]} />
        {lanes.length > 1 && (
          <div className="flex items-center gap-1">
            <Link href={href({ laneId: null })} className={`rounded px-2 py-1 text-[12px] font-semibold ${laneId ? "text-ink-soft hover:text-ink" : "bg-white text-brand-2 shadow-sm"}`}>All lanes</Link>
            {lanes.map((l) => (
              <Link key={l.id} href={href({ laneId: l.id })} className={`rounded px-2 py-1 text-[12px] font-semibold ${laneId === l.id ? "bg-white text-brand-2 shadow-sm" : "text-ink-soft hover:text-ink"}`}>{l.name}</Link>
            ))}
          </div>
        )}
      </Toolbar>

      {rows.length === 0 ? (
        <EmptyState title="No trips yet" hint="Start a round from a lane — the trip records which stops were called on, what was sold and what was collected." action={<LinkButton href="/lanes" variant="primary">Go to lanes</LinkButton>} />
      ) : (
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th>Date</th><th>Lane</th><th>Rep</th><th className="num">Stops</th><th className="num">Sold</th><th className="num">Collected</th><th>Status</th></tr></thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id}>
                  <td className="whitespace-nowrap tabular-nums">
                    <Link href={`/lanes/trips/${t.id}`} className="font-medium text-brand hover:underline">{fmtDate(t.tripDate)}</Link>
                  </td>
                  <td className="whitespace-nowrap">{t.laneName}{t.laneCode && <span className="ml-1.5 font-mono text-[11.5px] text-ink-soft">{t.laneCode}</span>}</td>
                  <td className="text-ink-soft">{t.repName}</td>
                  <td className="num">
                    {t.visited} / {t.stops}
                    {t.skipped > 0 && <span className="text-amber-700"> · {t.skipped} skipped</span>}
                  </td>
                  <td className="num">{fmt(t.salesTotal, sym)}</td>
                  <td className="num font-semibold text-green-700">{fmt(t.collected, sym)}</td>
                  <td><Badge tone={t.status === "in_progress" ? "green" : t.status === "cancelled" ? "red" : "neutral"}>{t.status === "in_progress" ? "running" : t.status}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

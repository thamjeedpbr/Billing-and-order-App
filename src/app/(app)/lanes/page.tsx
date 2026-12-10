import { requirePermission, can } from "@/lib/auth/session";
import { listLanes } from "@/lib/services/lanes";
import { Badge, Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, Stat, Toolbar } from "@/components/ui";
import { ActionsHeader } from "@/components/ui/RowActions";
import { LaneRowActions } from "@/components/lanes/LaneRowActions";
import { fmt } from "@/components/documents/money";
import { str, linker, type SPRec } from "@/lib/list-params";
import Link from "next/link";

/**
 * The rounds. `Due` is what each route's shops owe right now, all time — the one figure that does not move with a
 * date filter, and the same balance the customers list shows. Sold and collected only mean something against a
 * window, so they live on the lane page and the report rather than on a standing list.
 */
export default async function LanesPage({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requirePermission("lanes.view");
  const sp = await searchParams;
  const q = str(sp, "q"); const status = str(sp, "status");
  const rows = await listLanes(session, { search: q, status });
  const sym = session.business!.currencySymbol;
  const href = linker("/lanes", { q, status });
  const perms = {
    create: can(session, "lanes.create"), edit: can(session, "lanes.edit"), del: can(session, "lanes.delete"),
    start: can(session, "lanes.trip.start"),
    report: can(session, "lanes.reports.own") || can(session, "lanes.reports.all"),
  };

  const totalDue = rows.reduce((a, r) => a + Number(r.routeDue), 0);
  const totalStops = rows.reduce((a, r) => a + r.stops, 0);
  const unmapped = rows.reduce((a, r) => a + (r.stops - r.mapped), 0);

  return (
    <div>
      <PageHeader
        title="Lanes"
        subtitle="Van sales, delivery and collection rounds"
        actions={<>
          <LinkButton href="/lanes/trips">Trips</LinkButton>
          {perms.report && <LinkButton href="/reports/lanes">Report</LinkButton>}
          {perms.create && <LinkButton href="/lanes/new" variant="primary" hotkey="F2" data-hotkey="new">New lane</LinkButton>}
        </>}
      />

      <div className="stat-strip mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
        <Stat label="Lanes" value={rows.length} hint={`${rows.filter((r) => r.status === "active").length} active`} />
        <Stat label="Stops" value={totalStops} hint={unmapped > 0 ? `${unmapped} without a map pin` : "all on the map"} tone={unmapped > 0 ? "amber" : "neutral"} />
        <Stat label="Owed on the rounds" value={fmt(totalDue, sym)} hint="every stop, all time" tone={totalDue > 0 ? "red" : "green"} />
        <Stat label="My open trip" value={rows.find((r) => r.openTripId) ? "Running" : "—"} hint={rows.find((r) => r.openTripId)?.name ?? "nothing in progress"} href={rows.find((r) => r.openTripId) ? `/lanes/trips/${rows.find((r) => r.openTripId)!.openTripId}` : undefined} tone={rows.some((r) => r.openTripId) ? "green" : "neutral"} />
      </div>

      <Toolbar>
        <form className="flex gap-1.5 max-sm:w-full">
          <SearchBox defaultValue={q} placeholder="Search lane name or code…" className="w-72 max-sm:w-full" hidden={{ status }} />
          <Button type="submit" variant="secondary">Find</Button>
        </form>
        <Segmented value={status} href={(v) => href({ status: v })} options={[{ value: "", label: "All" }, { value: "active", label: "Active", tone: "green" }, { value: "inactive", label: "Inactive" }]} />
      </Toolbar>

      {rows.length === 0 ? (
        <EmptyState
          title="No lanes yet"
          hint="A lane is a round of shops — the customers one rep visits in order, with what they owe and what was collected."
          action={perms.create && <LinkButton href="/lanes/new" variant="primary">Create the first lane</LinkButton>}
        />
      ) : (
        <>
        {/* Phones: one card per round — the rep's list, with the two things they do from it. */}
        <ul className="flex flex-col gap-1.5 sm:hidden">
          {rows.map((r) => (
            <li key={r.id} className="rounded-md border border-line bg-white shadow-[var(--shadow)]">
              <Link href={r.openTripId ? `/lanes/trips/${r.openTripId}` : `/lanes/${r.id}`} className="block px-3 py-2.5 active:bg-sel">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate font-semibold text-brand">{r.name}</span>
                      {r.code && <span className="font-mono text-[11.5px] text-ink-soft">{r.code}</span>}
                      {r.isDefault && <span className="text-[11px] font-semibold text-brand-2">★ mine</span>}
                    </div>
                    <div className="text-[12px] text-ink-soft">
                      {r.stops} stop{r.stops === 1 ? "" : "s"}{r.mapped < r.stops ? ` · ${r.stops - r.mapped} without a pin` : ""}{r.reps.length ? ` · ${r.reps.join(", ")}` : ""}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className={`text-[14px] font-bold tabular-nums ${Number(r.routeDue) > 0.005 ? "text-red-700" : "text-accent"}`}>{Number(r.routeDue) > 0.005 ? fmt(r.routeDue, sym) : "Settled"}</div>
                    {r.openTripId ? <Badge tone="green">trip running</Badge> : r.status !== "active" && <Badge tone="neutral">{r.status}</Badge>}
                  </div>
                </div>
              </Link>
              <div className="flex items-center gap-1 border-t border-line-soft px-2 py-1.5">
                <LaneRowActions id={r.id} name={r.name} openTripId={r.openTripId} can={perms} />
              </div>
            </li>
          ))}
        </ul>
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)] max-sm:hidden">
          <table className="dt">
            <thead><tr><th>Lane</th><th>Reps</th><th className="num">Stops</th><th className="num">Mapped</th><th className="num">Due</th><th>Status</th><th className="act"><ActionsHeader /></th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap">
                    <Link href={`/lanes/${r.id}`} className="font-medium text-brand hover:underline">{r.name}</Link>
                    {r.code && <span className="ml-1.5 font-mono text-[11.5px] text-ink-soft">{r.code}</span>}
                    {r.isDefault && <span className="ml-1.5 text-[11px] font-semibold text-brand-2">· my default</span>}
                    {r.locationName && <div className="text-[11.5px] text-ink-soft">{r.locationName}</div>}
                  </td>
                  <td className="max-w-[200px] truncate text-ink-soft">{r.reps.length ? r.reps.join(", ") : "—"}</td>
                  <td className="num">{r.stops}</td>
                  <td className="num">{r.mapped === r.stops ? r.stops : <span className="text-accent-2">{r.mapped} / {r.stops}</span>}</td>
                  <td className={`num font-semibold ${Number(r.routeDue) > 0.005 ? "text-red-700" : "text-accent"}`}>
                    {Number(r.routeDue) > 0.005 ? fmt(r.routeDue, sym) : "Settled"}
                  </td>
                  <td>
                    {r.openTripId
                      ? <Link href={`/lanes/trips/${r.openTripId}`}><Badge tone="green">trip running</Badge></Link>
                      : <Badge tone={r.status === "active" ? "blue" : "neutral"}>{r.status}</Badge>}
                  </td>
                  <td className="act">
                    <LaneRowActions id={r.id} name={r.name} openTripId={r.openTripId} can={perms} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
    </div>
  );
}

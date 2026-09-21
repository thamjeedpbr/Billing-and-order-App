import { Suspense } from "react";
import Link from "next/link";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { listTrips } from "@/lib/services/trips";
import { laneOptions } from "@/lib/services/lanes";
import { tripsPage } from "@/lib/services/list-actions";
import { Button, EmptyState, Input, LinkButton, PageHeader, Segmented, TableSkeleton, Toolbar } from "@/components/ui";
import { TripsTable } from "@/components/tables/TripsTable";
import { str, num, linker, PAGE_SIZE, type SPRec } from "@/lib/list-params";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Rounds that have been run: mine, or everyone's with `lanes.trip.view_all`. */
export default async function TripsPage({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requirePermission("lanes.view");
  const sp = await searchParams;
  const status = str(sp, "status"); const laneId = num(sp, "laneId");
  const from = DATE.test(str(sp, "from")) ? str(sp, "from") : "", to = DATE.test(str(sp, "to")) ? str(sp, "to") : "";
  const lanes = await laneOptions(session);
  const href = linker("/lanes/trips", { status, laneId, from, to });
  const all = can(session, "lanes.trip.view_all");
  const params = { status, laneId, from, to };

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
        <form className="ml-auto flex flex-wrap items-center gap-1.5">
          {status && <input type="hidden" name="status" value={status} />}
          {laneId && <input type="hidden" name="laneId" value={laneId} />}
          <Input type="date" name="from" defaultValue={from} className="!w-36" aria-label="From" />
          <span className="text-[12px] text-ink-soft">to</span>
          <Input type="date" name="to" defaultValue={to} className="!w-36" aria-label="To" />
          <Button type="submit" variant="secondary">Filter</Button>
          {(from || to) && <LinkButton href={href({ from: null, to: null })} variant="ghost">Clear</LinkButton>}
        </form>
      </Toolbar>

      <Suspense key={JSON.stringify(params)} fallback={<TableSkeleton cols={7} />}>
        <Grid session={session} params={params} filtered={Boolean(status || laneId || from || to)} />
      </Suspense>
    </div>
  );
}

async function Grid({ session, params, filtered }: { session: Session; params: Parameters<typeof listTrips>[1]; filtered: boolean }) {
  const list = await listTrips(session, { ...params, page: 1, pageSize: PAGE_SIZE });
  const empty = filtered
    ? <EmptyState title="No trips match" hint="Try another lane, status or date range." />
    : <EmptyState title="No trips yet" hint="Start a round from a lane — the trip records which stops were called on, what was sold and what was collected." action={<LinkButton href="/lanes" variant="primary">Go to lanes</LinkButton>} />;
  return <TripsTable initial={list} loadMore={tripsPage.bind(null, params)} sym={session.business!.currencySymbol} empty={empty} />;
}

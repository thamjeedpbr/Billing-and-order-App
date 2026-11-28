import Link from "next/link";
import { can, type Session } from "@/lib/auth/session";
import { Card } from "@/components/ui";
import { money } from "@/lib/format";
import { defaultLaneId, getLane, listLanes } from "@/lib/services/lanes";
import { laneReport } from "@/lib/services/lane-report";
import { NearestStopCard } from "@/components/lanes/NearestStopCard";

/**
 * Dashboard widget "My rounds" (Quikpair `LaneWidget.vue`, modules/lanes-field-sales.md): the active lanes with what
 * their shops owe, today's figures on the rep's default round, and the stop of that round they are standing nearest.
 * Shown when the lanes module is on and the user has `lanes.dashboard_widget`.
 */
export async function LaneWidget({ session }: { session: Session }) {
  const sym = session.business!.currencySymbol;
  const tz = session.business!.timeZone ?? "Asia/Kolkata";
  const [lanes, defId] = await Promise.all([listLanes(session, { status: "active" }), defaultLaneId(session)]);
  // The rep's own round first, then the others, newest first as listed.
  const ordered = [...lanes].sort((a, b) => Number(b.id === defId) - Number(a.id === defId));
  const mine = ordered.find((l) => l.id === defId) ?? null;

  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
  const canReport = can(session, "lanes.reports.all") || can(session, "lanes.reports.own");
  const ownOnly = can(session, "lanes.view_assigned_only") && !can(session, "lanes.reports.all");
  const [report, laneDetail] = await Promise.all([
    mine && canReport ? laneReport(session, { laneIds: [mine.id], from: today, to: today, userIds: ownOnly ? [session.user.id] : [] }) : null,
    mine ? getLane(session, mine.id) : null,
  ]);

  return (
    <Card>
      <div className="gbox-title flex items-center justify-between gap-2"><span>My rounds</span><Link href="/lanes" className="text-[13px] font-semibold normal-case tracking-normal text-accent hover:underline">Open lanes</Link></div>

      {mine && (
        <div className="mb-2 rounded-md border border-[#c9d9f8] bg-brand-soft px-3 py-2">
          <div className="flex items-center gap-2">
            <Link href={mine.openTripId ? `/lanes/trips/${mine.openTripId}` : `/lanes/${mine.id}`} className="min-w-0 flex-1 truncate font-semibold text-brand hover:underline">★ {mine.name}</Link>
            <span className="text-[11.5px] text-ink-soft">Today</span>
          </div>
          <div className="mt-1 grid grid-cols-2 gap-2">
            {report && <div><div className="text-[11px] text-ink-soft">{ownOnly ? "I collected" : "Collected"}</div><div className="text-[18px] font-semibold tabular-nums text-accent">{money(Number(report.summary.collected), sym)}</div></div>}
            <div><div className="text-[11px] text-ink-soft">Owed on the round</div><div className={`text-[18px] font-semibold tabular-nums ${Number(mine.routeDue) > 0.005 ? "text-red-700" : ""}`}>{money(Number(mine.routeDue), sym)}</div></div>
          </div>
        </div>
      )}

      {laneDetail && mine && (
        <NearestStopCard
          laneId={mine.id}
          tripId={mine.openTripId}
          sym={sym}
          canSell={can(session, "sale.create")}
          stops={laneDetail.stops.filter((s) => s.latitude && s.longitude).map((s) => ({ contactId: s.contactId, name: s.name, latitude: s.latitude, longitude: s.longitude, due: s.due }))}
        />
      )}

      {!ordered.length ? (
        <p className="py-3 text-center text-[13px] text-ink-soft">No active rounds{can(session, "lanes.create") ? <> — <Link href="/lanes/new" className="font-semibold text-accent hover:underline">create one</Link></> : ""}.</p>
      ) : (
        <ul className="mt-1 divide-y divide-line-soft text-[13px]">
          {ordered.slice(0, 6).map((l) => (
            <li key={l.id} className="flex items-center gap-2 py-1.5">
              <Link href={l.openTripId ? `/lanes/trips/${l.openTripId}` : `/lanes/${l.id}`} className="min-w-0 flex-1 truncate text-brand hover:underline">{l.id === defId ? "★ " : ""}{l.name}</Link>
              {l.openTripId && <span className="text-[11px] font-semibold text-accent">running</span>}
              <span className="text-[11.5px] text-ink-soft">{l.stops} stops</span>
              <span className={`w-24 text-right tabular-nums ${Number(l.routeDue) > 0.005 ? "text-red-700" : "text-accent"}`}>{Number(l.routeDue) > 0.005 ? money(Number(l.routeDue), sym) : "Settled"}</span>
            </li>
          ))}
        </ul>
      )}
      {!mine && ordered.length > 0 && <p className="mt-1 text-[11.5px] text-ink-soft">Set a default round from its lane page (☆ Make my default) to see today&rsquo;s figures and the nearest shop here.</p>}
    </Card>
  );
}

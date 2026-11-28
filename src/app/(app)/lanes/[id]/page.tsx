import Link from "next/link";
import { requirePermission, can } from "@/lib/auth/session";
import { getLane, laneCollectOptions } from "@/lib/services/lanes";
import { laneReport } from "@/lib/services/lane-report";
import { Badge, LinkButton, RecordHeader, Segmented, Stat } from "@/components/ui";
import { StartTripButton } from "@/components/lanes/LaneRowActions";
import { RouteLauncher } from "@/components/lanes/RouteLauncher";
import { LaneStops } from "@/components/lanes/LaneStops";
import { SetDefaultLane } from "@/components/lanes/SetDefaultLane";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { str, num, linker, type SPRec } from "@/lib/list-params";

/**
 * One round. Two kinds of number sit here on purpose: **Owed** is all-time and does not move with the window (it is
 * what the rep is going out to collect), while **Sold** and **Collected** only mean something against a window — and
 * a route is worked a day at a time, so the window opens on today rather than on every round ever driven.
 */
const RANGES: Record<string, { label: string; days: number; end?: number }> = {
  today: { label: "Today", days: 0 },
  yesterday: { label: "Yesterday", days: 1, end: 1 },
  week: { label: "7 days", days: 6 },
  month: { label: "30 days", days: 29 },
};

export default async function LanePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SPRec> }) {
  const session = await requirePermission("lanes.view");
  const { id } = await params;
  const sp = await searchParams;
  const laneId = Number(id);

  const { lane, stops, reps, openTrip } = await getLane(session, laneId);
  const sym = session.business!.currencySymbol;
  const tz = session.business!.timeZone ?? "Asia/Kolkata";

  const rangeKey = RANGES[str(sp, "range")] ? str(sp, "range") : "today";
  const now = new Date();
  const ymd = (daysBack: number) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(now.getTime() - daysBack * 86400000));
  const today = ymd(RANGES[rangeKey]!.end ?? 0);
  const from = ymd(RANGES[rangeKey]!.days);

  const canReport = can(session, "lanes.reports.all") || can(session, "lanes.reports.own");
  // A rep restricted to their own patch is shown their own figures; a supervisor sees the whole round's.
  const ownOnly = can(session, "lanes.view_assigned_only") && !can(session, "lanes.reports.all");
  const report = canReport ? await laneReport(session, { laneIds: [laneId], from, to: today, userIds: ownOnly ? [session.user.id] : [] }) : null;

  const { methods, accounts } = await laneCollectOptions(session);
  const owed = stops.reduce((a, s) => a + Math.max(0, Number(s.due)), 0);
  const mapped = stops.filter((s) => s.latitude && s.longitude).length;
  const href = linker(`/lanes/${laneId}`, { range: rangeKey }, { range: "today" });
  const isRep = reps.some((r) => r.userId === session.user.id);

  return (
    <div>
      <RecordHeader
        backHref="/lanes"
        title={lane.name}
        code={lane.code ?? undefined}
        meta={`${stops.length} stop${stops.length === 1 ? "" : "s"}${reps.length ? ` · ${reps.map((r) => r.name).join(", ")}` : " · no reps assigned"}`}
        pills={<>
          {openTrip && <Badge tone="green">round running</Badge>}
          <Badge tone={lane.status === "active" ? "blue" : "neutral"}>{lane.status}</Badge>
          <Badge tone={owed > 0.005 ? "red" : "green"}>{owed > 0.005 ? `Owed ${fmt(owed, sym)}` : "Settled"}</Badge>
        </>}
        actions={<>
          {can(session, "lanes.trip.start") && isRep && <StartTripButton laneId={laneId} openTripId={openTrip?.id ?? null} />}
          <RouteLauncher laneId={laneId} stops={stops.map((s) => ({ contactId: s.contactId, name: s.name, latitude: s.latitude, longitude: s.longitude }))} />
          {canReport && <LinkButton href={`/reports/lanes?laneIds=${laneId}`}>Full report</LinkButton>}
          {can(session, "lanes.edit") && <LinkButton href={`/lanes/${laneId}/edit`}>Edit lane</LinkButton>}
          {isRep && <SetDefaultLane laneId={laneId} isDefault={reps.find((r) => r.userId === session.user.id)?.isDefault ?? false} />}
          <span className="flex-1" />
          <LinkButton href={`/lanes/trips?laneId=${laneId}`}>Trips on this lane</LinkButton>
        </>}
      />

      {report && (
        <>
          <div className="mb-2 flex flex-wrap items-center gap-2 max-sm:-mx-1 max-sm:overflow-x-auto max-sm:px-1">
            <Segmented value={rangeKey} href={(v) => href({ range: v })} options={Object.entries(RANGES).map(([k, r]) => ({ value: k, label: r.label }))} />
            <span className="text-[11.5px] text-ink-soft">
              {ownOnly ? "Your own work on this round" : "Every rep on this round"} · {from === today ? fmtDate(today) : `${fmtDate(from)} – ${fmtDate(today)}`}
            </span>
          </div>
          <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
            <Stat label={ownOnly ? "I collected" : "Collected"} value={fmt(report.summary.collected, sym)} hint={`${report.summary.paymentsCount} payment${report.summary.paymentsCount === 1 ? "" : "s"}`} tone="green" />
            <Stat label={ownOnly ? "I sold" : "Sold"} value={fmt(report.summary.salesTotal, sym)} hint={`${report.summary.salesCount} invoice${report.summary.salesCount === 1 ? "" : "s"}`} />
            <Stat label="Owed on the round" value={fmt(owed, sym)} hint="all stops, all time" tone={owed > 0.005 ? "red" : "green"} />
            <Stat label="On the map" value={`${mapped} / ${stops.length}`} hint={mapped < stops.length ? "set the rest from a stop's menu" : "the route can be driven"} tone={mapped < stops.length ? "amber" : "neutral"} />
          </div>

          {report.byAccount.length > 0 && (
            <div className="mb-3 rounded-md border border-line bg-white px-3 py-2 shadow-[var(--shadow)]">
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Where the money landed</div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px]">
                {report.byAccount.map((a) => (
                  <span key={a.accountId ?? 0}>
                    <span className="font-semibold">{a.accountName}</span>{" "}
                    <span className="tabular-nums text-accent">{fmt(a.total, sym)}</span>{" "}
                    <span className="text-ink-soft">({a.methods.map((m) => `${m.method} ${fmt(m.amount, sym)}`).join(", ")})</span>
                  </span>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {lane.description && <p className="mb-3 text-[12.5px] text-ink-soft">{lane.description}</p>}

      {openTrip && (
        <div className="mb-3 rounded-md border border-[#c9d9f8] bg-brand-soft px-3 py-2 text-[13px] text-accent">
          You have a round running on this lane. <Link href={`/lanes/trips/${openTrip.id}`} className="font-semibold underline">Open it</Link> to collect, sell and tick off stops.
        </div>
      )}

      <LaneStops
        laneId={laneId}
        stops={stops}
        sym={sym}
        methods={methods}
        accounts={accounts}
        canEdit={can(session, "lanes.edit")}
        canSetLocation={can(session, "lanes.set_stop_location")}
        canSell={can(session, "sale.create")}
        businessName={session.business!.name}
        focusId={num(sp, "focus") || null}
        tripId={openTrip?.id ?? null}
      />
    </div>
  );
}

import { requirePermission, can } from "@/lib/auth/session";
import { getTrip } from "@/lib/services/trips";
import { laneCollectOptions } from "@/lib/services/lanes";
import { TripScreen } from "@/components/lanes/TripScreen";
import { num, type SPRec } from "@/lib/list-params";

/** Working a round: the rep's screen for the day (modules/lanes-field-sales.md §Trip execution). */
export default async function TripPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SPRec> }) {
  const session = await requirePermission("lanes.view");
  const { id } = await params;
  const sp = await searchParams;
  const { trip, lane, repName, stops, figures, isMine } = await getTrip(session, Number(id));
  const { methods, accounts } = await laneCollectOptions(session);

  return (
    <TripScreen
      trip={{
        id: trip.id, laneId: trip.laneId, tripDate: trip.tripDate, status: trip.status,
        startedAt: trip.startedAt?.toISOString() ?? null, endedAt: trip.endedAt?.toISOString() ?? null, notes: trip.notes,
      }}
      lane={lane}
      repName={repName}
      stops={stops}
      figures={figures}
      methods={methods}
      accounts={accounts}
      sym={session.business!.currencySymbol}
      isMine={isMine}
      canSell={can(session, "sale.create")}
      canCollect={can(session, "payment.pay_contact_due")}
      canSetLocation={can(session, "lanes.set_stop_location")}
      canEnd={can(session, "lanes.trip.end")}
      businessName={session.business!.name}
      focusId={num(sp, "focus")}
    />
  );
}

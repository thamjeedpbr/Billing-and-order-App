import { requirePermission } from "@/lib/auth/session";
import { getLane, laneFormOptions } from "@/lib/services/lanes";
import { LaneForm } from "@/components/lanes/LaneForm";

export default async function EditLanePage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("lanes.edit");
  const { id } = await params;
  const [{ lane, stops, reps }, o] = await Promise.all([getLane(session, Number(id)), laneFormOptions(session)]);
  return (
    <LaneForm
      {...o}
      sym={session.business!.currencySymbol}
      initial={{
        id: lane.id, name: lane.name, code: lane.code ?? "", description: lane.description ?? "",
        status: lane.status, color: lane.color ?? "", locationId: lane.locationId, priceGroupId: lane.priceGroupId,
        scheduleDays: lane.schedule?.days ?? [], everyNDays: lane.schedule?.everyNDays ?? null,
        stops: stops.map((s) => ({ contactId: s.contactId, name: s.name, mobile: s.mobile, due: s.due, latitude: s.latitude, longitude: s.longitude })),
        repUserIds: reps.map((r) => r.userId),
      }}
    />
  );
}

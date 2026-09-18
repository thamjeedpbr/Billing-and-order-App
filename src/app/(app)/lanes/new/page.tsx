import { requirePermission } from "@/lib/auth/session";
import { laneFormOptions } from "@/lib/services/lanes";
import { LaneForm } from "@/components/lanes/LaneForm";

export default async function NewLanePage() {
  const session = await requirePermission("lanes.create");
  const o = await laneFormOptions(session);
  return (
    <LaneForm
      {...o}
      sym={session.business!.currencySymbol}
      initial={{ id: null, name: "", code: "", description: "", status: "active", color: "", locationId: null, priceGroupId: null, scheduleDays: [], everyNDays: null, stops: [], repUserIds: [] }}
    />
  );
}

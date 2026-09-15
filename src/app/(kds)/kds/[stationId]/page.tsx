import { notFound } from "next/navigation";
import { getStationInfo } from "@/lib/services/kitchen-actions";
import { KdsScreen } from "@/components/kds/KdsScreen";

export default async function KdsPage({
  params,
}: {
  params: Promise<{ stationId: string }>;
}) {
  const { stationId } = await params;
  const id = Number(stationId);
  if (!id || isNaN(id)) notFound();

  const station = await getStationInfo(id);
  if (!station) notFound();

  return <KdsScreen station={station} />;
}

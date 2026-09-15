import { notFound } from "next/navigation";
import { getQueueTokensAction } from "@/lib/services/sales-orders";
import { TokenQueueScreen } from "@/components/queue/TokenQueueScreen";

export default async function TokenQueuePage({
  params,
}: {
  params: Promise<{ locationId: string }>;
}) {
  const { locationId } = await params;
  const locId = Number(locationId);
  if (!locId || isNaN(locId)) notFound();

  const data = await getQueueTokensAction(locId);
  return <TokenQueueScreen locationId={locId} initialData={data} />;
}

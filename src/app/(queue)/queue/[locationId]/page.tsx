import { notFound } from "next/navigation";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { getQueueTokensAction, queueKeyFor } from "@/lib/services/sales-orders";
import { can, getSession } from "@/lib/auth/session";
import { TokenQueueScreen } from "@/components/queue/TokenQueueScreen";

export default async function TokenQueuePage({
  params,
  searchParams,
}: {
  params: Promise<{ locationId: string }>;
  searchParams: Promise<{ k?: string | string[] }>;
}) {
  const { locationId } = await params;
  const { k } = await searchParams;
  const locId = Number(locationId);
  if (!locId || isNaN(locId)) notFound();
  let key = typeof k === "string" ? k : "";

  // The signed key (from Kitchen orders → Public order status display) is what makes this public page safe to share.
  // A signed-in queue-screen user of this location (role landing) gets the key without it in the URL.
  let data = key ? await getQueueTokensAction(locId, key) : null;
  if (!data) {
    const session = await getSession();
    const allowed = session && can(session, "kitchen.queue_screen.access") && (can(session, "location.access_all") || session.locationIds.includes(locId));
    if (allowed) {
      const db = await getDb();
      const [loc] = await db.execute<{ business_id: number }>(sql`select business_id from locations where id = ${locId}`);
      if (loc && Number(loc.business_id) === session.business?.id) { key = await queueKeyFor(session, locId); data = await getQueueTokensAction(locId, key); }
    }
  }
  if (!data) notFound();
  return <TokenQueueScreen locationId={locId} queueKey={key} initialData={data} />;
}

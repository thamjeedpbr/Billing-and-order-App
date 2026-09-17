import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db/client";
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
    if (session?.business && can(session, "kitchen.queue_screen.access", { locationId: locId })) {
      const db = await getDb();
      const own = await db.query.locations.findFirst({ columns: { id: true }, where: and(eq(schema.locations.id, locId), eq(schema.locations.businessId, session.business.id)) });
      if (own) { key = await queueKeyFor(session, locId); data = await getQueueTokensAction(locId, key); }
    }
  }
  if (!data) notFound();
  return <TokenQueueScreen locationId={locId} queueKey={key} initialData={data} />;
}

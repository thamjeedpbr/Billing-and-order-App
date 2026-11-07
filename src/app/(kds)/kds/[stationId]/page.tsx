import { notFound, redirect } from "next/navigation";
import { can, getSession } from "@/lib/auth/session";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { getStationInfo } from "@/lib/services/kitchen-station-info";
import { KdsScreen } from "@/components/kds/KdsScreen";

export default async function KdsPage({
  params,
}: {
  params: Promise<{ stationId: string }>;
}) {
  const { stationId } = await params;
  const id = Number(stationId);
  if (!id || isNaN(id)) notFound();

  const info = await getStationInfo(id);
  if (!info) notFound();
  const { businessId, locationId, ...station } = info;

  // A station without a display PIN is only for signed-in kitchen users of its business and location (kdsGuard applies
  // the same rule to every action). Another business's user sees nothing of it.
  const s = await getSession();
  const staff = s && s.business?.id === businessId && can(s, "kitchen.kds.access", { locationId });
  if (!staff && !station.requiresPin) {
    if (s) notFound();
    redirect(`/login?next=/kds/${id}`);
  }

  // Multi-location staff switch location from the KDS header: each entry jumps to that location's first station.
  let locations: Array<{ id: number; name: string; stationId: number | null; current: boolean }> = [];
  if (staff) {
    const db = await getDb();
    const rows = await db.execute<{ id: number; name: string; station_id: number | null; current: boolean }>(sql`
      select l.id, l.name,
             (select ks.id from kitchen_stations ks where ks.location_id = l.id and ks.is_active and ks.deleted_at is null order by ks.sort_order, ks.id limit 1) as station_id,
             exists (select 1 from kitchen_stations ks where ks.id = ${id} and ks.location_id = l.id) as current
      from locations l where l.business_id = ${s!.business!.id} and l.deleted_at is null
        ${can(s!, "location.access_all") ? sql`` : sql`and l.id in (select location_id from user_locations where user_id = ${s!.user.id})`}
      order by l.id`);
    locations = rows.map((r) => ({ id: Number(r.id), name: r.name, stationId: r.station_id ? Number(r.station_id) : null, current: r.current }));
  }
  const user = s ? { name: `${s.user.firstName} ${s.user.lastName ?? ""}`.trim(), exitHref: can(s, "dashboard.view") ? "/dashboard" : null, canVoid: can(s, "kitchen.kds.void"), locations } : null;
  return <KdsScreen station={station} user={user} />;
}

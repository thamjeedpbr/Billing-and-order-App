import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { can, type Session } from "@/lib/auth/session";
import { queuePathFor } from "./sales-orders";

export type ScreenStation = { id: number; name: string; code: string | null; color: string | null; pin: boolean; open: number; /** false = printer only: tickets print, there is no screen to open */ hasDisplay: boolean; printer: string | null };
export type ScreenLocation = { id: number; name: string; queuePath: string; stations: ScreenStation[] };

/**
 * Display screens per location the user can access: the signed customer order-status (token) link and each active
 * kitchen station's display. Shared by the dashboard shortcuts and /kitchen/screens.
 */
export async function displayScreens(session: Session): Promise<ScreenLocation[]> {
  const bid = session.business!.id;
  const db = await getDb();
  const mine = can(session, "location.access_all") ? sql`` : sql`and l.id in (select location_id from user_locations where user_id = ${session.user.id})`;
  const [locations, stations] = await Promise.all([
    db.execute<{ id: number; name: string }>(sql`select l.id, l.name from locations l where l.business_id = ${bid} and l.deleted_at is null ${mine} order by l.id`),
    can(session, "kitchen.kds.access") || can(session, "kitchen.stations.manage")
      ? db.execute<{ id: number; name: string; code: string | null; color: string | null; location_id: number; pin: boolean; open: number; has_display: boolean; printer: string | null }>(sql`
          select ks.id, ks.name, ks.code, ks.color, ks.location_id, coalesce(ks.display_pin, '') <> '' as pin, ks.has_display, pr.name as printer,
                 (select count(*) from kitchen_tickets kt where kt.station_id = ks.id and kt.status in ('sent', 'preparing', 'ready'))::int as open
          from kitchen_stations ks join locations l on l.id = ks.location_id left join printers pr on pr.id = ks.printer_id
          where ks.business_id = ${bid} and ks.is_active and ks.deleted_at is null and l.deleted_at is null ${mine}
          order by ks.sort_order, ks.id`)
      : [],
  ]);
  return Promise.all(locations.map(async (l) => ({
    id: Number(l.id), name: l.name, queuePath: await queuePathFor(session, Number(l.id)),
    stations: stations.filter((s) => Number(s.location_id) === Number(l.id))
      .map((s) => ({ id: Number(s.id), name: s.name, code: s.code, color: s.color, pin: Boolean(s.pin), open: Number(s.open), hasDisplay: Boolean(s.has_display), printer: s.printer })),
  })));
}

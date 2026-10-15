import "server-only";
import { can, type Session } from "./session";
import { getDb } from "@/lib/db/client";
import { sql } from "drizzle-orm";
import { NAV_GROUPS } from "@/components/shell/nav";

/**
 * Where a user goes after sign-in / on "/". Roles without the dashboard permission land on the screen
 * they actually use: a cutter goes straight to their station's KDS (users.default_station_id, else the
 * first active station at their location); otherwise the first menu item they can open.
 */
export async function landingPath(s: Session): Promise<string> {
  if (!s.business && s.user.isSuperAdmin) return "/admin";
  if (can(s, "dashboard.view")) return "/dashboard";
  if (can(s, "kitchen.kds.access")) {
    if (s.user.defaultStationId) return `/kds/${s.user.defaultStationId}`;
    const db = await getDb();
    // location-scoped first, then any station of the business
    const rows = await db.execute<{ id: number }>(
      sql`select id from kitchen_stations where business_id = ${s.business!.id} and is_active and deleted_at is null
        order by (location_id = ${s.user.defaultLocationId ?? -1}) desc, sort_order, id limit 1`,
    );
    return rows[0] ? `/kds/${rows[0].id}` : "/kds";
  }
  if (can(s, "kitchen.queue_screen.access") && s.user.defaultLocationId) return `/queue/${s.user.defaultLocationId}`;
  for (const g of NAV_GROUPS) for (const i of g.items) if (!i.soon && can(s, i.perm)) return i.href;
  // read-only with nothing left to open: where the banner leads (and never back to /dashboard, which would loop)
  if (s.sub?.readOnly) return "/settings/subscription";
  return "/dashboard";
}

import "server-only";
import { can, type Session } from "./session";
import { getDb } from "@/lib/db/client";
import { sql } from "drizzle-orm";
import { NAV_GROUPS, type NavItem } from "@/components/shell/nav";
import { opensHome } from "./landing-screens";
import { taxWords } from "@/lib/tax-system";

/** May this user open a menu item: its permission (`a|b` = any of them; `x.*` = any key of that module) and its `also` permission. */
export function canOpen(s: Session, i: Pick<NavItem, "perm" | "also" | "country">): boolean {
  if (i.country && taxWords(s.business).country !== i.country) return false;
  const one = (p: string) => p.endsWith(".*") ? [...s.permissions].some((k) => k.startsWith(p.slice(0, -1)) && can(s, k)) : can(s, p);
  const ok = i.perm.split("|").some(one);
  return ok && (!i.also || can(s, i.also));
}

/** The user's own kitchen display: users.default_station_id, else the first active station at their location. */
async function kdsPath(s: Session): Promise<string> {
  if (s.user.defaultStationId) return `/kds/${s.user.defaultStationId}`;
  const db = await getDb();
  // location-scoped first, then any station of the business
  const rows = await db.execute<{ id: number }>(
    sql`select id from kitchen_stations where business_id = ${s.business!.id} and is_active and deleted_at is null
      order by (location_id = ${s.user.defaultLocationId ?? -1}) desc, sort_order, id limit 1`,
  );
  return rows[0] ? `/kds/${rows[0].id}` : "/kds";
}

/**
 * Where a user goes after sign-in / on "/". Their start screen (their own, else their role's) when they may open it; otherwise
 * by permissions: the dashboard, else the screen they actually use — a cutter straight to their station's KDS, the
 * queue screen, a cashier to the POS — else the first menu item they can open.
 */
export async function landingPath(s: Session): Promise<string> {
  if (!s.business && s.user.isSuperAdmin) return "/admin";
  const queue = s.user.defaultLocationId ? `/queue/${s.user.defaultLocationId}` : null;
  switch (s.start.homeScreen) {
    case "pos": if (can(s, "pos.access")) return "/pos"; break;
    case "kds": if (can(s, "kitchen.kds.access")) return kdsPath(s); break;
    case "queue": if (can(s, "kitchen.queue_screen.access") && queue) return queue; break;
    case "repairs": if (opensHome("repairs", (k) => can(s, k))) return "/repairs"; break;
    case "repair_new": if (can(s, "repair.create")) return "/repairs/new"; break;
    case "dashboard": if (can(s, "dashboard.view")) return "/dashboard"; break;
  }
  if (can(s, "dashboard.view")) return "/dashboard";
  if (can(s, "kitchen.kds.access")) return kdsPath(s);
  if (can(s, "kitchen.queue_screen.access") && queue) return queue;
  if (can(s, "pos.access")) return "/pos";
  for (const g of NAV_GROUPS) for (const i of g.items) if (!i.soon && canOpen(s, i)) return i.href;
  // read-only with nothing left to open: where the banner leads (and never back to /dashboard, which would loop)
  if (s.sub?.readOnly) return "/settings/subscription";
  return "/dashboard";
}

/** The full-screen place a user works from (POS, kitchen display, queue screen) — other screens offer a way back to it. */
export function homeLabel(path: string): string | null {
  if (path.startsWith("/pos")) return "POS";
  if (path.startsWith("/kds")) return "Kitchen";
  if (path.startsWith("/queue")) return "Queue screen";
  return null;
}

/** Every menu screen this user may open, once each (the POS's "Other screens", the classic POS's Screens menu). */
export function allowedScreens(s: Session, except: string[] = []): Array<{ href: string; label: string; icon: string; group: string }> {
  const seen = new Set(except);
  const out: Array<{ href: string; label: string; icon: string; group: string }> = [];
  for (const g of NAV_GROUPS) for (const i of g.items) {
    if (i.soon || seen.has(i.href)) continue;
    if (!canOpen(s, i)) continue;
    seen.add(i.href);
    out.push({ href: i.href, label: i.label, icon: i.icon, group: g.title });
  }
  return out;
}

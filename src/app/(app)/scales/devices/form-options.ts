import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import { scaleItems } from "@/lib/services/scales";
import { scaleBarcodeOf } from "@/lib/barcode/scan-settings";

/** What the scale editor picks from, plus a few real items for its preview. */
export async function scaleFormOptions(session: Session) {
  const db = await getDb(); const bid = session.business!.id;
  const [locations, priceGroups, categories, items] = await Promise.all([
    db.execute<{ id: number; name: string }>(sql`select id, name from locations where business_id = ${bid} and is_active order by name`),
    db.execute<{ id: number; name: string }>(sql`select id, name from price_groups where business_id = ${bid} and deleted_at is null and is_active order by name`),
    db.execute<{ id: number; name: string; parent_id: number | null }>(sql`select id, name, parent_id from categories where business_id = ${bid} and deleted_at is null order by name`),
    scaleItems(db, bid),
  ]);
  return {
    locations: locations.map((l) => ({ id: Number(l.id), name: l.name })),
    priceGroups: priceGroups.map((g) => ({ id: Number(g.id), name: g.name })),
    categories: categories.map((c) => ({ id: Number(c.id), name: c.name, parentId: c.parent_id == null ? null : Number(c.parent_id) })),
    sample: items.items.slice(0, 3),
    itemDigits: scaleBarcodeOf(session.business!.settings as Record<string, unknown> | null).itemDigits,
  };
}

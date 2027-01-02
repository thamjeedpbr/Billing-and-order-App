import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import type { Tx } from "./stock";
import { posOrdersOf } from "@/lib/pos-orders";

type Biz = { id: number; settings: unknown; enabledModules: Record<string, boolean> | null | undefined };

/**
 * How to prepare each item, for the kitchen's slip: the text of the item's recipe, when Settings › POS settings prints
 * instructions and that recipe isn't switched off. An item made by several recipes uses its default one (then the one it
 * is the main product of, then the oldest); a variant that shares the main item's stock uses the main item's recipe.
 */
export async function kitchenInstructions(db: Db | Tx, biz: Biz, variationIds: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>(), ids = [...new Set(variationIds)].filter((x) => x > 0);
  if (!ids.length || !biz.enabledModules?.manufacturing || !posOrdersOf(biz.settings as Record<string, unknown>).kotInstructions) return out;
  const rows = await db.execute<{ id: number; instructions: string | null; print: boolean }>(sql`
    select distinct on (v.id) v.id, r.instructions, r.print_instructions as print
    from variations v
      join recipe_outputs ro on ro.variation_id = case when v.base_variation_id is not null and not v.own_stock then v.base_variation_id else v.id end
      join recipes r on r.id = ro.recipe_id and r.business_id = v.business_id and r.is_active and r.deleted_at is null
    where v.business_id = ${biz.id} and v.id in ${ids}
    order by v.id, ro.is_default_for_variation desc, ro.is_primary desc, r.id`);
  for (const r of rows) if (r.print && r.instructions?.trim()) out.set(Number(r.id), r.instructions.trim());
  return out;
}

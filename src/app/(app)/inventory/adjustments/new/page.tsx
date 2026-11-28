import { can, requirePermission } from "@/lib/auth/session";
import { inventoryOptions } from "@/lib/services/inventory";
import { searchVariations } from "@/lib/services/purchases";
import { AdjustmentForm } from "@/components/inventory/AdjustmentForm";
import type { SP } from "@/components/crud/SimpleCrudPage";

export default async function NewAdjustment({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("stock.adjust.create");
  const sp = await searchParams; const o = await inventoryOptions(session);
  const vid = Number(sp.variation); const loc = Number(sp.loc);
  const preset = vid ? (await searchVariations(session, "", 500)).find((v) => v.variationId === vid) ?? null : null;
  return <AdjustmentForm locations={o.locations} reasons={o.reasons} defaultLocationId={loc || o.defaultLocationId} preset={preset} canEditCost={can(session, "stock.adjust.edit_cost")} />;
}

import { requirePermission } from "@/lib/auth/session";
import { inventoryOptions } from "@/lib/services/inventory";
import { OpeningStockForm } from "@/components/inventory/OpeningStockForm";

export default async function OpeningStockPage() {
  const session = await requirePermission("stock.opening.create");
  const o = await inventoryOptions(session);
  return <OpeningStockForm locations={o.locations} defaultLocationId={o.defaultLocationId} sym={o.sym} />;
}

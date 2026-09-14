import { requirePermission, can } from "@/lib/auth/session";
import { inventoryOptions } from "@/lib/services/inventory";
import { TransferForm } from "@/components/inventory/TransferForm";

export default async function NewTransfer() {
  const session = await requirePermission("stock.transfer.create");
  const o = await inventoryOptions(session);
  return <TransferForm locations={o.locations} allLocations={o.allLocations} defaultLocationId={o.defaultLocationId} canSend={can(session, "stock.transfer.send")} />;
}

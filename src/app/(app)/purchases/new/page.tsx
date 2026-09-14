import { requirePermission } from "@/lib/auth/session";
import { purchaseFormOptions } from "@/lib/services/purchase-options";
import { PurchaseForm } from "@/components/purchases/PurchaseForm";

export default async function NewPurchase() {
  const session = await requirePermission("purchase.create");
  const o = await purchaseFormOptions(session);
  return <PurchaseForm initial={null} {...o} />;
}

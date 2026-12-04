import { requirePermission, can } from "@/lib/auth/session";
import { purchaseFormOptions } from "@/lib/services/purchase-options";
import { PurchaseForm } from "@/components/purchases/PurchaseForm";

export default async function NewPurchase() {
  const session = await requirePermission("purchase.create");
  const o = await purchaseFormOptions(session);
  return <PurchaseForm initial={null} {...o} canReceive={can(session, "purchase.receive")} canPay={(can(session, "purchase.add_payment") && can(session, "payment.pay_supplier"))} canAddProduct={can(session, "product.create")} canAttachBill={can(session, "purchase.attach_bill")} canInvest={can(session, "investments.invest") && (can(session, "purchase.add_payment") && can(session, "payment.pay_supplier"))} />;
}

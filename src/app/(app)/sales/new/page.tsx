import { requirePermission } from "@/lib/auth/session";
import { saleFormOptions } from "@/lib/services/sale-options";
import { SaleForm } from "@/components/sales/SaleForm";

export default async function NewSalePage() {
  const session = await requirePermission("sale.create");
  const o = await saleFormOptions(session);
  return <SaleForm initial={null} {...o} />;
}

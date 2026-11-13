import { notFound, redirect } from "next/navigation";
import { itemName } from "@/lib/format";
import { requirePermission, can } from "@/lib/auth/session";
import { getSale } from "@/lib/services/sales";
import { purchaseFormOptions } from "@/lib/services/purchase-options";
import { SaleReturnForm } from "@/components/sales/SaleReturnForm";
import { returnableUnits } from "@/lib/services/serials";

export default async function SaleReturnPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("sale.return.create");
  const [sale, o] = await Promise.all([getSale(session, Number(id)), purchaseFormOptions(session)]);
  if (!sale) notFound();
  if (sale.status !== "final") redirect(`/sales/${sale.id}`);
  const units = await returnableUnits(session, "sale", sale.lines.map((r) => r.l.id));
  return <SaleReturnForm saleId={sale.id} docNo={sale.docNo ?? ""} customer={sale.customer?.displayName ?? ""} methods={o.methods} accounts={o.accounts} sym={o.sym} canRefund={can(session, "sale.return.refund_cash")}
    lines={sale.lines.map((r) => ({ lineId: r.l.id, lineNo: r.l.lineNo, name: itemName(r.productName, r.variationName), sku: r.sku, unit: r.unit ?? "", lot: r.l.lotNumber, sold: r.l.quantity, returned: r.l.quantityReturned, unitPriceInc: r.l.unitPriceInc, units: units[r.l.id] ?? [] }))} />;
}

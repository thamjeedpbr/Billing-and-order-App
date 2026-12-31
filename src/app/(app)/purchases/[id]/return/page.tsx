import { notFound, redirect } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getPurchase } from "@/lib/services/purchases";
import { paymentSheetOptions } from "@/lib/services/purchase-options";
import { PurchaseReturnForm } from "@/components/purchases/ReturnForm";
import { returnableUnits } from "@/lib/services/serials";

export default async function ReturnPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("purchase.return.create");
  const p = await getPurchase(session, Number(id));
  if (!p) notFound();
  if (p.status !== "received" && p.status !== "partially_received") redirect(`/purchases/${p.id}`);
  const [o, units] = await Promise.all([paymentSheetOptions(session, p.locationId), returnableUnits(session, "purchase", p.lines.map((r) => r.l.id))]);
  return <PurchaseReturnForm purchaseId={p.id} docNo={p.docNo ?? ""} supplier={p.supplier?.displayName ?? ""} bill={{ subtotal: p.subtotal, discountAmount: p.discountAmount }} methods={o.methods} accounts={o.accounts} sym={o.sym}
    lines={p.lines.filter((r) => Number(r.l.quantityReceived ?? 0) > 0).map((r) => ({ lineId: r.l.id, lineNo: r.l.lineNo, name: r.l.description || r.productName + (r.variationName !== "DEFAULT" ? ` - ${r.variationName}` : ""), sku: r.sku, unit: r.unit ?? "", lot: r.l.lotNumber, received: r.l.quantityReceived ?? "0", returned: r.l.quantityReturned, unitPriceInc: r.l.unitPriceInc, units: units[r.l.id] ?? [] }))} />;
}

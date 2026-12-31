import { notFound, redirect } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getPurchase } from "@/lib/services/purchases";
import { ReceiveForm } from "@/components/purchases/ReceiveForm";

export default async function ReceivePurchase({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("purchase.receive");
  const p = await getPurchase(session, Number(id));
  if (!p) notFound();
  if (p.status !== "ordered" && p.status !== "partially_received") redirect(`/purchases/${p.id}`);
  const lines = p.lines.map((r) => ({ lineId: r.l.id, lineNo: r.l.lineNo, name: r.l.description || r.productName + (r.variationName !== "DEFAULT" ? ` - ${r.variationName}` : ""), sku: r.sku, unit: r.unit ?? "", ordered: r.l.quantityOrdered ?? r.l.quantity, received: r.l.quantityReceived ?? "0", unitCost: String(Number(r.l.unitPriceExc)), lotNumber: r.l.lotNumber ?? "", mfgDate: r.l.mfgDate ?? "", expiryDate: r.l.expiryDate ?? "", trackBatches: r.trackBatches, trackExpiry: r.trackExpiry, serialised: r.serialised, noStock: !r.manageStock && !r.sku.startsWith("CUSTOM-"), sellPriceInc: r.l.sellPriceInc ? String(Number(r.l.sellPriceInc)) : "", currentSell: r.currentSell }));
  return <ReceiveForm id={p.id} docNo={p.docNo ?? `#${p.id}`} supplier={p.supplier?.displayName ?? "—"} location={p.location?.name ?? "—"} lines={lines} sym={session.business!.currencySymbol} />;
}

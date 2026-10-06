import { notFound, redirect } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getStockDoc } from "@/lib/services/inventory";
import { ReceiveTransferForm } from "@/components/inventory/ReceiveTransferForm";

export default async function ReceiveTransferPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("stock.transfer.receive");
  const d = await getStockDoc(session, Number(id));
  if (!d || d.type !== "stock_transfer") notFound();
  if (d.status !== "in_transit") redirect(`/inventory/transfers/${d.id}`);
  return <ReceiveTransferForm id={d.id} docNo={d.docNo ?? ""} from={d.location?.name ?? ""} to={d.toLocation?.name ?? ""} lines={d.lines.map((r) => ({ lineId: r.l.id, lineNo: r.l.lineNo, name: r.name + (r.variation !== "DEFAULT" ? ` - ${r.variation}` : ""), sku: r.sku, unit: r.unit ?? "", sent: r.l.quantity, lot: r.l.lotNumber, expiry: r.l.expiryDate }))} />;
}

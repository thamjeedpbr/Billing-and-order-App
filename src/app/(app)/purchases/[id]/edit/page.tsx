import { notFound, redirect } from "next/navigation";
import { can, requirePermission } from "@/lib/auth/session";
import { getPurchase } from "@/lib/services/purchases";
import { purchaseFormOptions } from "@/lib/services/purchase-options";
import { PurchaseForm } from "@/components/purchases/PurchaseForm";
import { purchaseEditable } from "@/lib/services/edit-window";
import { getDb } from "@/lib/db/client";

export default async function EditPurchase({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("purchase.update");
  const p = await getPurchase(session, Number(id));
  if (!p) notFound();
  // an order, or a received purchase editReceivedPurchaseTx would take (window, stock unused, no return, revert + receive rights)
  const ok = p.status === "ordered" || (can(session, "purchase.revert_receipt") && can(session, "purchase.receive") && await purchaseEditable(await getDb(), session, p));
  if (!ok) redirect(`/purchases/${p.id}`);
  const o = await purchaseFormOptions(session, { contactIds: [p.contactId] });
  const initial = {
    id: p.id, contactId: p.contactId, locationId: p.locationId, docDate: new Date(p.docDate).toISOString().slice(0, 10), expectedAt: p.expectedAt, referenceNo: p.referenceNo, notes: p.notes,
    discountType: p.discountType, discountValue: p.discountValue, shippingCharges: p.shippingCharges, otherCharges: p.otherCharges,
    lines: p.lines.map((r) => ({ key: String(r.l.id), variationId: r.l.variationId, name: r.l.description || r.productName + (r.variationName !== "DEFAULT" ? ` - ${r.variationName}` : ""), isCustom: r.sku?.startsWith("CUSTOM-") ?? false, sku: r.sku, unit: r.unit ?? "", quantity: String(Number(r.l.quantity)), unitPrice: String(Number(r.l.unitPriceBeforeDiscount)), priceMode: "exclusive" as const, discountType: (r.l.lineDiscountType ?? "") as "" | "fixed" | "percentage", discountValue: String(Number(r.l.lineDiscountValue)), taxCategoryId: r.l.taxCategoryId ? String(r.l.taxCategoryId) : "", taxRate: Number(r.l.taxRate), sellPriceInc: r.l.sellPriceInc ? String(Number(r.l.sellPriceInc)) : "", note: r.l.note ?? "", trackBatches: r.trackBatches, trackExpiry: r.trackExpiry })),
  };
  return <PurchaseForm initial={initial} {...o} canAddProduct={can(session, "product.create")} canAttachBill={can(session, "purchase.attach_bill")} received={p.status === "received"} />;
}

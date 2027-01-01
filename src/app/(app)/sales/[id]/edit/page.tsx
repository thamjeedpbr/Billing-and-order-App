import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { itemName } from "@/lib/format";
import { storedPriceMode } from "@/lib/services/documents";
import { redirect } from "next/navigation";
import { can, ForbiddenError, requirePermission } from "@/lib/auth/session";
import { editDaysOf, finalEditable } from "@/lib/sale-rules";
import { getSale } from "@/lib/services/sales";
import { billJobId } from "@/lib/services/repair";
import { billRentalId } from "@/lib/services/rental-bill-edit";
import { saleFormOptions } from "@/lib/services/sale-options";
import { SaleForm, type SaleInitial } from "@/components/sales/SaleForm";
import { getDb } from "@/lib/db/client";
import { lineBatchPicks } from "@/lib/services/stock";

export default async function EditSalePage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("sale.view_own");
  const { id } = await params;
  const sale = await getSale(session, Number(id));
  if (!sale || (sale.status !== "draft" && sale.status !== "final")) notFound();
  // a repair job's bill is edited on its job, a rental's on the rental (services/sales.ts saveSale refuses both here)
  if (sale.subType === "repair") { const jobId = await billJobId(session, sale.id); redirect(jobId ? `/repairs/${jobId}?do=edit-bill` : `/sales/${sale.id}`); }
  if (sale.subType === "rental") { const rentalId = await billRentalId(session, sale.id); redirect(rentalId ? `/rentals/${rentalId}?do=edit-bill` : `/sales/${sale.id}`); }
  // the bill's own customer rides along; the picker searches the rest on the server
  const o = await saleFormOptions(session, { contactIds: [sale.contactId] });
  if (sale.status === "draft") { if (!can(session, "sale.create")) throw new ForbiddenError("sale.create"); }
  // A billed invoice opens in edit mode only when editFinalSaleTx would accept it; otherwise back to the invoice. Not while
  // answering the save that just billed this draft: the form has to stay until it has printed and opened the bill itself.
  else if (!(await headers()).has("next-action") && (!can(session, "sale.update") || !finalEditable(sale, editDaysOf(session)))) redirect(`/sales/${sale.id}`);
  // lines split across batches keep their batches (sent back on save) unless the line's qty changes
  const splitLines = new Set(((sale.meta as { batchSplit?: number[] } | null)?.batchSplit ?? []).map(Number));
  const picks = sale.status === "final" && splitLines.size && can(session, "sale.choose_batch") ? await lineBatchPicks(await getDb(), session.business!.id, sale.id) : new Map<number, Array<{ layerId: number; qty: string }>>();

  const initial: SaleInitial = {
    id: sale.id,
    subType: sale.subType,
    source: sale.source,
    contactId: sale.contactId,
    locationId: sale.locationId,
    priceGroupId: sale.priceGroupId,
    docDate: sale.docDate ? new Date(sale.docDate).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
    referenceNo: sale.referenceNo,
    notes: sale.notes,
    commissionAgentId: sale.commissionAgentId ?? null,
    discountType: sale.discountType,
    discountValue: sale.discountValue ?? "0",
    shippingCharges: sale.shippingCharges ?? "0",
    otherCharges: (sale.otherCharges as Array<{ label: string; amount: string }>) ?? [],
    lines: sale.lines.map((r) => ({
      key: `${r.l.variationId}-${r.l.id}`,
      variationId: r.l.variationId,
      name: itemName(r.productName, r.variationName),
      sku: r.sku,
      unit: r.unit ?? "",
      // "20.0000" → "20": numeric(18,4) strings read badly in the grid
      quantity: String(Number(r.l.quantity)),
      unitPrice: String(Number(r.l.unitPriceBeforeDiscount)),
      priceMode: storedPriceMode(r.l),
      discountType: (r.l.lineDiscountType as "" | "fixed" | "percentage") ?? "",
      discountValue: String(Number(r.l.lineDiscountValue ?? 0)),
      taxCategoryId: r.l.taxCategoryId ? String(r.l.taxCategoryId) : "",
      taxRate: Number(r.l.taxRate ?? 0),
      sellPriceInc: String(Number(r.l.unitPriceInc)),
      note: r.l.note ?? "",
      trackBatches: false,
      trackExpiry: false,
      serialised: !!r.serialised,
      serials: r.l.serialNumbers ?? [],
      layerId: r.l.layerId ? String(r.l.layerId) : "",
      batches: !r.serialised && splitLines.has(Number(r.l.lineNo)) ? picks.get(r.l.id) ?? [] : [],
    })),
  };

  return <SaleForm initial={initial} {...o} editFinal={sale.status === "final" ? { docNo: sale.docNo, paid: String(sale.paidTotal), walkIn: sale.customer?.isDefault ?? true } : null} />;
}

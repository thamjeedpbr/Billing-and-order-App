import { pointsOnBill } from "@/lib/services/loyalty-pay";
import type { Tx } from "@/lib/services/stock";
import { getDb } from "@/lib/db/client";
import { payChoices } from "@/lib/payments/branch-accounts";
import { notFound, redirect } from "next/navigation";
import { itemName } from "@/lib/format";
import { requirePermission, can } from "@/lib/auth/session";
import { getSale } from "@/lib/services/sales";
import { paymentSheetOptions } from "@/lib/services/purchase-options";
import { SaleReturnForm } from "@/components/sales/SaleReturnForm";
import { returnableUnits } from "@/lib/services/serials";

/** What the customer paid in money: the bill's paid total less credit notes already set against it. */
function moneyPaid(sale: { paidTotal: string; returns: Array<{ meta: unknown }> }) {
  const credited = sale.returns.reduce((a, r) => a + Number((r.meta as { creditApplied?: string } | null)?.creditApplied ?? 0), 0);
  return Math.max(Number(sale.paidTotal) - credited, 0);
}

export default async function SaleReturnPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("sale.return.create");
  const [sale, pay] = await Promise.all([getSale(session, Number(id)), paymentSheetOptions(session)]);
  if (!sale) notFound();
  const o = { ...pay, ...payChoices(pay.methods, pay.accounts, sale.locationId) };
  if (sale.status !== "final") redirect(`/sales/${sale.id}`);
  const units = await returnableUnits(session, "sale", sale.lines.map((r) => r.l.id));
  const held = (await pointsOnBill((await getDb()) as unknown as Tx, session.business!.id, sale.id)).value;
  return <SaleReturnForm saleId={sale.id} docNo={sale.docNo ?? ""} customer={sale.customer?.displayName ?? ""} bill={{ subtotal: sale.subtotal, discountAmount: sale.discountAmount }} methods={o.methods} accounts={o.accounts} sym={o.sym} canRefund={can(session, "sale.return.refund_cash")} paid={moneyPaid(sale)} points={held.gt(0)}
    lines={sale.lines.map((r) => ({ lineId: r.l.id, lineNo: r.l.lineNo, name: itemName(r.productName, r.variationName), sku: r.sku, unit: r.unit ?? "", lot: r.l.lotNumber, sold: r.l.quantity, returned: r.l.quantityReturned, unitPriceInc: r.l.unitPriceInc, units: units[r.l.id] ?? [] }))} />;
}

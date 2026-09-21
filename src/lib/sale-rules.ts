/**
 * Can a billed invoice still be edited? The same rule editFinalSaleTx enforces (docs/06 §Sales): inside the business's
 * edit window, no active returns against it, and not a kitchen bill. Screens use it to show / hide Edit; the server
 * re-checks inside the transaction.
 */
export function finalEditable(sale: { status: string; finalisedAt: Date | string | null; docDate: Date | string; isKitchenOrder: boolean; tokenNo: string | null; parentId: number | null; returns: Array<{ status: string }> }, editDays: number, now = Date.now()) {
  if (sale.status !== "final" || editDays <= 0) return false;
  if (sale.isKitchenOrder || sale.tokenNo || sale.parentId) return false;
  if (sale.returns.some((r) => r.status !== "cancelled")) return false;
  return (now - new Date(sale.finalisedAt ?? sale.docDate).getTime()) / 86400000 <= editDays;
}

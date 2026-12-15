/**
 * Can a billed invoice still be edited? The same rule editFinalSaleTx enforces (docs/06 §Sales): inside the business's
 * edit window, no active returns against it, and not a kitchen bill. Screens use it to show / hide Edit; the server
 * re-checks inside the transaction.
 */
export function finalEditable(sale: { status: string; finalisedAt: Date | string | null; docDate: Date | string; isKitchenOrder: boolean; tokenNo: string | null; parentId: number | null; returns: Array<{ status: string }> }, editDays: number, now = Date.now()) {
  if (sale.status !== "final" || editDays <= 0) return false;
  if (sale.isKitchenOrder || sale.tokenNo || sale.parentId) return false;
  if (sale.returns.some((r) => r.status !== "cancelled")) return false;
  return inEditWindow(sale.finalisedAt ?? sale.docDate, editDays, now);
}

/**
 * Settings › Business "Edit / delete bills for (days)" (`transaction_edit_days`): a billed sale or received purchase can be
 * edited or deleted (cancelled) only this many days after billing; 0 turns it off. Drafts and purchase orders not yet
 * received are not limited. Screens hide Edit / Delete with it; the server actions re-check.
 */
export function inEditWindow(billedAt: Date | string, editDays: number, now = Date.now()) {
  return editDays > 0 && (now - new Date(billedAt).getTime()) / 86400000 <= editDays;
}

/** The refusal the server gives when a bill is outside the window. */
export function editWindowMessage(editDays: number, what: "invoice" | "purchase") {
  if (editDays <= 0) return `Editing and deleting billed ${what === "invoice" ? "invoices" : "purchases"} is turned off (Settings › Business › Edit / delete bills for).`;
  return `Billed ${what === "invoice" ? "invoices" : "purchases"} can be edited or deleted for ${editDays} day${editDays === 1 ? "" : "s"} — this one is older. Make a return instead.`;
}

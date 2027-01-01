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
 * `editDays` = editDaysOf(session): the role's days, else Settings › Business "Edit / delete bills for (days)". A billed sale or received purchase can be
 * edited or deleted (cancelled) only this many days after billing; 0 turns it off. Drafts and purchase orders not yet
 * received are not limited. Screens hide Edit / Delete with it; the server actions re-check.
 */
export function inEditWindow(billedAt: Date | string, editDays: number, now = Date.now()) {
  return editDays > 0 && (now - new Date(billedAt).getTime()) / 86400000 <= editDays;
}

/** `roles.edit_days` = "any time" (no limit). Null on a role = the company's own days (Settings › Business). */
export const EDIT_ANY_TIME = -1;
/** "Any time" as a number of days, so every window check and SQL interval works unchanged. */
const NO_LIMIT_DAYS = 36500;

/**
 * How many days this person may edit / delete a bill or correct a payment (docs/06 §Sales "Edit limit by role"): Admin has
 * no limit; a role's own days win over the company's; with several roles the longest counts.
 */
export function resolveEditDays(isAdmin: boolean, roles: Array<{ editDays?: number | null }>, companyDays: number | null | undefined) {
  if (isAdmin) return NO_LIMIT_DAYS;
  const company = companyDays ?? 30;
  if (!roles.length) return company;
  return Math.max(...roles.map((r) => (r.editDays == null ? company : r.editDays === EDIT_ANY_TIME ? NO_LIMIT_DAYS : r.editDays)));
}

/** The signed-in person's edit limit in days (0 = never). */
export const editDaysOf = (session: { editDays?: number; business: { transactionEditDays?: number | null } | null }) =>
  session.editDays ?? session.business?.transactionEditDays ?? 30;

/** The refusal the server gives when a bill or payment is outside the window. */
export function editWindowMessage(editDays: number, what: "invoice" | "purchase" | "payment") {
  if (what === "payment") return editDays <= 0 ? "Changing payments is turned off for your role. Ask an Admin."
    : `You can change a payment for ${editDays} day${editDays === 1 ? "" : "s"} after it was entered — this one is older. Ask an Admin.`;
  const many = what === "invoice" ? "invoices" : "purchases";
  if (editDays <= 0) return `Editing and deleting billed ${many} is turned off for your role. Ask an Admin, or make a return.`;
  return `Billed ${many} can be edited or deleted for ${editDays} day${editDays === 1 ? "" : "s"} — this one is older. Ask an Admin, or make a return.`;
}
